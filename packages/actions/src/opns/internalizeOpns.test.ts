import { describe, expect, test } from 'bun:test'
import { OpNS } from '@1sat/templates'
import { OPNS_NAME_PROTOCOL, P1SAT_PROTOCOL } from '@1sat/types'
import {
	type InternalizeActionArgs,
	LockingScript,
	MerklePath,
	P2PKH,
	PrivateKey,
	Transaction,
	UnlockingScript,
	type WalletInterface,
} from '@bsv/sdk'
import { createContext } from '../types.js'
import { internalizeOpns } from './index.js'

/** A mint: the restated parent, the child `alice`, then the name's 1 sat. */
function mintTx(): Transaction {
	const parent = new Transaction()
	parent.addOutput({ lockingScript: new LockingScript([]), satoshis: 10 })
	parent.merklePath = new MerklePath(1, [
		[{ offset: 0, hash: parent.id('hex'), txid: true }],
	])
	const pow = new Array(32).fill(7)
	const tx = new Transaction()
	tx.addInput({
		sourceTransaction: parent,
		sourceOutputIndex: 0,
		unlockingScript: new UnlockingScript([]),
	})
	tx.addOutput({ lockingScript: OpNS.lock([0], 'alic', pow), satoshis: 1 })
	tx.addOutput({ lockingScript: OpNS.lock([0], 'alice', pow), satoshis: 1 })
	tx.addOutput({
		lockingScript: new P2PKH().lock(
			PrivateKey.fromRandom().toPublicKey().toAddress(),
		),
		satoshis: 1,
	})
	return tx
}

function fakeWallet() {
	const internalized: InternalizeActionArgs[] = []
	const wallet = {
		async internalizeAction(args: InternalizeActionArgs) {
			internalized.push(args)
			return { accepted: true }
		},
	} as unknown as WalletInterface
	return { wallet, internalized }
}

describe('internalizeOpns', () => {
	test('defaults to [1,"opns name"], key ID = the name, counterparty self', async () => {
		const { wallet, internalized } = fakeWallet()
		const tx = mintTx()
		const res = await internalizeOpns.execute(createContext(wallet), {
			tx: tx.toAtomicBEEF(),
		})
		expect(res.error).toBeUndefined()
		expect(res.name).toBe('alice')
		expect(res.outpoint).toBe(`${tx.id('hex')}.2`)
		const out = internalized[0].outputs[0]
		expect(out.outputIndex).toBe(2)
		const ci = JSON.parse(out.insertionRemittance?.customInstructions ?? '')
		expect(ci.protocolID).toEqual(OPNS_NAME_PROTOCOL)
		expect(ci.keyID).toBe('alice')
		expect(ci.counterparty).toBe('self')
	})

	test('an explicit tuple is kept, for receipts paid to an old address', async () => {
		const { wallet, internalized } = fakeWallet()
		const res = await internalizeOpns.execute(createContext(wallet), {
			tx: mintTx().toAtomicBEEF(),
			protocolID: P1SAT_PROTOCOL,
			keyID: '1sat 0',
		})
		expect(res.error).toBeUndefined()
		const ci = JSON.parse(
			internalized[0].outputs[0].insertionRemittance?.customInstructions ?? '',
		)
		expect(ci.protocolID).toEqual(P1SAT_PROTOCOL)
		expect(ci.keyID).toBe('1sat 0')
	})
})
