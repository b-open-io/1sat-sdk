import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { OPNS_NAME_PROTOCOL } from '@1sat/types'
import {
	Beef,
	type CreateActionArgs,
	EncryptedMessage,
	Hash,
	type InternalizeActionArgs,
	LockingScript,
	MerklePath,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	Transaction,
	UnlockingScript,
	Utils,
	type WalletInterface,
	type WalletOutput,
} from '@bsv/sdk'
import { decode as dagCborDecode } from '@ipld/dag-cbor'
import { encryptBrc78 } from '../metanet/brc78.js'
import {
	decodeTransactionDelivery,
	transactionDeliveryBody,
} from '../metanet/delivery.js'
import { signEnvelope } from '../metanet/envelope.js'
import { syncTransactionInbox } from '../metanet/receive.js'
import { messageRelay } from '../metanet/relay.js'
import { createContext } from '../types.js'
import { deliverOpns, sendOpns } from './index.js'
import { submitNameAction } from './submit.js'

const SENDER = PrivateKey.fromHex('41'.repeat(32))
const SENDER_ID = SENDER.toPublicKey().toString()
const RECIPIENT = PrivateKey.fromHex('42'.repeat(32))
const RECIPIENT_ID = RECIPIENT.toPublicKey().toString()
const MALLORY = PrivateKey.fromHex('43'.repeat(32))
const HANDLE = '@bob@names.example'
const BOX = 'https://messagebox.names.example'
const ROOT = 'https://opns.example'
const OVERLAY_ORIGIN = `${'0e'.repeat(32)}.2`
const TAGGED_ORIGIN = `${'0f'.repeat(32)}_2`

/** A proven transaction with the given outputs. */
function proven(outputs: Array<{ satoshis: number }>): Transaction {
	const tx = new Transaction()
	for (const o of outputs) {
		tx.addOutput({
			lockingScript: new P2PKH().lock(
				PrivateKey.fromRandom().toPublicKey().toAddress(),
			),
			satoshis: o.satoshis,
		})
	}
	tx.merklePath = new MerklePath(1, [
		[{ offset: 0, hash: tx.id('hex'), txid: true }],
	])
	return tx
}

// The sender's name coin: output 1 of a proven transaction.
const NAME_PARENT = proven([{ satoshis: 50 }, { satoshis: 1 }])
const NAME_OUTPOINT = `${NAME_PARENT.id('hex')}.1`

const nameRow: WalletOutput = {
	outpoint: NAME_OUTPOINT,
	satoshis: 1,
	spendable: true,
	tags: [
		'opns',
		`origin:${TAGGED_ORIGIN}`,
		'type:application/op-ns',
		'name:alice',
		'id:name-id',
	],
	customInstructions: JSON.stringify({
		protocolID: OPNS_NAME_PROTOCOL,
		keyID: `${'b'.repeat(64)}.0`,
		counterparty: 'self',
		name: 'alice',
	}),
}

// The funding coin the sender's transfer spends.
const FUNDING = proven([{ satoshis: 1000 }])

/** What the sender's wallet built: the transaction and its createAction args. */
let built: { tx: Transaction; args: CreateActionArgs } | undefined

/** The sent transaction with its proof (its BEEF then holds no parents). */
function minedCopy(tx: Transaction): Transaction {
	const copy = Transaction.fromHex(tx.toHex())
	copy.merklePath = new MerklePath(2, [
		[{ offset: 0, hash: copy.id('hex'), txid: true }],
	])
	return copy
}

function beefOf(tx: Transaction): Beef {
	const beef = new Beef()
	beef.mergeTransaction(tx)
	return beef
}

/** What services know of the sent transaction, and the txids they were asked. */
let serviceKnows: 'nothing' | 'unmined' | 'mined' = 'nothing'
const serviceAsked: string[] = []

/** Services fake: the BEEF of the two parents, and of the sent transaction. */
const services = {
	getBeefForTxid: async (txid: string) => {
		serviceAsked.push(txid)
		const parent = [NAME_PARENT, FUNDING].find((t) => t.id('hex') === txid)
		if (parent) return beefOf(parent)
		if (serviceKnows !== 'nothing' && built?.tx.id('hex') === txid) {
			return beefOf(serviceKnows === 'mined' ? minedCopy(built.tx) : built.tx)
		}
		throw new Error(`unknown transaction ${txid}`)
	},
}

/**
 * Sender wallet: the transfer spends the name coin first, then a funding
 * coin; the requested outputs, then change. It lists no actions. `nameSats`
 * overrides the name output's value.
 */
function senderContext(nameSats?: number, row = nameRow) {
	const proto = new ProtoWallet(SENDER)
	const wallet = Object.assign(Object.create(proto), {
		listOutputs: async () => ({
			outputs: [row],
			BEEF: [1],
			totalOutputs: 1,
		}),
		createAction: async (args: CreateActionArgs) => {
			log.push('wallet')
			if (walletRefuses) throw new Error(walletRefuses)
			const funding = FUNDING
			const tx = new Transaction()
			tx.addInput({
				sourceTransaction: NAME_PARENT,
				sourceOutputIndex: 1,
				unlockingScript: new UnlockingScript([]),
			})
			tx.addInput({
				sourceTransaction: funding,
				sourceOutputIndex: 0,
				unlockingScript: new UnlockingScript([]),
			})
			for (const [i, out] of (args.outputs ?? []).entries()) {
				tx.addOutput({
					lockingScript: LockingScript.fromHex(out.lockingScript),
					satoshis: i === 0 && nameSats ? nameSats : out.satoshis,
				})
			}
			tx.addOutput({ lockingScript: new LockingScript([]), satoshis: 990 })
			built = { tx, args }
			return { txid: tx.id('hex'), tx: tx.toAtomicBEEF() }
		},
	}) as WalletInterface
	return createContext(wallet, { services: services as never })
}

/**
 * Recipient wallet: ProtoWallet crypto, a recorded internalizeAction, and
 * the `opns` rows it filed (kept across syncs in `held`).
 */
function recipientContext() {
	const internalized: InternalizeActionArgs[] = []
	const wallet = Object.assign(Object.create(new ProtoWallet(RECIPIENT)), {
		internalizeAction: async (args: InternalizeActionArgs) => {
			log.push('internalize')
			internalized.push(args)
			const txid = Transaction.fromAtomicBEEF(args.tx).id('hex')
			for (const o of args.outputs) {
				const r = o.insertionRemittance
				if (r?.basket !== 'opns') continue
				held.push({
					outpoint: `${txid}.${o.outputIndex}`,
					satoshis: 1,
					spendable: true,
					tags: r.tags ?? [],
				})
			}
			return { accepted: true }
		},
		listOutputs: async (args: { basket: string; tags?: string[] }) => {
			const outputs = held.filter(
				(o) =>
					args.basket === 'opns' &&
					(args.tags ?? []).every((t) => o.tags?.includes(t)),
			)
			return { outputs, totalOutputs: outputs.length }
		},
	}) as WalletInterface
	return { ctx: createContext(wallet), internalized }
}

// In-memory messagebox, network fake and call log, reset for each test.
interface Stored {
	recipient: string
	messageBox: string
	body: Uint8Array
	messageId: string
}
const relayed: Stored[] = []
const acknowledged: string[] = []
const held: WalletOutput[] = []
/** Acknowledged messages, gone from the box. */
const removed: string[] = []
let relayDown = false
const log: string[] = []
let routeAnswer: { name: string; origin: string } | null = null
/** What tm_opns says of a transaction it has not admitted yet. */
let admit: number[] = [0]
/** txid → the admitted outputs: a repeat submission is answered these. */
const steaks = new Map<string, number[]>()
let submitDown = false
/** What `ls_opns` `spender` answers for the name coin. */
let proofLookup: 'nothing' | 'unproven' | 'proven' | 'another' | 'down' =
	'unproven'
let walletRefuses: string | undefined
const realRelay = { ...messageRelay }
const realFetch = globalThis.fetch

beforeEach(() => {
	relayed.length = 0
	acknowledged.length = 0
	held.length = 0
	removed.length = 0
	relayDown = false
	built = undefined
	log.length = 0
	routeAnswer = { name: 'alice', origin: OVERLAY_ORIGIN }
	admit = [0]
	steaks.clear()
	submitDown = false
	proofLookup = 'unproven'
	walletRefuses = undefined
	serviceKnows = 'nothing'
	serviceAsked.length = 0
	Object.assign(messageRelay, {
		sendCborMessage: async (
			_wallet: unknown,
			_messagebox: string,
			recipient: string,
			messageBox: string,
			body: Uint8Array,
		) => {
			log.push('notice')
			if (relayDown) throw new Error('messagebox down')
			relayed.push({
				recipient,
				messageBox,
				body,
				messageId: `m${relayed.length + 1}`,
			})
			return { status: 'success' }
		},
		listCborMessages: async (
			wallet: WalletInterface,
			_messagebox: string,
			messageBox: string,
		) => {
			const { publicKey } = await wallet.getPublicKey({ identityKey: true })
			return relayed
				.filter(
					(m) =>
						m.recipient === publicKey &&
						m.messageBox === messageBox &&
						!removed.includes(m.messageId),
				)
				.map((m) => ({
					messageId: m.messageId,
					body: m.body,
					sender: new Uint8Array(33),
				}))
		},
		acknowledgeCborMessages: async (
			_wallet: unknown,
			_messagebox: string,
			ids: string[],
		) => {
			acknowledged.push(...ids)
			removed.push(...ids)
			return { status: 'success' }
		},
	})
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		const u = String(url)
		if (u === 'https://names.example/manifest.json') {
			return new Response(
				JSON.stringify({ metanet: { handles: { version: '1.0' } } }),
			)
		}
		const handle = u.match(
			/^https:\/\/names\.example\/\.well-known\/metanet-handles\/resolve\?handle=(.+)$/,
		)?.[1]
		if (handle) {
			const identityKey =
				handle === 'eve' ? MALLORY.toPublicKey().toString() : RECIPIENT_ID
			return Response.json({
				metanetHandles: '1.0',
				handle,
				domain: 'names.example',
				identityKey,
				certificate: { subject: identityKey },
				messagebox: BOX,
				ttl: 3600,
				revoked: false,
			})
		}
		if (u.startsWith(`${ROOT}/opns/output/`)) {
			log.push(`route ${u.slice(`${ROOT}/opns/output/`.length)}`)
			return routeAnswer
				? Response.json(routeAnswer)
				: Response.json(
						{ status: 'error', message: 'no name' },
						{ status: 404 },
					)
		}
		if (u === `${ROOT}/overlay/submit`) {
			if (submitDown) throw new Error('overlay down')
			const topics = new Headers(init?.headers).get('X-Topics') ?? ''
			const beef = Beef.fromBinary(
				Array.from(
					new Uint8Array(await new Response(init?.body).arrayBuffer()),
				),
			)
			const txid = beef.txs[beef.txs.length - 1].txid
			const held = steaks.get(txid)
			log.push(`submit ${topics}${held ? ' (held)' : ''}`)
			if (!held && admit.length > 0) steaks.set(txid, admit)
			return Response.json({
				[topics]: { outputsToAdmit: held ?? admit, coinsToRetain: [] },
			})
		}
		if (u === `${ROOT}/overlay/lookup`) {
			const { service, query } = JSON.parse(String(init?.body))
			expect(service).toBe('ls_opns')
			expect(query).toEqual({ type: 'spender', outpoints: [NAME_OUTPOINT] })
			log.push('spender')
			if (proofLookup === 'down') return new Response('down', { status: 500 })
			if (proofLookup === 'nothing') {
				return Response.json({ type: 'output-list', outputs: [] })
			}
			const tx = built?.tx as Transaction
			const spender =
				proofLookup === 'unproven'
					? tx
					: minedCopy(proofLookup === 'proven' ? tx : anotherSpender())
			return Response.json({
				type: 'output-list',
				outputs: [{ beef: beefOf(spender).toBinary(), outputIndex: 0 }],
			})
		}
		throw new Error(`unexpected fetch ${u}`)
	}) as typeof fetch
})

afterEach(() => {
	Object.assign(messageRelay, realRelay)
	globalThis.fetch = realFetch
})

/** A transaction other than the sent one that spends the name coin. */
function anotherSpender(): Transaction {
	const tx = new Transaction()
	tx.addInput({
		sourceTransaction: NAME_PARENT,
		sourceOutputIndex: 1,
		unlockingScript: new UnlockingScript([]),
	})
	tx.addOutput({ lockingScript: new LockingScript([]), satoshis: 1 })
	return tx
}

const SEND = {
	id: 'name-id',
	destination: { handle: HANDLE },
	opnsOverlay: ROOT,
}

/** Send `alice` to the handle; returns the send's answer. */
async function send(nameSats?: number) {
	const res = await sendOpns.execute(senderContext(nameSats), SEND)
	expect(res.error).toBeUndefined()
	expect(relayed).toHaveLength(1)
	log.length = 0
	return res
}

async function sync(opnsOverlay: string | null = ROOT) {
	const { ctx, internalized } = recipientContext()
	const res = await syncTransactionInbox.execute(ctx, {
		messageboxUrl: BOX,
		...(opnsOverlay !== null && { opnsOverlay }),
	})
	return { res, internalized }
}

describe('the order and outcomes of a send', () => {
	test('the wallet broadcasts, the overlay is submitted to, then the notice', async () => {
		const res = await sendOpns.execute(senderContext(), SEND)
		expect(log).toEqual(['wallet', 'submit tm_opns', 'notice'])
		expect(res).toEqual({
			txid: built?.tx.id('hex'),
			tx: built?.tx.toAtomicBEEF(),
			overlay: {
				admitted: [0],
				steak: { tm_opns: { outputsToAdmit: [0], coinsToRetain: [] } },
			},
			delivered: 'envelope',
		})
	})

	test('the overlay is unreachable: the notice is still sent', async () => {
		submitDown = true
		const res = await sendOpns.execute(senderContext(), SEND)
		expect(res.error).toBeUndefined()
		expect(res.overlay).toEqual({ admitted: [], error: 'overlay down' })
		expect(res.delivered).toBe('envelope')
		expect(relayed).toHaveLength(1)
	})

	test('the overlay takes nothing: the notice is still sent', async () => {
		admit = []
		const res = await sendOpns.execute(senderContext(), SEND)
		expect(res.error).toBeUndefined()
		expect(res.overlay?.note).toBe(
			"the overlay does not hold this name's current state",
		)
		expect(res.delivered).toBe('envelope')
		expect(relayed).toHaveLength(1)
	})

	test('the notice fails: the error beside the txid, the tx, the overlay answer and the tags', async () => {
		relayDown = true
		const res = await sendOpns.execute(senderContext(), SEND)
		expect(res).toEqual({
			txid: built?.tx.id('hex'),
			tx: built?.tx.toAtomicBEEF(),
			overlay: {
				admitted: [0],
				steak: { tm_opns: { outputsToAdmit: [0], coinsToRetain: [] } },
			},
			error: 'delivery-failed: messagebox down',
			tags: [
				'opns',
				`origin:${TAGGED_ORIGIN}`,
				'type:application/op-ns',
				'name:alice',
			],
		})
	})

	test('the wallet refuses or cannot broadcast: only the error, no submit, no notice', async () => {
		walletRefuses = 'WERR_REVIEW_ACTIONS'
		const res = await sendOpns.execute(senderContext(), SEND)
		expect(res).toEqual({ error: 'WERR_REVIEW_ACTIONS' })
		expect(log).toEqual(['wallet'])
		expect(relayed).toEqual([])
	})

	test('a long name and handle: the description is not cut, the one label is fixed', async () => {
		const name = 'n'.repeat(64)
		const handle = `@${'h'.repeat(40)}@names.example`
		const res = await sendOpns.execute(
			senderContext(undefined, {
				...nameRow,
				tags: ['opns', `name:${name}`, 'id:name-id'],
			}),
			{ ...SEND, destination: { handle } },
		)
		expect(res.error).toBeUndefined()
		expect(built?.args.description).toBe(`Send OpNS ${name} to ${handle}`)
		expect(built?.args.labels).toEqual(['opns send'])
	})
})

describe('an OpNS name sent to a handle and received', () => {
	test('filed with the overlay name and origin, the receiver id:, the sender as counterparty', async () => {
		const sent = await send()
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([])
		expect(res.received).toHaveLength(1)
		expect(res.received[0].names).toEqual(['alice'])
		expect(res.received[0].txid).toBe(sent.txid ?? '')
		expect(acknowledged).toEqual(['m1'])
		// The sender submitted it already: the held STEAK, then one lookup.
		expect(log).toEqual([
			`route ${NAME_OUTPOINT}`,
			'submit tm_opns (held)',
			'spender',
			'internalize',
		])

		const out = internalized[0].outputs[0]
		expect(out.outputIndex).toBe(0)
		expect(out.protocol).toBe('basket insertion')
		const r = out.insertionRemittance
		expect(r?.basket).toBe('opns')
		const id = r?.tags?.find((t) => t.startsWith('id:'))
		expect(id).toMatch(/^id:[0-9a-f]{16}_0$/)
		expect(r?.tags).toEqual([
			'opns',
			'type:application/op-ns',
			`origin:${'0e'.repeat(32)}_2`,
			'name:alice',
			id as string,
		])
		const ci = JSON.parse(r?.customInstructions ?? '')
		expect(ci.protocolID).toEqual(OPNS_NAME_PROTOCOL)
		expect(ci.keyID).toBe(NAME_OUTPOINT)
		expect(ci.counterparty).toBe(SENDER_ID)
		expect(ci.name).toBe('alice')
		expect(Transaction.fromAtomicBEEF(internalized[0].tx).id('hex')).toBe(
			sent.txid ?? '',
		)
	})

	test("the message's tags name another name and origin: filed with the overlay's", async () => {
		await send()
		routeAnswer = { name: 'carol', origin: OVERLAY_ORIGIN }
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([])
		expect(res.received[0].names).toEqual(['carol'])
		const tags = internalized[0].outputs[0].insertionRemittance?.tags ?? []
		expect(tags).toContain('name:carol')
		expect(tags).toContain(`origin:${'0e'.repeat(32)}_2`)
		expect(tags).not.toContain('name:alice')
		expect(tags).not.toContain(`origin:${TAGGED_ORIGIN}`)
	})

	test('the route answers 404: kept, nothing submitted', async () => {
		await send()
		routeAnswer = null
		const { res, internalized } = await sync()
		expect(res.received).toEqual([])
		expect(res.skipped).toEqual([
			{ messageId: 'm1', reason: `not a name at ${NAME_OUTPOINT}` },
		])
		expect(log).toEqual([`route ${NAME_OUTPOINT}`])
		expect(internalized).toEqual([])
		expect(acknowledged).toEqual([])
	})

	test('a key that is not this wallet’s (another sender signs the envelope): kept', async () => {
		await send()
		// Re-post the same content under Mallory's envelope: the counterparty
		// of the derived key is then Mallory, not the transfer's sender.
		const env = dagCborDecode(relayed[0].body) as { content: Uint8Array }
		const plaintext = EncryptedMessage.decrypt(
			Array.from(env.content),
			RECIPIENT,
		)
		relayed.length = 0
		const mallory = new ProtoWallet(MALLORY)
		const content = await encryptBrc78(mallory, plaintext, RECIPIENT_ID)
		const { envelope } = await signEnvelope(
			mallory,
			{
				metanetHandles: '1.0',
				recipient: { handle: 'bob', domain: 'names.example' },
				sender: {
					identityKey: Uint8Array.from(
						Utils.toArray(MALLORY.toPublicKey().toString(), 'hex'),
					),
				},
				created: '2026-12-21T00:00:00Z',
				payment: null,
				contentHash: Uint8Array.from(Hash.sha256(plaintext)),
			},
			Uint8Array.from(content),
		)
		relayed.push({
			recipient: RECIPIENT_ID,
			messageBox: 'transaction-delivery',
			body: envelope,
			messageId: 'm2',
		})
		const { res, internalized } = await sync()
		expect(res.received).toEqual([])
		expect(res.skipped).toEqual([
			{
				messageId: 'm2',
				reason: "output 0 does not pay this wallet's name key",
			},
		])
		expect(log).toEqual([`route ${NAME_OUTPOINT}`])
		expect(internalized).toEqual([])
	})

	test('2 satoshis: kept', async () => {
		await send(2)
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([
			{ messageId: 'm1', reason: 'output 0 is not 1 satoshi' },
		])
		expect(log).toEqual([`route ${NAME_OUTPOINT}`])
		expect(internalized).toEqual([])
	})

	test('not admitted by tm_opns: kept', async () => {
		admit = []
		const sent = await send()
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([
			{ messageId: 'm1', reason: `tm_opns did not admit ${sent.txid}.0` },
		])
		expect(log).toEqual([`route ${NAME_OUTPOINT}`, 'submit tm_opns'])
		expect(internalized).toEqual([])
		expect(acknowledged).toEqual([])
	})

	test('no opnsOverlay: overlay-required, kept, nothing asked', async () => {
		await send()
		const { res, internalized } = await sync(null)
		expect(res.skipped).toEqual([
			{ messageId: 'm1', reason: 'overlay-required' },
		])
		expect(log).toEqual([])
		expect(internalized).toEqual([])
	})
})

describe('the overlay when the name arrives', () => {
	test("the received output has been spent since: the sender's submit is still answered, taken", async () => {
		const sent = await send()
		// Judged anew it would admit nothing; the held STEAK stands.
		admit = []
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([])
		expect(res.received[0].txid).toBe(sent.txid ?? '')
		expect(log).toContain('submit tm_opns (held)')
		expect(internalized).toHaveLength(1)
	})

	test("the notice arrives before the sender's submit succeeded: the receiver's submit admits it", async () => {
		submitDown = true
		const sent = await send()
		expect(sent.overlay?.error).toBe('overlay down')
		submitDown = false
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([])
		expect(log).toEqual([
			`route ${NAME_OUTPOINT}`,
			'submit tm_opns',
			'spender',
			'internalize',
		])
		expect(internalized).toHaveLength(1)
		// The sender's submit, later: the held answer.
		const later = await submitNameAction({ tx: sent.tx }, ROOT)
		expect(later.overlay?.admitted).toEqual([0])
		expect(log.at(-1)).toBe('submit tm_opns (held)')
	})

	test('the lookup proves the transaction: the proven BEEF is internalized', async () => {
		const sent = await send()
		proofLookup = 'proven'
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([])
		expect(acknowledged).toEqual(['m1'])
		const taken = Beef.fromBinary(internalized[0].tx)
		expect(taken.atomicTxid).toBe(sent.txid)
		expect(taken.findBump(sent.txid ?? '')).toBeDefined()
		expect(taken.txs).toHaveLength(1)
		expect(internalized[0].outputs[0].insertionRemittance?.tags).toContain(
			'name:alice',
		)
		expect(log.filter((l) => l === 'spender')).toHaveLength(1)
	})

	for (const [what, answer] of [
		['no proof yet', 'unproven'],
		['no spender', 'nothing'],
		['another transaction', 'another'],
		['a failure (500)', 'down'],
	] as const) {
		test(`the lookup answers ${what}: the delivered BEEF is internalized`, async () => {
			const sent = await send()
			proofLookup = answer
			const { res, internalized } = await sync()
			expect(res.skipped).toEqual([])
			expect(acknowledged).toEqual(['m1'])
			expect(internalized[0].tx).toEqual(
				Beef.fromBinary(sent.tx ?? []).toBinaryAtomic(sent.txid ?? ''),
			)
			expect(log.filter((l) => l === 'spender')).toHaveLength(1)
		})
	}
})

describe('the notice sent again (deliverOpns)', () => {
	/** A handle send whose notice failed: sent, the recipient not told. */
	async function failedSend() {
		relayDown = true
		const res = await sendOpns.execute(senderContext(), SEND)
		relayDown = false
		expect(res.error).toStartWith('delivery-failed: ')
		expect(res.txid).toBeDefined()
		expect(res.tx).toBeDefined()
		expect(res.tags).toEqual([
			'opns',
			`origin:${TAGGED_ORIGIN}`,
			'type:application/op-ns',
			'name:alice',
		])
		expect(relayed).toEqual([])
		log.length = 0
		return res
	}

	test('from the returned tx: the same transaction is delivered and received', async () => {
		const sent = await failedSend()
		const res = await deliverOpns.execute(senderContext(), {
			tx: sent.tx,
			handle: 'bob@names.example',
			tags: ['opns', 'name:alice'],
			memo: 'yours',
		})
		expect(res).toEqual({ txid: sent.txid, tx: sent.tx, delivered: 'envelope' })
		expect(relayed).toHaveLength(1)
		const { res: got, internalized } = await sync()
		expect(got.skipped).toEqual([])
		expect(got.received[0].names).toEqual(['alice'])
		expect(Transaction.fromAtomicBEEF(internalized[0].tx).id('hex')).toBe(
			sent.txid ?? '',
		)
	})

	test('the failed answer handed straight back: the body carries the same tags', async () => {
		const sent = await failedSend()
		const res = await deliverOpns.execute(senderContext(), {
			tx: sent.tx,
			handle: HANDLE,
			tags: sent.tags,
		})
		expect(res.delivered).toBe('envelope')
		const env = dagCborDecode(relayed[0].body) as { content: Uint8Array }
		const plaintext = EncryptedMessage.decrypt(
			Array.from(env.content),
			RECIPIENT,
		)
		const body = transactionDeliveryBody(Uint8Array.from(plaintext))
		const entry = decodeTransactionDelivery(body).outputs[0]
		expect(entry.protocol).toBe('basket insertion')
		expect(
			entry.protocol === 'basket insertion' && entry.insertionRemittance.tags,
		).toEqual(sent.tags as string[])
	})

	for (const mined of [true, false]) {
		test(`from the txid, ${mined ? 'mined (services answer it without its parents)' : 'not mined yet'}: read from services, received`, async () => {
			const sent = await failedSend()
			serviceKnows = mined ? 'mined' : 'unmined'
			const res = await deliverOpns.execute(senderContext(), {
				txid: sent.txid,
				handle: HANDLE,
			})
			expect(res.error).toBeUndefined()
			expect(res.delivered).toBe('envelope')
			expect(res.txid).toBe(sent.txid)
			expect(serviceAsked).toEqual([
				sent.txid ?? '',
				NAME_PARENT.id('hex'),
				FUNDING.id('hex'),
			])
			// Only the notice: nothing is built or submitted.
			expect(log).toEqual(['notice'])
			const beef = Beef.fromBinary(res.tx ?? [])
			expect(beef.atomicTxid).toBe(sent.txid)
			expect(beef.txs).toHaveLength(3)
			const { res: got } = await sync()
			expect(got.skipped).toEqual([])
			expect(got.received[0].txid).toBe(sent.txid ?? '')
		})
	}

	test("a txid services do not know: the service's error, nothing sent", async () => {
		await failedSend()
		const txid = 'ab'.repeat(32)
		const res = await deliverOpns.execute(senderContext(), {
			txid,
			handle: HANDLE,
		})
		expect(res).toEqual({ error: `unknown transaction ${txid}` })
		expect(relayed).toEqual([])
	})

	test('by txid without services: refused', async () => {
		const sent = await failedSend()
		const { wallet } = senderContext()
		const res = await deliverOpns.execute(createContext(wallet), {
			txid: sent.txid,
			handle: HANDLE,
		})
		expect(res).toEqual({ error: 'services-required' })
	})

	test('by txid, a handle the name was not sent to: refused, nothing sent', async () => {
		const sent = await failedSend()
		serviceKnows = 'mined'
		const res = await deliverOpns.execute(senderContext(), {
			txid: sent.txid,
			handle: 'eve@names.example',
		})
		expect(res).toEqual({ txid: sent.txid, error: 'recipient-key-mismatch' })
		expect(relayed).toEqual([])
	})

	test('a handle of another identity than the output is locked for: refused, nothing sent', async () => {
		const sent = await failedSend()
		const res = await deliverOpns.execute(senderContext(), {
			tx: sent.tx,
			handle: 'eve@names.example',
		})
		expect(res).toEqual({ txid: sent.txid, error: 'recipient-key-mismatch' })
		expect(relayed).toEqual([])
	})

	test('the delivery fails again: the same txid and tx come back, nothing built', async () => {
		const sent = await failedSend()
		built = undefined
		relayDown = true
		const res = await deliverOpns.execute(senderContext(), {
			tx: sent.tx,
			handle: HANDLE,
		})
		expect(res.txid).toBe(sent.txid)
		expect(res.tx).toEqual(sent.tx)
		expect(res.error).toBe('delivery-failed: messagebox down')
		expect(built).toBeUndefined()
	})

	test('exactly one of tx or txid', async () => {
		const sent = await failedSend()
		expect(
			await deliverOpns.execute(senderContext(), {
				tx: sent.tx,
				txid: sent.txid,
				handle: HANDLE,
			}),
		).toEqual({ error: 'must-provide-exactly-one-of-tx-or-txid' })
		expect(
			await deliverOpns.execute(senderContext(), { handle: HANDLE }),
		).toEqual({
			error: 'must-provide-exactly-one-of-tx-or-txid',
		})
	})
})

describe('a second copy of a delivered name', () => {
	test('in the same sync: one filed, the copy acknowledged, nothing submitted twice', async () => {
		const sent = await send()
		await deliverOpns.execute(senderContext(), {
			tx: sent.tx,
			handle: HANDLE,
		})
		log.length = 0
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([])
		expect(acknowledged).toEqual(['m1', 'm2'])
		expect(internalized).toHaveLength(1)
		expect(res.received[0].alreadyHeld).toBeUndefined()
		expect(res.received[1]).toMatchObject({
			messageId: 'm2',
			txid: sent.txid,
			names: ['alice'],
			alreadyHeld: true,
		})
		expect(log).toEqual([
			`route ${NAME_OUTPOINT}`,
			'submit tm_opns (held)',
			'spender',
			'internalize',
			`route ${NAME_OUTPOINT}`,
		])
	})

	test('in a later sync: acknowledged, not looked up, submitted or filed again', async () => {
		const sent = await send()
		await sync()
		await deliverOpns.execute(senderContext(), {
			tx: sent.tx,
			handle: HANDLE,
		})
		acknowledged.length = 0
		log.length = 0
		admit = []
		const { res, internalized } = await sync()
		expect(res.skipped).toEqual([])
		expect(acknowledged).toEqual(['m2'])
		expect(internalized).toEqual([])
		expect(log).toEqual([`route ${NAME_OUTPOINT}`])
	})
})
