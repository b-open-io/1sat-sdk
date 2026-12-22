import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
	ORDINALS_BASKET,
	P1SAT_PROTOCOL,
} from '@1sat/types'
import {
	Beef,
	type CreateActionArgs,
	LockingScript,
	MerklePath,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	PublicKey,
	Transaction,
	type WalletInterface,
	type WalletProtocol,
} from '@bsv/sdk'
import type { OneSatContext } from '../types.js'
import { sweepOrdinals } from './index.js'

const ROOT = 'https://names.example'
const ORIGIN = `${'cd'.repeat(32)}.2`
const legacy = PrivateKey.fromHex('01'.repeat(32))
const legacyLock = new P2PKH().lock(legacy.toAddress())

/** A proven transaction with one 1-sat legacy output, unique per `seq`. */
function holder(seq: number): Transaction {
	const tx = new Transaction()
	tx.lockTime = seq
	tx.addOutput({ satoshis: 1, lockingScript: legacyLock })
	tx.merklePath = new MerklePath(1, [
		[{ offset: 0, hash: tx.id('hex'), txid: true }],
	])
	return tx
}
const [ORD, ALICE, BOB] = [holder(1), holder(2), holder(3)]
const at = (tx: Transaction) => `${tx.id('hex')}.0`
const input = (tx: Transaction) => ({
	outpoint: at(tx),
	satoshis: 1,
	lockingScript: legacyLock.toHex(),
})

/** ORDFS knows ALICE and BOB as names, ORD as an image. */
function setup() {
	const proto = new ProtoWallet(PrivateKey.fromHex('02'.repeat(32)))
	const created: CreateActionArgs[] = []
	let fetched: string[] = []
	const txs = new Map([ORD, ALICE, BOB].map((t) => [t.id('hex'), t]))
	const wallet = Object.assign(Object.create(proto), {
		createAction: async (args: CreateActionArgs) => {
			created.push(args)
			const tx = new Transaction()
			for (const o of args.outputs ?? []) {
				tx.addOutput({
					satoshis: o.satoshis,
					lockingScript: LockingScript.fromHex(o.lockingScript),
				})
			}
			tx.merklePath = new MerklePath(1, [
				[{ offset: 0, hash: tx.id('hex'), txid: true }],
			])
			return { txid: tx.id('hex'), tx: tx.toAtomicBEEF() }
		},
	}) as WalletInterface
	const ctx = {
		wallet,
		chain: 'main',
		services: {
			ordfs: {
				bulkMetadata: async (asked: string[]) =>
					Object.fromEntries(
						asked.map((op) => {
							const outpoint = op.replace(/:-2$/, '')
							return [
								op,
								outpoint === at(ORD)
									? { contentType: 'image/png', origin: 'ord_0' }
									: {
											contentType: 'application/op-ns',
											origin: 'ordfs-says_0',
											map: { name: 'ordfs-says' },
										},
							]
						}),
					),
			},
			getBeefForTxid: async (txid: string) => {
				fetched.push(txid)
				const beef = new Beef()
				beef.mergeTransaction(txs.get(txid) as Transaction)
				return beef
			},
		},
	} as unknown as OneSatContext
	return {
		ctx,
		created,
		proto,
		fetched: () => {
			const f = fetched
			fetched = []
			return f
		},
	}
}

const realFetch = globalThis.fetch
let asked: string[] = []
let submitted: number[][] = []
/** The names the overlay holds: name → the transaction holding it now. */
let held: Map<string, Transaction>
let down = false

beforeEach(() => {
	asked = []
	submitted = []
	down = false
	held = new Map([
		['alice', ALICE],
		['bob', BOB],
	])
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		const path = String(url).slice(ROOT.length)
		asked.push(path)
		if (down) throw new Error('connection refused')
		if (path.startsWith('/opns/output/')) {
			const outpoint = path.slice('/opns/output/'.length)
			for (const [name, tx] of [
				['alice', ALICE],
				['bob', BOB],
			] as const) {
				if (outpoint === at(tx)) return Response.json({ name, origin: ORIGIN })
			}
			return Response.json({ message: 'no name' }, { status: 404 })
		}
		if (path === '/overlay/lookup') {
			const tx = held.get(JSON.parse(String(init?.body)).query.name)
			return Response.json({
				type: 'output-list',
				outputs: tx ? [{ beef: tx.toBEEF(), outputIndex: 0 }] : [],
			})
		}
		if (path === '/overlay/submit') {
			submitted.push(
				Array.from(
					new Uint8Array(await new Response(init?.body as Blob).arrayBuffer()),
				),
			)
			return Response.json({
				tm_opns: { outputsToAdmit: [1], coinsToRetain: [], coinsRemoved: [1] },
			})
		}
		throw new Error(`unexpected fetch ${url}`)
	}) as typeof fetch
})

afterEach(() => {
	globalThis.fetch = realFetch
})

const sweep = (ctx: OneSatContext, txs: Transaction[], opnsOverlay?: string) =>
	sweepOrdinals.execute(ctx, {
		inputs: txs.map(input),
		keys: txs.map(() => legacy),
		...(opnsOverlay && { opnsOverlay }),
	})

const NOT_HELD = "the overlay does not hold this name's current state"

describe('sweepOrdinals and the name overlay', () => {
	test('ordinals and held names go in one transaction, input i pays output i, submitted once', async () => {
		const { ctx, created, proto } = setup()
		const res = await sweep(ctx, [ORD, ALICE, BOB], ROOT)
		expect(res.error).toBeUndefined()
		expect(res.left).toBeUndefined()
		expect(res.spentOutpoints).toEqual([at(ORD), at(ALICE), at(BOB)])
		expect(created).toHaveLength(1)
		const [args] = created
		expect(args.options?.randomizeOutputs).toBe(false)
		expect(args.options?.noSend).toBeUndefined()
		expect(args.inputs?.map((i) => i.outpoint)).toEqual([
			at(ORD),
			at(ALICE),
			at(BOB),
		])
		for (const [i, tx, protocolID, basket] of [
			[0, ORD, P1SAT_PROTOCOL, ORDINALS_BASKET],
			[1, ALICE, OPNS_NAME_PROTOCOL, OPNS_BASKET],
			[2, BOB, OPNS_NAME_PROTOCOL, OPNS_BASKET],
		] as [number, Transaction, WalletProtocol, string][]) {
			const { publicKey } = await proto.getPublicKey({
				protocolID,
				keyID: at(tx),
				counterparty: 'self',
				forSelf: true,
			})
			expect(args.outputs?.[i].lockingScript).toBe(
				new P2PKH().lock(PublicKey.fromString(publicKey).toAddress()).toHex(),
			)
			expect(args.outputs?.[i].basket).toBe(basket)
		}
		// Name and origin are the overlay's, not ORDFS's.
		expect(args.outputs?.[1].tags).toContain(`origin:${'cd'.repeat(32)}_2`)
		expect(JSON.parse(args.outputs?.[1].customInstructions ?? '').name).toBe(
			'alice',
		)
		expect(submitted).toEqual([res.beef ?? []])
		expect(res.overlay?.admitted).toEqual([1])
	})

	test('a name the overlay does not hold there stays, and is reported', async () => {
		held.set('bob', ALICE) // bob has moved on
		const { ctx, created, fetched } = setup()
		const res = await sweep(ctx, [BOB, ORD, ALICE], ROOT)
		expect(res.left).toEqual([{ outpoint: at(BOB), reason: NOT_HELD }])
		expect(res.spentOutpoints).toEqual([at(ORD), at(ALICE)])
		expect(created[0].inputs?.map((i) => i.outpoint)).toEqual([
			at(ORD),
			at(ALICE),
		])
		expect(created[0].outputs).toHaveLength(2)
		expect(fetched()).toEqual([ORD.id('hex'), ALICE.id('hex')])
		expect(submitted).toHaveLength(1)
	})

	test('every input left: no transaction, no txid', async () => {
		held.clear()
		const { ctx, created, fetched } = setup()
		expect(await sweep(ctx, [ALICE, BOB], ROOT)).toEqual({
			left: [
				{ outpoint: at(ALICE), reason: NOT_HELD },
				{ outpoint: at(BOB), reason: NOT_HELD },
			],
		})
		expect(created).toEqual([])
		expect(fetched()).toEqual([])
		expect(submitted).toEqual([])
	})

	test('no overlay given: names are left, the ordinals swept, nothing asked', async () => {
		const { ctx, created } = setup()
		const res = await sweep(ctx, [ALICE, ORD])
		expect(res.left).toEqual([
			{ outpoint: at(ALICE), reason: 'no name overlay was given' },
		])
		expect(res.spentOutpoints).toEqual([at(ORD)])
		expect(res.txid).toBeDefined()
		expect(res.overlay).toBeUndefined()
		expect(created).toHaveLength(1)
		expect(asked).toEqual([])
	})

	test('no names: no overlay is asked and nothing is submitted', async () => {
		const { ctx } = setup()
		const res = await sweep(ctx, [ORD], ROOT)
		expect(res.txid).toBeDefined()
		expect(res.spentOutpoints).toEqual([at(ORD)])
		expect(res.overlay).toBeUndefined()
		expect(asked).toEqual([])
	})

	test('a failed read: its error, nothing built', async () => {
		down = true
		const { ctx, created } = setup()
		expect(await sweep(ctx, [ORD, ALICE], ROOT)).toEqual({
			error: 'connection refused',
		})
		expect(created).toEqual([])
	})
})
