/**
 * A name listed with `sellOpns`, bought, then collected with
 * `collectOpnsSales`, over the CLI's real SQLite wallet. Only the network is
 * faked.
 */
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	collectOpnsSales,
	createContext,
	listOpns,
	sellOpns,
} from '@1sat/actions'
import { OPNS_NAME_PROTOCOL } from '@1sat/types'
import { createNodeWallet, type NodeWalletResult } from '@1sat/wallet-node'
import {
	Beef,
	MerklePath,
	P2PKH,
	PrivateKey,
	PublicKey,
	PushDrop,
	Transaction,
	Utils,
	type WalletInterface,
} from '@bsv/sdk'
import { OrdLockV2 } from '../../templates/src/index.js'

const OVERLAY = 'https://names.example'
const PRICE = 1000
const dir = mkdtempSync(join(tmpdir(), 'opns-collect-'))
const realFetch = globalThis.fetch
let node: NodeWalletResult | undefined

afterAll(async () => {
	globalThis.fetch = realFetch
	await node?.destroy()
	rmSync(dir, { recursive: true, force: true })
})

/** Mines `tx` alone in block `height`; returns that block's header. */
function mine(tx: Transaction, height: number): Uint8Array {
	tx.merklePath = new MerklePath(height, [
		[
			{ offset: 0, hash: tx.id('hex'), txid: true },
			{ offset: 1, duplicate: true },
		],
	])
	const header = new Uint8Array(80)
	header.set(Utils.toArray(tx.merklePath.computeRoot(), 'hex').reverse(), 36)
	return header
}

test('a sold name is collected from the SQLite wallet', async () => {
	const headers = new Map<string, Uint8Array>()
	let lookup: unknown[] = []
	globalThis.fetch = (async (url: RequestInfo | URL) => {
		const s = String(url instanceof Request ? url.url : url)
		if (s === `${OVERLAY}/overlay/submit`) {
			return Response.json({
				tm_opns: { outputsToAdmit: [0], coinsToRetain: [], coinsRemoved: [0] },
			})
		}
		if (s === `${OVERLAY}/overlay/lookup`) {
			return Response.json({ type: 'output-list', outputs: lookup })
		}
		if (s.includes('/chaintracks/height')) return Response.json(900000)
		if (s.includes('/chaintracks/headers')) {
			for (const [height, header] of headers) {
				if (s.includes(height)) return new Response(header as BodyInit)
			}
		}
		return new Response('no', { status: 500 })
	}) as typeof fetch

	node = await createNodeWallet({
		privateKey: PrivateKey.fromRandom(),
		chain: 'main',
		storageIdentityKey: 'opns-collect',
		storage: { provider: 'bun-sqlite', filename: join(dir, 'wallet.db') },
		skipInitialMonitor: true,
	})
	const tracker = {
		isValidRootForHeight: async () => true,
		currentHeight: async () => 900000,
	}
	Object.assign(node.services, {
		getChainTracker: async () => tracker,
		getHeight: async () => 900000,
		postBeef: async (_beef: unknown, txids: string[]) => [
			{
				name: 'fake',
				status: 'success',
				txidResults: txids.map((txid) => ({ txid, status: 'success' })),
			},
		],
	})
	const wallet = node.wallet as unknown as WalletInterface
	const ctx = createContext(wallet, {
		services: node.services,
		chain: 'main',
		isBaseWallet: true,
	})

	// The wallet holds a name and funds.
	const { publicKey: identityKey } = await wallet.getPublicKey({
		identityKey: true,
	})
	const keyID = `${'ab'.repeat(32)}.3`
	const nameLock = await new PushDrop(wallet).lock(
		[Utils.toArray('identity', 'utf8'), Utils.toArray(identityKey, 'hex'), [7]],
		OPNS_NAME_PROTOCOL,
		keyID,
		'self',
		true,
		false,
	)
	const derivationPrefix = Utils.toBase64([1])
	const derivationSuffix = Utils.toBase64([2])
	const { publicKey: fundKey } = await wallet.getPublicKey({
		protocolID: [2, '3241645161d8'],
		keyID: `${derivationPrefix} ${derivationSuffix}`,
		counterparty: 'self',
		forSelf: true,
	})
	const source = new Transaction()
	source.addOutput({ satoshis: 1, lockingScript: nameLock })
	source.addOutput({
		satoshis: 100000,
		lockingScript: new P2PKH().lock(PublicKey.fromString(fundKey).toAddress()),
	})
	headers.set('800000', mine(source, 800000))
	await wallet.internalizeAction({
		tx: source.toAtomicBEEF(),
		description: 'fund wallet',
		outputs: [
			{
				outputIndex: 0,
				protocol: 'basket insertion',
				insertionRemittance: {
					basket: 'opns',
					tags: [
						'opns',
						'type:application/op-ns',
						'id:orig_0',
						'name:timothy1',
					],
					customInstructions: JSON.stringify({
						protocolID: OPNS_NAME_PROTOCOL,
						keyID,
						counterparty: 'self',
						name: 'timothy1',
					}),
				},
			},
			{
				outputIndex: 1,
				protocol: 'wallet payment',
				paymentRemittance: {
					derivationPrefix,
					derivationSuffix,
					senderIdentityKey: identityKey,
				},
			},
		],
	})

	const sold = await sellOpns.execute(ctx, {
		id: 'orig_0',
		price: PRICE,
		opnsOverlay: OVERLAY,
	})
	expect(sold.error).toBeUndefined()
	// The listing's row carries the name in its customInstructions only.
	const held = await listOpns.execute(ctx, { names: ['timothy1'] })
	expect(held.outputs.map((o) => o.outpoint)).toEqual([`${sold.txid}.0`])
	const listing = Beef.fromBinary(sold.tx as number[]).findAtomicTransaction(
		sold.txid as string,
	) as Transaction

	// Someone buys it.
	const buyer = PrivateKey.fromRandom()
	const buyerLock = new P2PKH().lock(buyer.toAddress())
	const front = new Transaction()
	front.addOutput({ satoshis: 5000, lockingScript: buyerLock })
	headers.set('800001', mine(front, 800001))
	const purchase = new Transaction()
	purchase.addInput({
		sourceTransaction: front,
		sourceOutputIndex: 0,
		unlockingScriptTemplate: new P2PKH().unlock(buyer),
	})
	purchase.addInput({
		sourceTransaction: listing,
		sourceOutputIndex: 0,
		unlockingScriptTemplate: OrdLockV2.purchaseListing(),
	})
	for (const output of OrdLockV2.planPurchase({
		frontSatoshis: [5000],
		listings: [listing.outputs[0].lockingScript],
		receives: [{ satoshis: 1, lockingScript: buyerLock }],
		cushionScript: buyerLock,
	}).outputs) {
		purchase.addOutput(output)
	}
	await purchase.sign()
	lookup = [{ beef: purchase.toBEEF(), outputIndex: 1 }]

	const res = await collectOpnsSales.execute(ctx, { opnsOverlay: OVERLAY })
	expect(res).toEqual({
		collected: [
			{
				outpoint: `${sold.txid}.0`,
				txid: purchase.id('hex'),
				satoshis: PRICE,
				name: 'timothy1',
			},
		],
		cancelled: [],
		skipped: [],
	})
	const { outputs } = await wallet.listOutputs({ basket: 'default' })
	expect(outputs.map((o) => o.outpoint)).toContain(`${purchase.id('hex')}.1`)
})
