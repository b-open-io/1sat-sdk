import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { OrdLockV2 } from '@1sat/templates'
import {
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
	outpointToWire,
	parseOutpoint,
} from '@1sat/types'
import {
	type CreateActionArgs,
	KeyDeriver,
	LockingScript,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	Utils,
	type WalletInterface,
} from '@bsv/sdk'
import { createContext } from '../types.js'
import { opnsPayoutAddress, opnsPayoutDerivation, sellOpns } from './index.js'

const NAME_TXID = `${'01'.repeat(31)}fe`
const NAME_OUTPOINT = `${NAME_TXID}.7`
const ROOT = new PrivateKey(4242)

const submitted: string[] = []
const realFetch = globalThis.fetch

beforeEach(() => {
	submitted.length = 0
	globalThis.fetch = (async (url: RequestInfo | URL) => {
		submitted.push(String(url))
		return Response.json({
			tm_opns: { outputsToAdmit: [0], coinsToRetain: [], coinsRemoved: [0] },
		})
	}) as typeof fetch
})

afterEach(() => {
	globalThis.fetch = realFetch
})

/** ProtoWallet keys + a one-row OPNS basket; createAction records its args. */
function fakeWallet() {
	const proto = new ProtoWallet(ROOT)
	const created: CreateActionArgs[] = []
	const wallet = {
		getPublicKey: proto.getPublicKey.bind(proto),
		async listOutputs() {
			return {
				totalOutputs: 1,
				BEEF: [1, 2, 3],
				outputs: [
					{
						outpoint: NAME_OUTPOINT,
						satoshis: 1,
						spendable: true,
						tags: ['opns', 'name:alice', 'id:name-1'],
						customInstructions: JSON.stringify({
							protocolID: OPNS_NAME_PROTOCOL,
							keyID: `${'cd'.repeat(32)}.0`,
							counterparty: 'self',
						}),
					},
				],
			}
		},
		async createAction(args: CreateActionArgs) {
			created.push(args)
			return { txid: 'ab'.repeat(32), tx: [1, 2, 3] }
		},
	} as unknown as WalletInterface
	return { wallet, created }
}

async function listing(payAddress?: string) {
	const { wallet, created } = fakeWallet()
	const res = await sellOpns.execute(createContext(wallet), {
		id: 'name-1',
		opnsOverlay: 'https://names.example',
		price: 5000,
		usePermissionModule: true,
		...(payAddress && { payAddress }),
	})
	expect(res.error).toBeUndefined()
	expect(res.overlay?.admitted).toEqual([0])
	expect(submitted).toEqual(['https://names.example/overlay/submit'])
	const out = created[0].outputs?.find((o) => o.basket === OPNS_BASKET)
	if (!out) throw new Error('no listing output')
	return { wallet, out }
}

describe('sellOpns payout', () => {
	test('the derivation: prefix = txid internal || vout LE, suffix = "payout"', () => {
		const { derivationPrefix, derivationSuffix } =
			opnsPayoutDerivation(NAME_OUTPOINT)
		const bytes = Utils.toArray(derivationPrefix, 'base64')
		expect(bytes).toHaveLength(36)
		expect(Utils.toHex(bytes.slice(0, 32))).toBe(
			Utils.toHex(Utils.toArray(NAME_TXID, 'hex').reverse()),
		)
		expect(bytes.slice(32)).toEqual([7, 0, 0, 0])
		const { txid, vout } = parseOutpoint(NAME_OUTPOINT)
		expect(bytes).toEqual(Array.from(outpointToWire(txid, vout)))
		expect(derivationSuffix).toBe('cGF5b3V0')
	})

	test('the listing pays the BRC-29 payout of the listed-from outpoint', async () => {
		const { wallet, out } = await listing()
		const decoded = OrdLockV2.decode(LockingScript.fromHex(out.lockingScript))
		if (!decoded) throw new Error('not a v2 listing')
		expect(decoded.price).toBe(5000n)
		const payout = OrdLockV2.payoutOutput(
			LockingScript.fromHex(out.lockingScript),
		)
		const address = await opnsPayoutAddress(
			createContext(wallet),
			NAME_OUTPOINT,
		)
		expect(payout.lockingScript.toHex()).toBe(new P2PKH().lock(address).toHex())

		// The listing row's CI key ID is the listed-from outpoint.
		const ci = JSON.parse(out.customInstructions ?? '')
		expect(ci.protocolID).toEqual(OPNS_NAME_PROTOCOL)
		expect(ci.keyID).toBe(NAME_OUTPOINT)

		// The wallet's `wallet payment` check: derivePrivateKey under BRC-29
		// with the sender = this wallet's own identity key.
		const { derivationPrefix, derivationSuffix } =
			opnsPayoutDerivation(NAME_OUTPOINT)
		const priv = new KeyDeriver(ROOT).derivePrivateKey(
			[2, '3241645161d8'],
			`${derivationPrefix} ${derivationSuffix}`,
			ROOT.toPublicKey().toString(),
		)
		expect(priv.toAddress()).toBe(address)
	})

	test('payAddress overrides the payout', async () => {
		const other = PrivateKey.fromRandom().toPublicKey().toAddress()
		const { out } = await listing(other)
		const payout = OrdLockV2.payoutOutput(
			LockingScript.fromHex(out.lockingScript),
		)
		expect(payout.lockingScript.toHex()).toBe(new P2PKH().lock(other).toHex())
	})
})
