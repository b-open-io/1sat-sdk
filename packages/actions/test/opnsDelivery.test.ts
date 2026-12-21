import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { OPNS_BASKET, OPNS_NAME_PROTOCOL } from '@1sat/types'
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
const RECIPIENT_ADDRESS = PrivateKey.fromRandom().toPublicKey().toAddress()
const HANDLE = '@bob@names.example'
const RESOLVED_BOX = 'https://messagebox.names.example'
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
	const identityRequests: unknown[] = []
	const wallet = Object.assign(Object.create(proto), {
		listOutputs: async () => ({
			outputs: [source],
			BEEF: [1],
			totalOutputs: 1,
		}),
		getPublicKey: async (args: Parameters<ProtoWallet['getPublicKey']>[0]) => {
			if (args.identityKey) identityRequests.push(args)
			return proto.getPublicKey(args)
		},
		createAction: async (args: CreateActionArgs) => {
			created.push(args)
			return signedFor(args)
		},
	}) as WalletInterface
	return { ctx: createContext(wallet), created, identityRequests }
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
	test('exactly one destination', async () => {
		const { ctx } = makeContext()
		expect((await sendOpns.execute(ctx, { id: 'name-id' })).error).toBe(
			'must-provide-exactly-one-destination',
		)
		expect(
			(
				await sendOpns.execute(ctx, {
					id: 'name-id',
					handle: HANDLE,
					address: RECIPIENT_ADDRESS,
				})
			).error,
		).toBe('must-provide-exactly-one-destination')
	})

	test('self: re-filed in opns under [1,"opns name"], key ID = the source outpoint', async () => {
		const { ctx, created, identityRequests } = makeContext()
		const res = await sendOpns.execute(ctx, {
			id: 'name-id',
			counterparty: 'self',
			usePermissionModule: true,
		})
		expect(res.error).toBeUndefined()
		expect('deliveries' in res).toBe(false)
		expect(identityRequests).toHaveLength(0)
		const out = created[0].outputs?.[0]
		expect(out?.basket).toBe(OPNS_BASKET)
		const ci = JSON.parse(out?.customInstructions ?? '')
		expect(ci.protocolID).toEqual(OPNS_NAME_PROTOCOL)
		expect(ci.keyID).toBe(SOURCE_OUTPOINT)
		expect(ci.counterparty).toBe('self')
		const { publicKey } = await new ProtoWallet(SENDER).getPublicKey({
			protocolID: OPNS_NAME_PROTOCOL,
			keyID: SOURCE_OUTPOINT,
			forSelf: true,
		})
		expect(out?.lockingScript).toBe(
			new P2PKH().lock(PublicKey.fromString(publicKey).toAddress()).toHex(),
		)
		expect(created[0].options?.noSend).toBeUndefined()
	})

	test('handle: noSend with p nosend expiry never, one envelope with the BRC-232 body', async () => {
		const { ctx, created } = makeContext()
		const res = await sendOpns.execute(ctx, {
			id: 'name-id',
			handle: HANDLE,
			memo: 'yours now',
			usePermissionModule: true,
		})
		expect(res.error).toBeUndefined()
		expect(res.delivered).toBe('envelope')
		expect(Transaction.fromAtomicBEEF(res.tx ?? []).id('hex')).toBe(
			res.txid ?? '',
		)

		expect(created).toHaveLength(1)
		const args = created[0]
		expect(args.options?.noSend).toBe(true)
		expect(args.options?.randomizeOutputs).toBe(false)
		expect(args.labels).toContain('p nosend expiry never')
		expect(
			args.labels?.filter((l) => l.startsWith('p nosend expiry ')),
		).toEqual(['p nosend expiry never'])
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

	test('handle: a failed delivery returns the noSend transfer with the error', async () => {
		Object.assign(messageRelay, {
			sendCborMessage: async () => {
				throw new Error('messagebox 503')
			},
		})
		const { ctx } = makeContext()
		const res = await sendOpns.execute(ctx, {
			id: 'name-id',
			handle: HANDLE,
			usePermissionModule: true,
		})
		expect(res.error).toBe('delivery-failed: messagebox 503')
		expect(res.txid).toBeDefined()
		expect(res.tx).toBeDefined()
	})

	test('identity key: the new tuple, broadcast, not delivered, deliveries answered', async () => {
		const { ctx, created, identityRequests } = makeContext()
		const res = await sendOpns.execute(ctx, {
			id: 'name-id',
			counterparty: RECIPIENT_ID,
			usePermissionModule: true,
		})
		expect(res.error).toBeUndefined()
		expect(relayed).toHaveLength(0)
		expect(created[0].options?.noSend).toBeUndefined()
		expect(created[0].labels ?? []).not.toContain('p nosend expiry never')
		expect(created[0].outputs?.[0].lockingScript).toBe(
			new P2PKH().lock(await recipientAddress()).toHex(),
		)
		expect(identityRequests).toHaveLength(1)
		expect(res.deliveries).toEqual([
			{
				outputIndex: 0,
				keyID: SOURCE_OUTPOINT,
				protocolID: OPNS_NAME_PROTOCOL,
				senderIdentityKey: SENDER_ID,
				counterparty: SENDER_ID,
				recipientIdentityKey: RECIPIENT_ID,
			},
		])
	})

	test('address: locks to the address, as before', async () => {
		const { ctx, created, identityRequests } = makeContext()
		const res = await sendOpns.execute(ctx, {
			id: 'name-id',
			address: RECIPIENT_ADDRESS,
			usePermissionModule: true,
		})
		expect(res.error).toBeUndefined()
		expect('deliveries' in res).toBe(false)
		expect(identityRequests).toHaveLength(0)
		expect(relayed).toHaveLength(0)
		expect(created[0].outputs?.[0].lockingScript).toBe(
			new P2PKH().lock(RECIPIENT_ADDRESS).toHex(),
		)
	})
})
