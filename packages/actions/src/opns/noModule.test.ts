import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
	LEGACY_ONESAT_PROTOCOL,
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
} from '@1sat/types'
import {
	Beef,
	type CreateActionArgs,
	type CreateSignatureArgs,
	LockingScript,
	MerklePath,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	PublicKey,
	type SignActionArgs,
	Transaction,
	UnlockingScript,
	type WalletInterface,
	type WalletProtocol,
} from '@bsv/sdk'
import { messageRelay } from '../metanet/relay.js'
import { buildOrdLockScript } from '../ordinals/index.js'
import { createContext } from '../types.js'
import {
	cancelOpnsListing,
	deregisterOpns,
	type OpnsOperationResponse,
	registerOpns,
	sellOpns,
	sendOpns,
} from './index.js'

const OWNER = PrivateKey.fromHex('51'.repeat(32))
const RECIPIENT_ID = PrivateKey.fromHex('52'.repeat(32))
	.toPublicKey()
	.toString()
const HANDLE = '@bob@names.example'
const opnsOverlay = 'https://opns.example'
const id = 'name-1'
const KEY_ID = `${'ab'.repeat(32)}.0`

const realRelay = { ...messageRelay }
const realFetch = globalThis.fetch

beforeEach(() => {
	Object.assign(messageRelay, {
		sendCborMessage: async () => ({ status: 'success' }),
	})
	globalThis.fetch = (async (url: RequestInfo | URL) => {
		const u = String(url)
		if (u === `${opnsOverlay}/overlay/submit`) {
			return Response.json({
				tm_opns: { outputsToAdmit: [0], coinsToRetain: [], coinsRemoved: [0] },
			})
		}
		if (u === 'https://names.example/manifest.json') {
			return Response.json({ metanet: { handles: { version: '1.0' } } })
		}
		if (u.startsWith('https://names.example/.well-known/metanet-handles/')) {
			return Response.json({
				metanetHandles: '1.0',
				handle: 'bob',
				domain: 'names.example',
				identityKey: RECIPIENT_ID,
				certificate: { subject: RECIPIENT_ID },
				messagebox: 'https://messagebox.names.example',
				ttl: 3600,
				revoked: false,
			})
		}
		throw new Error(`unexpected fetch ${u}`)
	}) as typeof fetch
})

afterEach(() => {
	Object.assign(messageRelay, realRelay)
	globalThis.fetch = realFetch
})

/**
 * A wallet without the 1Sat permission module: like a permissions manager, it
 * refuses a `p <scheme>` label it has no module for (none is registered). It
 * answers an unsigned transaction, and signs nothing itself.
 */
async function plainWallet(protocolID: WalletProtocol, listed: boolean) {
	const proto = new ProtoWallet(OWNER)
	const { publicKey } = await proto.getPublicKey({
		protocolID,
		keyID: KEY_ID,
		counterparty: 'self',
		forSelf: true,
	})
	const address = PublicKey.fromString(publicKey).toAddress()
	const parent = new Transaction()
	parent.addOutput({
		lockingScript: listed
			? buildOrdLockScript(address, address, 1000)
			: new P2PKH().lock(address),
		satoshis: 1,
	})
	parent.merklePath = new MerklePath(1, [
		[{ offset: 0, hash: parent.id('hex'), txid: true }],
	])
	const outpoint = `${parent.id('hex')}.0`
	const beef = new Beef()
	beef.mergeTransaction(parent)

	const created: CreateActionArgs[] = []
	const signatures: CreateSignatureArgs[] = []
	let pending: Transaction | undefined
	const wallet = Object.assign(Object.create(proto), {
		listOutputs: async () => ({
			totalOutputs: 1,
			BEEF: beef.toBinary(),
			outputs: [
				{
					outpoint,
					satoshis: 1,
					spendable: true,
					tags: [
						'opns',
						`origin:${'0f'.repeat(32)}_2`,
						'type:application/op-ns',
						'name:alice',
						`id:${id}`,
						...(listed ? ['ordlock2', 'price:1000'] : []),
					],
					customInstructions: JSON.stringify({
						protocolID,
						keyID: KEY_ID,
						counterparty: 'self',
						name: 'alice',
					}),
				},
			],
		}),
		createSignature: async (args: CreateSignatureArgs) => {
			signatures.push(args)
			return proto.createSignature(args)
		},
		createAction: async (args: CreateActionArgs) => {
			for (const label of args.labels ?? []) {
				if (label.startsWith('p ')) {
					throw new Error(`Unsupported P-label scheme: ${label}`)
				}
			}
			created.push(args)
			pending = new Transaction()
			pending.addInput({
				sourceTransaction: parent,
				sourceOutputIndex: 0,
				unlockingScript: new UnlockingScript([]),
			})
			for (const out of args.outputs ?? []) {
				pending.addOutput({
					lockingScript: LockingScript.fromHex(out.lockingScript),
					satoshis: out.satoshis,
				})
			}
			return {
				signableTransaction: { tx: pending.toAtomicBEEF(), reference: 'ref' },
			}
		},
		signAction: async (args: SignActionArgs) => {
			if (!pending) throw new Error('nothing to sign')
			pending.inputs[0].unlockingScript = UnlockingScript.fromHex(
				args.spends[0].unlockingScript,
			)
			return { txid: pending.id('hex'), tx: pending.toAtomicBEEF() }
		},
		abortAction: async () => ({ aborted: true }),
	}) as WalletInterface
	return { ctx: createContext(wallet), created, signatures }
}

type Run = (
	ctx: ReturnType<typeof createContext>,
) => Promise<OpnsOperationResponse>

const ACTIONS: Array<[name: string, listed: boolean, run: Run]> = [
	[
		'registerOpns',
		false,
		(ctx) =>
			registerOpns.execute(ctx, {
				id,
				opnsOverlay,
				profile: { domain: '1sat.name' },
			}),
	],
	[
		'deregisterOpns',
		false,
		(ctx) => deregisterOpns.execute(ctx, { id, opnsOverlay }),
	],
	[
		'sellOpns',
		false,
		(ctx) => sellOpns.execute(ctx, { id, opnsOverlay, price: 5000 }),
	],
	[
		'sendOpns',
		false,
		(ctx) =>
			sendOpns.execute(ctx, {
				id,
				opnsOverlay,
				destination: { handle: HANDLE },
			}),
	],
	[
		'cancelOpnsListing',
		true,
		(ctx) => cancelOpnsListing.execute(ctx, { id, opnsOverlay }),
	],
]

describe('name actions on a wallet without the 1Sat permission module', () => {
	for (const [name, listed, run] of ACTIONS) {
		for (const protocolID of [OPNS_NAME_PROTOCOL, LEGACY_ONESAT_PROTOCOL]) {
			test(`${name}: no p label; the input signed under [${protocolID}]`, async () => {
				const { ctx, created, signatures } = await plainWallet(
					protocolID,
					listed,
				)
				const res = await run(ctx)
				expect(res.error).toBeUndefined()
				expect(res.txid).toBeDefined()

				expect(created).toHaveLength(1)
				const labels = created[0].labels ?? []
				expect(labels).toEqual(name === 'sendOpns' ? ['opns send'] : [])

				// The name input: a sighash signed under the row's own key data.
				const input = signatures.filter((s) => s.hashToDirectlySign)
				expect(input).toHaveLength(1)
				expect(input[0].protocolID).toEqual(protocolID)
				expect(input[0].keyID).toBe(KEY_ID)
				expect(input[0].counterparty).toBe('self')

				// A name kept by the wallet: its id:, origin: and CI name.
				const kept = created[0].outputs?.[0]
				if (name !== 'sendOpns') {
					expect(kept?.basket).toBe(OPNS_BASKET)
					expect(kept?.tags).toContain(`origin:${'0f'.repeat(32)}_2`)
					expect(kept?.tags?.some((t) => /^id:[0-9a-f]{16}_0$/.test(t))).toBe(
						true,
					)
					const ci = JSON.parse(kept?.customInstructions ?? '')
					expect(ci.protocolID).toEqual(OPNS_NAME_PROTOCOL)
					expect(ci.origin).toBe(`${'0f'.repeat(32)}_2`)
					expect(ci.name).toBe('alice')
				}
			})
		}
	}
})

describe('a send the network rejects', () => {
	test('broadcast-failed: only the error, nothing submitted, no notice', async () => {
		const { ctx, created } = await plainWallet(OPNS_NAME_PROTOCOL, false)
		const signAction = ctx.wallet.signAction
		ctx.wallet.signAction = async (args) => {
			const signed = await signAction(args)
			return {
				...signed,
				sendWithResults: [{ txid: signed.txid as string, status: 'failed' }],
			}
		}
		const asked: string[] = []
		const fakeFetch = globalThis.fetch
		globalThis.fetch = (async (url: RequestInfo | URL) => {
			asked.push(String(url))
			return fakeFetch(url)
		}) as typeof fetch
		let notices = 0
		Object.assign(messageRelay, {
			sendCborMessage: async () => {
				notices++
				return { status: 'success' }
			},
		})
		const res = await sendOpns.execute(ctx, {
			id,
			opnsOverlay,
			destination: { handle: HANDLE },
		})
		expect(res.error).toBe('broadcast-failed')
		expect(res.txid).toBeUndefined()
		expect(created).toHaveLength(1)
		expect(asked.some((u) => u.startsWith(opnsOverlay))).toBe(false)
		expect(notices).toBe(0)
	})
})
