/**
 * BRC-100 promises an output's `lockingScript` as a hex string. The column is
 * a BLOB, which SQLite hands back as bytes.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	MerklePath,
	P2PKH,
	PrivateKey,
	Transaction,
	type WalletInterface,
} from '@bsv/sdk'
import { createNodeWallet, type NodeWalletResult } from '../src/index.js'

const dir = mkdtempSync(join(tmpdir(), 'storage-script-'))
const realFetch = globalThis.fetch
const script = new P2PKH().lock(PrivateKey.fromRandom().toAddress())
let node: NodeWalletResult
let wallet: WalletInterface

beforeAll(async () => {
	const tx = new Transaction()
	tx.addOutput({ satoshis: 1, lockingScript: script })
	tx.merklePath = new MerklePath(800000, [
		[
			{ offset: 0, hash: tx.id('hex'), txid: true },
			{ offset: 1, duplicate: true },
		],
	])
	// The proof's block header, the one thing the wallet asks the network for.
	const header = new Uint8Array(80)
	header.set(Buffer.from(tx.id('hex'), 'hex').reverse(), 36)
	globalThis.fetch = (async (url: RequestInfo | URL) => {
		const s = String(url instanceof Request ? url.url : url)
		if (s.includes('/chaintracks/headers')) return new Response(header)
		if (s.includes('/chaintracks/height')) return Response.json(900000)
		return new Response('no', { status: 500 })
	}) as typeof fetch
	node = await createNodeWallet({
		privateKey: PrivateKey.fromRandom(),
		chain: 'main',
		storageIdentityKey: 'locking-script',
		storage: { provider: 'bun-sqlite', filename: join(dir, 'wallet.db') },
		skipInitialMonitor: true,
	})
	const tracker = {
		isValidRootForHeight: async () => true,
		currentHeight: async () => 900000,
	}
	Object.assign(node.services, { getChainTracker: async () => tracker })
	wallet = node.wallet as unknown as WalletInterface
	await wallet.internalizeAction({
		tx: tx.toAtomicBEEF(),
		description: 'store one output',
		labels: ['stored'],
		outputs: [
			{
				outputIndex: 0,
				protocol: 'basket insertion',
				insertionRemittance: { basket: 'things', tags: ['thing'] },
			},
		],
	})
})

afterAll(async () => {
	globalThis.fetch = realFetch
	await node?.destroy()
	rmSync(dir, { recursive: true, force: true })
})

test('listOutputs returns the locking script as the hex string stored', async () => {
	// With and without tags are two separate queries.
	for (const tags of [undefined, ['thing']]) {
		const { outputs } = await wallet.listOutputs({
			basket: 'things',
			tags,
			include: 'locking scripts',
		})
		expect(outputs.map((o) => o.lockingScript)).toEqual([script.toHex()])
	}
})

test('listActions returns the locking script as the hex string stored', async () => {
	const { actions } = await wallet.listActions({
		labels: ['stored'],
		includeOutputs: true,
		includeOutputLockingScripts: true,
	})
	expect(actions[0].outputs?.map((o) => o.lockingScript)).toEqual([
		script.toHex(),
	])
})
