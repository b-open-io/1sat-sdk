import { afterEach, describe, expect, test } from 'bun:test'
import { OPNS_BASKET, OPNS_NAME_PROTOCOL } from '@1sat/types'
import {
	type CreateActionArgs,
	type InternalizeActionArgs,
	LockingScript,
	MerklePath,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	Transaction,
	UnlockingScript,
	type WalletInterface,
} from '@bsv/sdk'
import {
	deregisterOpns,
	type OpnsOperationResponse,
	sellOpns,
	sendOpns,
} from '../opns/index.js'
import { createContext } from '../types.js'
import { executeTrackedAction } from './createTrackedAction.js'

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

const realFetch = globalThis.fetch
afterEach(() => {
	globalThis.fetch = realFetch
})

const NAME_OUTPOINT = `${'cd'.repeat(32)}.1`

function fakeWallet() {
	const proto = new ProtoWallet(new PrivateKey(777))
	const internalized: InternalizeActionArgs[] = []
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
							keyID: `${'ab'.repeat(32)}.0`,
							counterparty: 'self',
						}),
					},
				],
			}
		},
		async createAction(args: CreateActionArgs) {
			return signedFor(args)
		},
		async internalizeAction(args: InternalizeActionArgs) {
			internalized.push(args)
			return { accepted: true }
		},
	} as unknown as WalletInterface
	return { wallet, internalized }
}

function expectAtomic(res: OpnsOperationResponse) {
	expect(res.error).toBeUndefined()
	expect(res.txid).toBeDefined()
	expect(Transaction.fromAtomicBEEF(res.tx ?? []).id('hex')).toBe(
		res.txid ?? '',
	)
}

describe('executeTrackedAction answers the Atomic BEEF', () => {
	test('the fundingProvider branch returns the funded tx', async () => {
		const { wallet, internalized } = fakeWallet()
		let funded: { txid: string; tx: number[] } | undefined
		const res = await executeTrackedAction(
			wallet,
			{
				description: 'funded',
				outputs: [
					{
						lockingScript: new P2PKH()
							.lock(PrivateKey.fromRandom().toPublicKey().toAddress())
							.toHex(),
						satoshis: 1,
						outputDescription: 'out',
						basket: OPNS_BASKET,
					},
				],
			},
			{
				async fund(args) {
					funded = signedFor(args)
					return funded
				},
			},
		)
		expect(res.txid).toBe(funded?.txid)
		expect(res.tx).toEqual(funded?.tx)
		expect(internalized).toHaveLength(1)
	})

	test('every name action answers tx parsing to its txid', async () => {
		const { wallet } = fakeWallet()
		const ctx = createContext(wallet)
		const common = { id: 'name-1', usePermissionModule: true }
		const opnsOverlay = 'https://names.example'
		globalThis.fetch = (async () =>
			Response.json({
				tm_opns: { outputsToAdmit: [0], coinsToRetain: [], coinsRemoved: [0] },
			})) as unknown as typeof fetch
		const spends = [
			await deregisterOpns.execute(ctx, { ...common, opnsOverlay }),
			await sellOpns.execute(ctx, { ...common, opnsOverlay, price: 10 }),
		]
		for (const res of spends) {
			expectAtomic(res)
			expect(res.overlay?.admitted).toEqual([0])
		}
		expectAtomic(
			await sendOpns.execute(ctx, { ...common, counterparty: 'self' }),
		)
		expectAtomic(
			await sendOpns.execute(ctx, {
				...common,
				address: PrivateKey.fromRandom().toPublicKey().toAddress(),
			}),
		)
	})
})
