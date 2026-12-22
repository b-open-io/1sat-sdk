import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { OPNS_NAME_PROTOCOL } from '@1sat/types'
import {
	type CreateActionArgs,
	EncryptedMessage,
	LockingScript,
	MerklePath,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	PublicKey,
	Transaction,
	UnlockingScript,
	Utils,
	type WalletInterface,
	type WalletOutput,
} from '@bsv/sdk'
import { decode as dagCborDecode } from '@ipld/dag-cbor'
import {
	decodeTransactionDelivery,
	transactionDeliveryBody,
} from '../src/metanet/delivery.js'
import { messageRelay } from '../src/metanet/relay.js'
import { sendOpns } from '../src/opns/index.js'
import { createContext } from '../src/types.js'

const SOURCE_TXID = 'a'.repeat(64)
const SOURCE_OUTPOINT = `${SOURCE_TXID}.3`
const SENDER = PrivateKey.fromHex('31'.repeat(32))
const SENDER_ID = SENDER.toPublicKey().toString()
const RECIPIENT = PrivateKey.fromHex('32'.repeat(32))
const RECIPIENT_ID = RECIPIENT.toPublicKey().toString()
const HANDLE = '@bob@names.example'
const RESOLVED_BOX = 'https://messagebox.names.example'
const ROOT = 'https://opns.example'
const ORIGIN = `${'0f'.repeat(32)}_2`

const source: WalletOutput = {
	outpoint: SOURCE_OUTPOINT,
	satoshis: 1,
	spendable: true,
	tags: [
		'opns',
		`origin:${ORIGIN}`,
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

/** The transaction `args` describes, from a proven parent, as Atomic BEEF. */
function signedFor(args: CreateActionArgs): { txid: string; tx: number[] } {
	const parent = new Transaction()
	parent.addOutput({ lockingScript: new LockingScript([]), satoshis: 1000 })
	parent.merklePath = new MerklePath(1, [
		[{ offset: 0, hash: parent.id('hex'), txid: true }],
	])
	const tx = new Transaction()
	tx.addInput({
		sourceTransaction: parent,
		sourceOutputIndex: 0,
		unlockingScript: new UnlockingScript([]),
	})
	for (const out of args.outputs ?? []) {
		tx.addOutput({
			lockingScript: LockingScript.fromHex(out.lockingScript),
			satoshis: out.satoshis,
		})
	}
	return { txid: tx.id('hex'), tx: tx.toAtomicBEEF() }
}

/** Sender wallet: ProtoWallet keys, one name row; createAction records. */
function makeContext() {
	const proto = new ProtoWallet(SENDER)
	const created: CreateActionArgs[] = []
	const wallet = Object.assign(Object.create(proto), {
		listOutputs: async () => ({
			outputs: [source],
			BEEF: [1],
			totalOutputs: 1,
		}),
		createAction: async (args: CreateActionArgs) => {
			created.push(args)
			return signedFor(args)
		},
	}) as WalletInterface
	return { ctx: createContext(wallet), created }
}

// BRC-231 relay fake: one in-memory messagebox, restored after each test.
interface Relayed {
	messagebox: string
	recipient: string
	messageBox: string
	body: Uint8Array
}
const relayed: Relayed[] = []
const realRelay = { ...messageRelay }
const realFetch = globalThis.fetch

beforeEach(() => {
	relayed.length = 0
	Object.assign(messageRelay, {
		sendCborMessage: async (
			_wallet: unknown,
			messagebox: string,
			recipient: string,
			messageBox: string,
			body: Uint8Array,
		) => {
			relayed.push({ messagebox, recipient, messageBox, body })
			return { status: 'success' }
		},
	})
	globalThis.fetch = (async (url: RequestInfo | URL) => {
		const u = String(url)
		if (u === 'https://names.example/manifest.json') {
			return new Response(
				JSON.stringify({ metanet: { handles: { version: '1.0' } } }),
			)
		}
		if (
			u ===
			'https://names.example/.well-known/metanet-handles/resolve?handle=bob'
		) {
			return new Response(
				JSON.stringify({
					metanetHandles: '1.0',
					handle: 'bob',
					domain: 'names.example',
					identityKey: RECIPIENT_ID,
					certificate: { subject: RECIPIENT_ID },
					messagebox: RESOLVED_BOX,
					ttl: 3600,
					revoked: false,
				}),
			)
		}
		if (u === `${ROOT}/overlay/submit`) {
			return Response.json({
				tm_opns: { outputsToAdmit: [0], coinsToRetain: [] },
			})
		}
		throw new Error(`unexpected fetch ${u}`)
	}) as typeof fetch
})

afterEach(() => {
	Object.assign(messageRelay, realRelay)
	globalThis.fetch = realFetch
})

/** The key the recipient derives for the received output. */
async function recipientAddress(): Promise<string> {
	const { publicKey } = await new ProtoWallet(RECIPIENT).getPublicKey({
		protocolID: OPNS_NAME_PROTOCOL,
		keyID: SOURCE_OUTPOINT,
		counterparty: SENDER_ID,
		forSelf: true,
	})
	return PublicKey.fromString(publicKey).toAddress()
}

describe('sendOpns', () => {
	test('handle: an ordinary action with one label, then one envelope with the notice', async () => {
		const { ctx, created } = makeContext()
		const res = await sendOpns.execute(ctx, {
			id: 'name-id',
			destination: { handle: HANDLE },
			memo: 'yours now',
			opnsOverlay: ROOT,
		})
		expect(res.error).toBeUndefined()
		expect(res.delivered).toBe('envelope')
		expect(Transaction.fromAtomicBEEF(res.tx ?? []).id('hex')).toBe(
			res.txid ?? '',
		)

		expect(created).toHaveLength(1)
		const args = created[0]
		expect(args.options?.noSend).toBeUndefined()
		expect(args.options?.randomizeOutputs).toBe(false)
		expect(args.labels).toEqual(['opns send'])
		expect(args.description).toBe('Send OpNS alice to @bob@names.example')
		expect(args.outputs).toHaveLength(1)
		expect(args.outputs?.[0].basket).toBeUndefined()
		expect(args.outputs?.[0].lockingScript).toBe(
			new P2PKH().lock(await recipientAddress()).toHex(),
		)

		expect(relayed).toHaveLength(1)
		expect(relayed[0].messagebox).toBe(RESOLVED_BOX)
		expect(relayed[0].recipient).toBe(RECIPIENT_ID)
		expect(relayed[0].messageBox).toBe('transaction-delivery')
		const env = dagCborDecode(relayed[0].body) as {
			payment: unknown
			content: Uint8Array
			sender: { identityKey: Uint8Array }
		}
		expect(env.payment).toBeNull()
		expect(Utils.toHex(Array.from(env.sender.identityKey))).toBe(SENDER_ID)
		const plaintext = EncryptedMessage.decrypt(
			Array.from(env.content),
			RECIPIENT,
		)
		const body = decodeTransactionDelivery(transactionDeliveryBody(plaintext))
		expect(Utils.toHex(Array.from(body.txid))).toBe(res.txid ?? '')
		expect(body.lifecycles).toEqual([])
		expect(body.memo).toBe('yours now')
		expect(body.outputs).toEqual([
			{
				outputIndex: 0,
				protocol: 'basket insertion',
				insertionRemittance: {
					basket: 'opns',
					customInstructions: '',
					tags: [
						'opns',
						`origin:${ORIGIN}`,
						'type:application/op-ns',
						'name:alice',
					],
				},
			},
		])
	})

	test('handle: a failed notice returns the sent transfer with the error', async () => {
		Object.assign(messageRelay, {
			sendCborMessage: async () => {
				throw new Error('messagebox 503')
			},
		})
		const { ctx } = makeContext()
		const res = await sendOpns.execute(ctx, {
			id: 'name-id',
			destination: { handle: HANDLE },
			opnsOverlay: ROOT,
		})
		expect(res.error).toBe('delivery-failed: messagebox 503')
		expect(res.overlay?.admitted).toEqual([0])
		expect(res.txid).toBeDefined()
		expect(res.tx).toBeDefined()
	})
})
