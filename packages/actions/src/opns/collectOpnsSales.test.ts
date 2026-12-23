import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { ORDLOCK_V2_CANCEL_MARKER, OrdLockV2 } from '@1sat/templates'
import { OPNS_NAME_PROTOCOL, P1SAT_PROTOCOL } from '@1sat/types'
import {
	type InternalizeActionArgs,
	LockingScript,
	MerklePath,
	OP,
	PrivateKey,
	ProtoWallet,
	Transaction,
	UnlockingScript,
	Utils,
	type WalletInterface,
	type WalletOutput,
} from '@bsv/sdk'
import { createContext } from '../types.js'
import {
	collectOpnsSales,
	opnsPayoutAddress,
	opnsPayoutDerivation,
} from './index.js'

const ROOT = 'https://opns.example'
const KEY = new PrivateKey(5151)
const IDENTITY = KEY.toPublicKey().toString()
const PRICE = 7000

function proven(tx: Transaction): Transaction {
	tx.merklePath = new MerklePath(1, [
		[{ offset: 0, hash: tx.id('hex'), txid: true }],
	])
	return tx
}

function funding(satoshis: number): Transaction {
	const tx = new Transaction()
	tx.addOutput({ lockingScript: new LockingScript([]), satoshis })
	return proven(tx)
}

const PURCHASE_UNLOCK = new UnlockingScript([
	{ op: OP.OP_PUSHDATA1, data: new Array(200).fill(1) },
	{ op: OP.OP_0 },
])
const CANCEL_UNLOCK = new UnlockingScript([
	{ op: ORDLOCK_V2_CANCEL_MARKER.length, data: ORDLOCK_V2_CANCEL_MARKER },
	{ op: 71, data: new Array(71).fill(2) },
	{ op: 33, data: new Array(33).fill(3) },
	{ op: OP.OP_1 },
])

interface Listing {
	row: WalletOutput
	tx: Transaction
	listedFrom: string
}

const wallet = Object.create(new ProtoWallet(KEY)) as WalletInterface
const ctx = createContext(wallet)

/** A listing row: its listing transaction and the row the wallet holds. */
async function listing(
	n: number,
	opts: { payAddress?: string; ci?: string } = {},
): Promise<Listing> {
	const listedFrom = `${n.toString(16).padStart(2, '0').repeat(32)}.1`
	const payAddress =
		opts.payAddress ?? (await opnsPayoutAddress(ctx, listedFrom))
	const ordAddress = PrivateKey.fromRandom().toPublicKey().toAddress()
	const tx = new Transaction()
	tx.addOutput({
		lockingScript: OrdLockV2.lock(ordAddress, payAddress, PRICE),
		satoshis: 1,
	})
	proven(tx)
	return {
		tx,
		listedFrom,
		row: {
			outpoint: `${tx.id('hex')}.0`,
			satoshis: 1,
			spendable: true,
			lockingScript: tx.outputs[0].lockingScript.toHex(),
			tags: ['opns', 'ordlock2', `price:${PRICE}`, `name:n${n}`],
			customInstructions:
				opts.ci ??
				JSON.stringify({
					protocolID: OPNS_NAME_PROTOCOL,
					keyID: listedFrom,
					counterparty: 'self',
					name: `n${n}`,
				}),
		},
	}
}

/** A transaction spending `l` at input 1 with `unlock`; the payout at output 1. */
async function spend(l: Listing, unlock: UnlockingScript) {
	const tx = new Transaction()
	tx.addInput({
		sourceTransaction: funding(PRICE + 10),
		sourceOutputIndex: 0,
		unlockingScript: new UnlockingScript([]),
	})
	tx.addInput({
		sourceTransaction: l.tx,
		sourceOutputIndex: 0,
		unlockingScript: unlock,
	})
	tx.addOutput({ lockingScript: new LockingScript([]), satoshis: 10 })
	tx.addOutput(OrdLockV2.payoutOutput(l.tx.outputs[0].lockingScript))
	return tx
}

let rows: WalletOutput[] = []
let lookups: unknown[] = []
let answer: () => Response = () => Response.json({ outputs: [] })
const internalized: InternalizeActionArgs[] = []
const realFetch = globalThis.fetch

Object.assign(wallet, {
	listOutputs: async () => ({ outputs: rows, totalOutputs: rows.length }),
	internalizeAction: async (args: InternalizeActionArgs) => {
		internalized.push(args)
		return { accepted: true }
	},
})

beforeEach(() => {
	lookups = []
	internalized.length = 0
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		if (String(url) !== `${ROOT}/overlay/lookup`) {
			throw new Error(`unexpected fetch ${url}`)
		}
		lookups.push(JSON.parse(String(init?.body)))
		return answer()
	}) as typeof fetch
})

afterEach(() => {
	globalThis.fetch = realFetch
})

describe('collectOpnsSales', () => {
	test('one lookup; a purchase is taken in, a cancel reported, an unspent listing left', async () => {
		const sold = await listing(1)
		const cancelled = await listing(2)
		const open = await listing(3)
		rows = [sold.row, cancelled.row, open.row]
		const purchase = await spend(sold, PURCHASE_UNLOCK)
		const cancel = await spend(cancelled, CANCEL_UNLOCK)
		answer = () =>
			Response.json({
				type: 'output-list',
				outputs: [
					{ beef: purchase.toBEEF(), outputIndex: 1 },
					{ beef: cancel.toBEEF(), outputIndex: 1 },
				],
			})

		const res = await collectOpnsSales.execute(ctx, { opnsOverlay: ROOT })

		expect(lookups).toEqual([
			{
				service: 'ls_opns',
				query: {
					type: 'spender',
					outpoints: [
						sold.row.outpoint,
						cancelled.row.outpoint,
						open.row.outpoint,
					],
				},
			},
		])
		expect(res.error).toBeUndefined()
		expect(res.skipped).toEqual([])
		expect(res.collected).toEqual([
			{
				outpoint: sold.row.outpoint,
				txid: purchase.id('hex'),
				satoshis: PRICE,
				name: 'n1',
			},
		])
		expect(res.cancelled).toEqual([
			{ outpoint: cancelled.row.outpoint, txid: cancel.id('hex') },
		])

		expect(internalized).toHaveLength(1)
		const args = internalized[0]
		expect(Transaction.fromAtomicBEEF(args.tx).id('hex')).toBe(
			purchase.id('hex'),
		)
		expect(args.outputs).toEqual([
			{
				outputIndex: 1,
				protocol: 'wallet payment',
				paymentRemittance: {
					...opnsPayoutDerivation(sold.listedFrom),
					senderIdentityKey: IDENTITY,
				},
			},
		])
	})

	test('a listing paid to a payAddress and an unreadable CI are skipped, not asked', async () => {
		const other = PrivateKey.fromRandom().toPublicKey().toAddress()
		const paid = await listing(4, { payAddress: other })
		const garbled = await listing(5, { ci: 'not json' })
		const old = await listing(6, {
			ci: JSON.stringify({ protocolID: P1SAT_PROTOCOL, keyID: 'x' }),
		})
		rows = [paid.row, garbled.row, old.row]
		const res = await collectOpnsSales.execute(ctx, { opnsOverlay: ROOT })
		expect(lookups).toEqual([])
		expect(internalized).toEqual([])
		expect(res.skipped).toEqual([
			{
				outpoint: paid.row.outpoint,
				reason: 'the listing does not pay the derived payout',
			},
			{
				outpoint: garbled.row.outpoint,
				reason: 'customInstructions cannot be read',
			},
			{
				outpoint: old.row.outpoint,
				reason: 'not a listing under the OpNS name protocol',
			},
		])
	})

	test('a listing whose script cannot be read is skipped with the error, not as a wrong payout', async () => {
		const bytes = await listing(8)
		const script = Utils.toArray(bytes.row.lockingScript as string, 'hex')
		// What a storage that breaks the hex-string promise hands over.
		bytes.row.lockingScript = Uint8Array.from(script) as unknown as string
		let message = ''
		try {
			LockingScript.fromHex(bytes.row.lockingScript)
		} catch (error) {
			message = (error as Error).message
		}
		expect(message).not.toBe('')
		rows = [bytes.row]
		const res = await collectOpnsSales.execute(ctx, { opnsOverlay: ROOT })
		expect(lookups).toEqual([])
		expect(res.skipped).toEqual([
			{
				outpoint: bytes.row.outpoint,
				reason: `the listing's script cannot be read: ${message}`,
			},
		])
	})

	test('a lookup failure is reported and nothing is internalized', async () => {
		const sold = await listing(7)
		rows = [sold.row]
		answer = () => new Response('down', { status: 502 })
		const res = await collectOpnsSales.execute(ctx, { opnsOverlay: ROOT })
		expect(lookups).toHaveLength(1)
		expect(res.error).toBeDefined()
		expect(res.collected).toEqual([])
		expect(internalized).toEqual([])
	})
})
