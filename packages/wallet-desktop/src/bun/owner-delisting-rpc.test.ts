import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { OPNS_BASKET, ORDINALS_BASKET } from '@1sat/types'
import type { WalletInterface } from '@bsv/sdk'
import { parseSync, Visitor } from 'vite'
import { DEFAULT_OPNS_OVERLAY } from '../shared/constants.js'
import {
	guardListingWallet,
	serializeListingOperation,
} from './owner-delisting.js'

// Exercise real RPC/lifecycle function bodies without loading Electrobun or wallets.
function sourceFunction(
	file: string,
	name: string,
	bindings: Record<string, unknown>,
	scope?: string,
) {
	const text = readFileSync(new URL(file, import.meta.url), 'utf8')
	const { program, errors } = parseSync(file, text)
	if (errors.length) throw new Error(`Cannot parse ${file}`)
	let code: string | undefined
	let inScope = scope ? 0 : 1
	let scopeFound = false
	const slice = (node: { start: number; end: number }) =>
		text.slice(node.start, node.end)
	new Visitor({
		FunctionDeclaration(node) {
			if (scope && node.id?.name === scope) {
				inScope++
				scopeFound = true
			}
			if (inScope && node.id?.name === name) code = slice(node)
		},
		'FunctionDeclaration:exit'(node) {
			if (scope && node.id?.name === scope) inScope--
		},
		ObjectExpression(node) {
			if (!inScope) return
			for (const property of node.properties)
				if (
					property.type === 'Property' &&
					property.kind === 'init' &&
					!property.method &&
					!property.shorthand &&
					property.key.type === 'Identifier' &&
					property.key.name === name
				)
					code = slice(property.value)
		},
		VariableDeclarator(node) {
			if (
				inScope &&
				node.id.type === 'Identifier' &&
				node.id.name === name &&
				node.init?.type === 'CallExpression' &&
				node.init.arguments[0]
			)
				code = slice(node.init.arguments[0])
		},
	}).visit(program)
	if (scope && !scopeFound) throw new Error(`Missing scope ${scope}`)
	if (!code) throw new Error(`Missing function ${name}`)
	const compiled = new Bun.Transpiler({
		loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
		deadCodeElimination: false,
	}).transformSync(
		`(${code.replace("await import('@1sat/actions')", 'actions')})`,
	)
	// One Error across the harness contexts, so `instanceof Error` holds between them.
	return runInNewContext(compiled, { ...bindings, AbortController, Error })
}

function rpcFixture(
	options: { funding?: { txid?: string; error?: string } } = {},
) {
	let walletCalls = 0
	const wallet = {
		createAction: async () => {
			walletCalls++
			return {}
		},
	} as unknown as WalletInterface
	const original = { wallet, services: {} }
	let current = original
	const observed = { scans: 0, funding: 0 }
	const snapshot = {
		listings: [
			{ outpoint: 'fresh-listing.0', satoshis: 1, lockingScript: 'listing' },
		],
		funding: [
			{ outpoint: 'fresh-funding.0', satoshis: 1000, lockingScript: 'funding' },
		],
	}
	const bindings = {
		requireWallet: () => current,
		guardListingWallet,
		serializeListingOperation,
		createContext: (captured: WalletInterface) => ({ wallet: captured }),
		PrivateKey: {
			fromWif: () => ({
				toPublicKey: () => ({ toAddress: () => 'fixture-address' }),
			}),
		},
		scanSweepAssets: async () => {
			observed.scans++
			return snapshot
		},
		sweepBsv: {
			execute: async (
				ctx: { wallet: WalletInterface },
				input: { inputs: unknown[]; keys: unknown[] },
			) => {
				observed.funding++
				expect(input.inputs).toEqual(snapshot.funding)
				expect(input.keys).toHaveLength(1)
				await ctx.wallet.createAction({ description: 'offline fixture' })
				return options.funding ?? { txid: 'funding-receipt' }
			},
		},
	}
	return {
		handler: sourceFunction('./rpc-handlers.ts', 'sweepBsv', bindings),
		observed,
		walletCalls: () => walletCalls,
		switchWallet: () => {
			current = { wallet: {} as WalletInterface, services: {} }
		},
	}
}

describe('desktop delisting execution boundaries', () => {
	test('actual sweep RPC refreshes discovery and sweeps funding only', async () => {
		const f = rpcFixture()
		const result = await f.handler({
			wif: 'fixture',
			assets: { funding: [{ outpoint: 'stale' }], listings: [] },
		})
		expect(f.observed).toEqual({ scans: 1, funding: 1 })
		expect(result.txids).toEqual(['funding-receipt'])
	})
	test('actual manual cancellation RPC routes OpNS and ordinals to their native action', async () => {
		for (const basket of [ORDINALS_BASKET, OPNS_BASKET]) {
			const wallet = {} as WalletInterface
			const calls: string[] = []
			const handler = sourceFunction('./rpc-handlers.ts', 'cancelListing', {
				requireWallet: () => ({ wallet }),
				guardListingWallet,
				serializeListingOperation,
				createContext: (captured: WalletInterface) => ({ wallet: captured }),
				findOwnedOrdinal: async () => ({
					basket,
					output: { tags: ['ordlock2', 'id:asset'] },
				}),
				ORDLOCK_V2_TAG: 'ordlock2',
				readAssetIdTag: () => 'asset',
				OPNS_BASKET,
				DEFAULT_OPNS_OVERLAY,
				cancelOpnsListing: {
					execute: async (_ctx: unknown, input: unknown) => {
						expect(input).toEqual({
							id: 'asset',
							opnsOverlay: DEFAULT_OPNS_OVERLAY,
						})
						calls.push('opns')
						return { txid: 'receipt' }
					},
				},
				cancelOrdinalListing: {
					execute: async (_ctx: unknown, input: unknown) => {
						expect(input).toEqual({ id: 'asset' })
						calls.push('1sat')
						return { txid: 'receipt' }
					},
				},
			})
			expect((await handler({ outpoint: 'fixture.0' })).txid).toBe('receipt')
			expect(calls).toEqual([basket])
		}
	})
	test('native wallet adapter rejects the next operation after disposal', async () => {
		const controller = new AbortController()
		let calls = 0
		const wallet = {
			getPublicKey() {
				expect(this).toBe(wallet)
				calls++
				return { publicKey: 'fixture' }
			},
		} as unknown as WalletInterface
		const bound = guardListingWallet(wallet, () =>
			controller.signal.throwIfAborted(),
		)
		await bound.getPublicKey({ identityKey: true })
		controller.abort()
		expect(() => bound.getPublicKey({ identityKey: true })).toThrow()
		expect(calls).toBe(1)
	})
	test('shared queue serializes auto/manual cancellation and permits retry after failure', async () => {
		const wallet = {} as WalletInterface
		let release!: () => void
		const held = new Promise<void>((resolve) => {
			release = resolve
		})
		const calls: string[] = []
		const first = serializeListingOperation(wallet, async () => {
			calls.push('auto')
			await held
			throw new Error('retry')
		})
		const second = serializeListingOperation(wallet, async () => {
			calls.push('manual')
			return 'receipt'
		})
		await Promise.resolve()
		await Promise.resolve()
		expect(calls).toEqual(['auto'])
		release()
		await expect(first).rejects.toThrow('retry')
		expect(await second).toBe('receipt')
		expect(calls).toEqual(['auto', 'manual'])
	})
	test('actual lock handler removes the account before asynchronous destruction', async () => {
		const wallets = new Map<string, unknown>()
		wallets.set('account', {
			callbacks: {},
			wallet: {
				destroy: async () => {
					expect(wallets.has('account')).toBe(false)
				},
			},
		})
		const lock = sourceFunction('./wallet-manager.ts', 'lockAccount', {
			wallets,
		})
		await lock('account')
	})
})

test('Settings sweep callback retains partial receipts, rejects missing txid and can retry', async () => {
	let result: { txid?: string; txids?: string[]; error?: string } = {
		txids: ['listing-receipt'],
		error: 'Funding failed',
	}
	let stored: typeof result | null = null
	let step = ''
	let successes = 0
	const handleSweep = sourceFunction(
		'../mainview/components/blocks/sweep-wallet/use-sweep-wallet.ts',
		'handleSweep',
		{
			wifInput: 'offline-fixture',
			WIF_PATTERN: { test: () => true },
			scanResult: {},
			onSweep: async () => result,
			setStep: (value: string) => {
				step = value
			},
			setError: () => {},
			setSweepResult: (update: (previous: typeof stored) => typeof stored) => {
				stored = update(stored)
			},
			onError: () => {},
			onSuccess: () => {
				successes++
			},
		},
	)
	await handleSweep()
	expect(step).toBe('error')
	expect((stored as typeof result | null)?.txids).toEqual(['listing-receipt'])
	result = { txid: '  ', txids: [' ', ' listing-receipt '] }
	await handleSweep()
	expect(step).toBe('error')
	expect(successes).toBe(0)
	result = { txid: 'funding-receipt' }
	await handleSweep()
	expect(step).toBe('done')
	expect((stored as typeof result | null)?.txids).toEqual([
		'listing-receipt',
		'funding-receipt',
	])
	expect(successes).toBe(1)
})

test('unchecked BSV selection sweeps nothing and surfaces the rescan error', async () => {
	const f = rpcFixture()
	let step = 0
	const sweepView = sourceFunction(
		'../mainview/views/sweep/index.tsx',
		'handleSweep',
		{
			pendingWif: 'fixture',
			scanResult: {},
			rpc: {
				request: {
					sweepBsv: async (input: { includeFunding: boolean }) => {
						expect(input.includeFunding).toBe(false)
						return f.handler(input)
					},
				},
			},
			setReceipts: () => {},
			setSweepTxid: () => {},
			setStep: (value: number) => {
				step = value
			},
		},
		'SweepView',
	)
	const errors: string[] = []
	const sweepSelection = sourceFunction(
		'../mainview/views/sweep/index.tsx',
		'handleSweep',
		{
			sweepBsv: false,
			onSweep: sweepView,
			setError: (error: string) => {
				errors.push(error)
			},
			setSweeping: () => {},
		},
		'StepResults',
	)
	await sweepSelection()
	expect(errors.at(-1)).toContain('No sweepable outputs remain')
	expect(f.observed).toEqual({ scans: 1, funding: 0 })
	expect(step).toBe(0)
})

test('missing funding txid cannot complete a sweep', async () => {
	const f = rpcFixture({ funding: { txid: '  ' } })
	const result = await f.handler({ wif: 'fixture' })
	expect(result.error).toBeTruthy()
	expect(result.txids).toEqual([])
})

test('OpNS inventory reads native name metadata when its name tag is absent', async () => {
	const outputs = [
		{
			outpoint: 'a.0',
			tags: ['ordlock2'],
			customInstructions: JSON.stringify({ name: 'alice' }),
		},
		{
			outpoint: 'b.0',
			tags: ['name:preferred'],
			customInstructions: JSON.stringify({ name: 'fallback' }),
		},
		{ outpoint: 'c.0', tags: ['ordlock2'], customInstructions: '{' },
	]
	const handler = sourceFunction('./rpc-handlers.ts', 'getOpnsNames', {
		requireWallet: () => ({ wallet: {} }),
		createContext: () => ({}),
		OPNS_BASKET,
		listOwnedOutputs: async () => outputs,
	})
	expect(
		(await handler()).names.map((name: { name: string }) => name.name),
	).toEqual(['alice', 'preferred', ''])
})
