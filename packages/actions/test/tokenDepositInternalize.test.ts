import { describe, expect, it } from 'bun:test'
import type { OneSatServices } from '@1sat/client'
import { BSV21, buildInscriptionScript } from '@1sat/templates'
import { BSV21_BASKET, DEPOSIT_BASKET } from '@1sat/types'
import {
	type InternalizeActionArgs,
	LockingScript,
	P2PKH,
	PrivateKey,
	Transaction,
	type WalletInterface,
} from '@bsv/sdk'
import { internalizeBeef } from '../src/utils/internalizeBeef'

const key = PrivateKey.fromRandom()
const address = key.toAddress()
const p2pkh = new P2PKH().lock(address)
const tokenId = `${'ab'.repeat(32)}_0`

/** Sends `script` on `satoshis` to our address and returns what internalizeBeef filed. */
async function deposit(script: LockingScript, satoshis: number) {
	const source = new Transaction()
	source.addOutput({ lockingScript: p2pkh, satoshis: 10_000 })
	const tx = new Transaction()
	tx.addInput({
		sourceTransaction: source,
		sourceOutputIndex: 0,
		unlockingScript: LockingScript.fromHex(''),
	})
	tx.addOutput({ lockingScript: script, satoshis })

	const services = {
		beef: { getRawTx: async () => new Uint8Array(source.toBinary()) },
		bsv21: {
			getTokenDetails: async () => ({ token: { sym: 'TEST', dec: '0' } }),
		},
	} as unknown as OneSatServices

	let filed: InternalizeActionArgs | undefined
	const wallet = {
		internalizeAction: async (args: InternalizeActionArgs) => {
			filed = args
			return { accepted: true }
		},
	} as unknown as WalletInterface

	await internalizeBeef({
		beef: new Uint8Array(tx.toBEEF()),
		wallet,
		services,
		chain: 'main',
		addressDerivations: new Map([
			[
				address,
				{
					outputIndex: 0,
					keyID: '1sat 0',
					senderIdentityKey: key.toPublicKey().toString(),
					protocolID: [0, 'onesat'],
					counterparty: 'self',
				},
			],
		]),
	})
	return filed?.outputs[0]?.insertionRemittance?.basket
}

describe('internalizing a token deposit', () => {
	const ownerFirst = (envelope: LockingScript) =>
		LockingScript.fromHex(p2pkh.toHex() + envelope.toHex())

	it('files a BSV-21 token on more than 1 sat as a token, not as funds', async () => {
		const envelope = BSV21.transfer(tokenId, 15n).lock()
		expect(await deposit(ownerFirst(envelope), 1000)).toBe(BSV21_BASKET)
		expect(await deposit(ownerFirst(envelope), 1)).toBe(BSV21_BASKET)
	})

	it('never files a tick-based BSV-20 token as funds', async () => {
		const json = '{"p":"bsv-20","op":"transfer","tick":"PEPE","amt":"100"}'
		const content = new TextEncoder().encode(json)
		const envelope = buildInscriptionScript(
			new LockingScript([]),
			content,
			'application/bsv-20',
		)
		const envelopeFirst = buildInscriptionScript(
			p2pkh,
			content,
			'application/bsv-20',
		)
		for (const sats of [1, 1000]) {
			expect(
				await deposit(
					ownerFirst(LockingScript.fromHex(envelope.toHex())),
					sats,
				),
			).toBeUndefined()
			expect(
				await deposit(LockingScript.fromHex(envelopeFirst.toHex()), sats),
			).toBeUndefined()
		}
	})

	it('still files plain BSV in the deposit basket', async () => {
		expect(await deposit(p2pkh, 1000)).toBe(DEPOSIT_BASKET)
	})
})
