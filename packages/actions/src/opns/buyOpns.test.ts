import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { OrdLockV2 } from '@1sat/templates'
import {
	DEPOSIT_BASKET,
	formatOrdinalOutpoint,
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
} from '@1sat/types'
import {
	type CreateActionArgs,
	LockingScript,
	MerklePath,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	PublicKey,
	Transaction,
	UnlockingScript,
	type WalletInterface,
} from '@bsv/sdk'
import { createContext } from '../types.js'
import { buyOpns } from './index.js'

const ROOT = 'https://names.example'
const SELLER = new PrivateKey(9101).toAddress()
const ORIGIN = `${'cd'.repeat(32)}.2`

/** A proven listing of a name for 1000 sats at output 0. */
function listingTx(): Transaction {
	const tx = new Transaction()
	tx.addOutput({
		satoshis: 1,
		lockingScript: OrdLockV2.lock(SELLER, SELLER, 1000) as LockingScript,
	})
	tx.merklePath = new MerklePath(1, [
		[{ offset: 0, hash: tx.id('hex'), txid: true }],
	])
	return tx
}
const LISTING = listingTx()
const OUTPOINT = `${LISTING.id('hex')}.0`

/** The buyer: ProtoWallet keys, nothing held; createAction records. */
function buyer() {
	const proto = new ProtoWallet(new PrivateKey(9102))
	const created: CreateActionArgs[] = []
	const wallet = Object.assign(Object.create(proto), {
		listOutputs: async () => ({ totalOutputs: 0, outputs: [], BEEF: [] }),
		createAction: async (args: CreateActionArgs) => {
			created.push(args)
			const tx = new Transaction()
			tx.addInput({
				sourceTransaction: LISTING,
				sourceOutputIndex: 0,
				unlockingScript: new UnlockingScript([]),
			})
			for (const o of args.outputs ?? []) {
				tx.addOutput({
					satoshis: o.satoshis,
					lockingScript: LockingScript.fromHex(o.lockingScript),
				})
			}
			return { txid: tx.id('hex'), tx: tx.toAtomicBEEF() }
		},
	}) as WalletInterface
	return { proto, created, ctx: createContext(wallet) }
}

const realFetch = globalThis.fetch
let asked: string[] = []
/** What the overlay answers: the outpoint route and `ls_opns` `name`. */
let known: boolean
let current: { beef: number[]; outputIndex: number } | undefined

beforeEach(() => {
	asked = []
	known = true
	current = { beef: LISTING.toBEEF(), outputIndex: 0 }
	globalThis.fetch = (async (url: RequestInfo | URL) => {
		const path = String(url).slice(ROOT.length)
		asked.push(path)
		if (path.startsWith('/opns/output/')) {
			return known
				? Response.json({ name: 'alice', origin: ORIGIN })
				: Response.json({ message: 'no name' }, { status: 404 })
		}
		if (path === '/overlay/lookup') {
			return Response.json({
				type: 'output-list',
				outputs: current ? [current] : [],
			})
		}
		if (path === '/overlay/submit') {
			return Response.json({
				tm_opns: { outputsToAdmit: [2], coinsToRetain: [], coinsRemoved: [1] },
			})
		}
		throw new Error(`unexpected fetch ${url}`)
	}) as typeof fetch
})

afterEach(() => {
	globalThis.fetch = realFetch
})

describe('buyOpns', () => {
	test("buys from the overlay's answer, with no services; then submits", async () => {
		const { ctx, created, proto } = buyer()
		expect(ctx.services).toBeUndefined()
		const res = await buyOpns.execute(ctx, {
			outpoint: OUTPOINT,
			opnsOverlay: ROOT,
		})
		expect(res.error).toBeUndefined()
		expect(res.overlay?.admitted).toEqual([2])
		expect(asked).toEqual([
			`/opns/output/${OUTPOINT}`,
			'/overlay/lookup',
			'/overlay/submit',
		])

		// The front funding the v2 purchase needs, then the purchase itself.
		expect(created).toHaveLength(2)
		expect(created[0].outputs?.[0].basket).toBe(DEPOSIT_BASKET)
		const args = created[1]
		expect(args.inputs?.map((i) => i.outpoint)).toContain(OUTPOINT)
		const receive = args.outputs?.find((o) => o.basket === OPNS_BASKET)
		const { publicKey } = await proto.getPublicKey({
			protocolID: OPNS_NAME_PROTOCOL,
			keyID: OUTPOINT,
			counterparty: 'self',
			forSelf: true,
		})
		expect(receive?.lockingScript).toBe(
			new P2PKH().lock(PublicKey.fromString(publicKey).toAddress()).toHex(),
		)
		expect(receive?.tags).toEqual(
			expect.arrayContaining([
				'opns',
				'type:application/op-ns',
				`origin:${formatOrdinalOutpoint(ORIGIN)}`,
			]),
		)
		expect(JSON.parse(receive?.customInstructions ?? '')).toMatchObject({
			protocolID: OPNS_NAME_PROTOCOL,
			keyID: OUTPOINT,
			name: 'alice',
		})
	})

	const REFUSAL =
		"the overlay's current output for this name is not this listing"

	test('a listing the name has left: the wallet is never called', async () => {
		const later = new Transaction()
		later.addInput({
			sourceTransaction: LISTING,
			sourceOutputIndex: 0,
			unlockingScript: new UnlockingScript([]),
		})
		later.addOutput({ satoshis: 1, lockingScript: new LockingScript([]) })
		current = { beef: later.toBEEF(), outputIndex: 0 }
		const { ctx, created } = buyer()
		expect(
			await buyOpns.execute(ctx, { outpoint: OUTPOINT, opnsOverlay: ROOT }),
		).toEqual({ error: REFUSAL })
		expect(created).toEqual([])
	})

	test('an outpoint the overlay does not know: the wallet is never called', async () => {
		known = false
		const { ctx, created } = buyer()
		expect(
			await buyOpns.execute(ctx, { outpoint: OUTPOINT, opnsOverlay: ROOT }),
		).toEqual({ error: REFUSAL })
		expect(created).toEqual([])
	})

	test('a failed read: its error, the wallet is never called', async () => {
		globalThis.fetch = (async () => {
			throw new Error('connection refused')
		}) as unknown as typeof fetch
		const { ctx, created } = buyer()
		expect(
			await buyOpns.execute(ctx, { outpoint: OUTPOINT, opnsOverlay: ROOT }),
		).toEqual({ error: 'connection refused' })
		expect(created).toEqual([])
	})
})
