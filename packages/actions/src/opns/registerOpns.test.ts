import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Inscription } from '@1sat/templates'
import { outpointFromWire, parseOutpoint } from '@1sat/types'
import {
	IDENTITY_FIELD,
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
	OPNS_REGISTER_SIG_PLACEHOLDER_LEN,
	P1SAT_PROTOCOL,
	PROFILE_FIELD,
} from '@1sat/types'
import { decodeProfile } from '@1sat/utils'
import {
	type CreateActionArgs,
	type InternalizeActionArgs,
	LockingScript,
	MerklePath,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	PushDrop,
	Transaction,
	UnlockingScript,
	Utils,
	type WalletInterface,
} from '@bsv/sdk'
import { applyOpnsRegister } from '../apply/opnsRegister.js'
import { DIR_CONTENT_TYPE, DIR_VERSION, dirEncode } from '../ordfs/dir.js'
import { createContext } from '../types.js'
import { pushDropDecode } from '../utils/pushdrop.js'
import { registerOpns } from './index.js'

const NAME_OUTPOINT = `${'cd'.repeat(32)}.0`
const OVERLAY = 'https://names.example'
const AVATAR = `${'ef'.repeat(32)}_1`

/** What was posted to the name overlay, `<url> <topics>` with the bytes. */
const submitted: Array<{ to: string; tx: number[] }> = []
const STEAK = {
	tm_opns: { outputsToAdmit: [0], coinsToRetain: [], coinsRemoved: [0] },
}
const realFetch = globalThis.fetch

beforeEach(() => {
	submitted.length = 0
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		submitted.push({
			to: `${url} ${new Headers(init?.headers).get('X-Topics')}`,
			tx: Array.from(
				new Uint8Array(await new Response(init?.body as Blob).arrayBuffer()),
			),
		})
		return Response.json(STEAK)
	}) as typeof fetch
})

afterEach(() => {
	globalThis.fetch = realFetch
})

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

/** ProtoWallet keys + a one-row OPNS basket; createAction records its args. */
function fakeWallet(seed: number) {
	const proto = new ProtoWallet(new PrivateKey(seed))
	const created: CreateActionArgs[] = []
	const internalized: InternalizeActionArgs[] = []
	const wallet = {
		getPublicKey: proto.getPublicKey.bind(proto),
		createSignature: proto.createSignature.bind(proto),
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
							protocolID: P1SAT_PROTOCOL,
							keyID: '1sat 0',
							counterparty: 'self',
							name: 'alice',
						}),
					},
				],
			}
		},
		async createAction(args: CreateActionArgs) {
			created.push(args)
			return signedFor(args)
		},
		async internalizeAction(args: InternalizeActionArgs) {
			internalized.push(args)
			return { accepted: true }
		},
	} as unknown as WalletInterface
	return { wallet, proto, created, internalized }
}

async function draftFor(
	seed: number,
	extra: Partial<Parameters<typeof registerOpns.execute>[1]> = {},
) {
	const { wallet, proto, created } = fakeWallet(seed)
	const res = await registerOpns.execute(createContext(wallet), {
		id: 'name-1',
		opnsOverlay: OVERLAY,
		profile: { domain: '1sat.name' },
		...extra,
	})
	expect(res.error).toBeUndefined()
	expect(created).toHaveLength(1)
	const args = created[0]
	const out = args.outputs?.find((o) => o.basket === OPNS_BASKET)
	if (!out) throw new Error('no opns output')
	return { args, out, proto, res }
}

/** The draft the action emits: its script with the signature field zeroed. */
function unseal(script: string): string {
	const chunks = [...LockingScript.fromHex(script).chunks]
	// Lock (2 chunks), then the four fields, then the signature push.
	chunks[6] = {
		op: OPNS_REGISTER_SIG_PLACEHOLDER_LEN,
		data: new Array(OPNS_REGISTER_SIG_PLACEHOLDER_LEN).fill(0),
	}
	return new LockingScript(chunks).toHex()
}

async function verifySealed(proto: ProtoWallet, script: LockingScript) {
	const fields = PushDrop.decode(script).fields.map((f) => [...f])
	const signature = fields.pop() as number[]
	const { publicKey: identityKey } = await proto.getPublicKey({
		identityKey: true,
	})
	const { valid } = await new ProtoWallet('anyone').verifySignature({
		data: fields.flat(),
		signature,
		protocolID: OPNS_NAME_PROTOCOL,
		keyID: NAME_OUTPOINT,
		counterparty: identityKey,
	})
	return { valid, fields }
}

describe('registerOpns record', () => {
	test('builds identity + profile pairs, signed before createAction', async () => {
		const { out, proto } = await draftFor(9001, {
			profile: { domain: '1sat.name', name: 'Alice', avatar: AVATAR },
		})
		const { fields } = pushDropDecode(out.lockingScript)
		expect(fields).toHaveLength(5)
		expect(Utils.toUTF8(fields[0])).toBe(IDENTITY_FIELD)
		expect(Utils.toUTF8(fields[2])).toBe(PROFILE_FIELD)
		const { valid } = await verifySealed(
			proto,
			LockingScript.fromHex(out.lockingScript),
		)
		expect(valid).toBe(true)

		const { publicKey } = await proto.getPublicKey({ identityKey: true })
		expect(Utils.toHex(fields[1])).toBe(publicKey)
		const profile = decodeProfile(fields[3])
		expect(profile.domain).toBe('1sat.name')
		expect(profile.name).toBe('Alice')
		expect(outpointFromWire(profile.avatar ?? [])).toEqual(
			parseOutpoint(AVATAR),
		)
		expect(Inscription.decode(LockingScript.fromHex(out.lockingScript))).toBe(
			null,
		)
	})

	test('rejects a missing or invalid domain', async () => {
		const { wallet } = fakeWallet(9002)
		const res = await registerOpns.execute(createContext(wallet), {
			id: 'name-1',
			profile: { domain: '' },
		})
		expect(res.error).toMatch(/domain/)
	})

	test('apply swaps in the real signature (no inscription)', async () => {
		const { args, out, proto } = await draftFor(9003)
		const draft = unseal(out.lockingScript)
		out.lockingScript = draft
		await applyOpnsRegister(proto as unknown as WalletInterface, args)
		expect(out.lockingScript).not.toBe(draft)
		expect(out.lockingScript.length).toBeLessThanOrEqual(draft.length)
		const { valid, fields } = await verifySealed(
			proto,
			LockingScript.fromHex(out.lockingScript),
		)
		expect(valid).toBe(true)
		expect(fields).toHaveLength(4)
	})

	test('inscription rides after the PushDrop and survives apply', async () => {
		const content = dirEncode({
			version: DIR_VERSION,
			entries: [
				{
					name: new TextEncoder().encode('.'),
					isDir: true,
					ref: { kind: 'outpoint', txid: '12'.repeat(32), vout: 0 },
				},
			],
		})
		const { args, out, proto } = await draftFor(9004, {
			inscription: { contentType: DIR_CONTENT_TYPE, content },
		})
		out.lockingScript = unseal(out.lockingScript)
		const draftChunks = LockingScript.fromHex(out.lockingScript).chunks

		const before = Inscription.decode(LockingScript.fromHex(out.lockingScript))
		expect(before?.file.type).toBe(DIR_CONTENT_TYPE)
		expect(Array.from(before?.file.content ?? [])).toEqual(Array.from(content))

		await applyOpnsRegister(proto as unknown as WalletInterface, args)
		const sealed = LockingScript.fromHex(out.lockingScript)
		const { valid } = await verifySealed(proto, sealed)
		expect(valid).toBe(true)

		// In-place swap: only the signature push (chunk 2 + 4 fields) changed.
		expect(sealed.chunks).toHaveLength(draftChunks.length)
		sealed.chunks.forEach((chunk, i) => {
			if (i === 6) {
				expect(chunk.data?.some((b) => b !== 0)).toBe(true)
				expect(chunk.op).toBe(chunk.data?.length ?? -1)
			} else {
				expect(chunk).toEqual(draftChunks[i])
			}
		})

		const after = Inscription.decode(sealed)
		expect(after?.file.type).toBe(DIR_CONTENT_TYPE)
		expect(Array.from(after?.file.content ?? [])).toEqual(Array.from(content))
		// The envelope follows the PushDrop: its prefix is the sealed lock.
		const prefix = after?.scriptPrefix
		expect(prefix).toBeDefined()
		const prefixFields = PushDrop.decode(
			LockingScript.fromHex(prefix?.toHex() ?? ''),
		).fields
		expect(prefixFields[prefixFields.length - 1].some((b) => b !== 0)).toBe(
			true,
		)
	})

	test('apply refuses a draft locked to a different key', async () => {
		const { args, out } = await draftFor(9006)
		out.lockingScript = unseal(out.lockingScript)
		const other = new ProtoWallet(new PrivateKey(9007))
		await expect(
			applyOpnsRegister(other as unknown as WalletInterface, args),
		).rejects.toThrow(/lock key/)
	})

	test('apply refuses a positional (pre-#83) draft', async () => {
		const proto = new ProtoWallet(new PrivateKey(9005))
		const { publicKey } = await proto.getPublicKey({ identityKey: true })
		const lock = await new PushDrop(proto as unknown as WalletInterface).lock(
			[
				Utils.toArray(publicKey, 'hex'),
				new Array(OPNS_REGISTER_SIG_PLACEHOLDER_LEN).fill(0),
			],
			OPNS_NAME_PROTOCOL,
			NAME_OUTPOINT,
			'anyone',
			true,
			false,
		)
		const args: CreateActionArgs = {
			description: 'positional',
			inputs: [{ outpoint: NAME_OUTPOINT, inputDescription: 'name' }],
			outputs: [
				{
					lockingScript: lock.toHex(),
					satoshis: 1,
					outputDescription: 'bind',
					basket: OPNS_BASKET,
				},
			],
		}
		await expect(
			applyOpnsRegister(proto as unknown as WalletInterface, args),
		).rejects.toThrow(/key\/value pairs/)
	})
})

describe('registerOpns broadcasts, then submits the same transaction', () => {
	const SITE = new P2PKH()
		.lock(PrivateKey.fromRandom().toPublicKey().toAddress())
		.toHex()

	test('the wallet broadcasts; bind at 0, the site output at 1; submitted once', async () => {
		const { args, res } = await draftFor(9010, {
			outputs: [
				{
					lockingScript: SITE,
					satoshis: 500,
					outputDescription: 'hosting',
				},
			],
		})
		expect(args.options).toMatchObject({ randomizeOutputs: false })
		expect(args.options?.noSend).toBeUndefined()
		expect(args.outputs).toHaveLength(2)
		expect(args.outputs?.[0].basket).toBe(OPNS_BASKET)
		expect(args.outputs?.[1]).toEqual({
			lockingScript: SITE,
			satoshis: 500,
			outputDescription: 'hosting',
		})
		const tx = Transaction.fromAtomicBEEF(res.tx ?? [])
		expect(tx.id('hex')).toBe(res.txid ?? '')
		expect(tx.outputs[1].lockingScript.toHex()).toBe(SITE)
		expect(submitted).toEqual([
			{ to: `${OVERLAY}/overlay/submit tm_opns`, tx: res.tx ?? [] },
		])
		expect(res.overlay).toEqual({ admitted: [0], steak: STEAK })
	})

	test('through a fundingProvider the funded transaction is answered and submitted', async () => {
		const { wallet, internalized } = fakeWallet(9012)
		let funded: { txid: string; tx: number[] } | undefined
		const res = await registerOpns.execute(createContext(wallet), {
			id: 'name-1',
			opnsOverlay: OVERLAY,
			profile: { domain: '1sat.name' },
			fundingProvider: {
				async fund(args) {
					funded = signedFor(args)
					return funded
				},
			},
		})
		expect(res.error).toBeUndefined()
		expect(funded).toBeDefined()
		expect(res.txid).toBe(funded?.txid)
		expect(Transaction.fromAtomicBEEF(res.tx ?? []).id('hex')).toBe(
			funded?.txid ?? '',
		)
		expect(internalized).toHaveLength(1)
		expect(submitted.map((s) => s.tx)).toEqual([funded?.tx ?? []])
	})
})
