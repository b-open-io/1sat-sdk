import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Beef, P2PKH, PrivateKey, Transaction } from '@bsv/sdk'
import { HttpError } from '../src/errors.js'
import { OneSatServices } from '../src/index.js'

type StackStatus = Awaited<ReturnType<OneSatServices['submitToStack']>>

function signedBeef(): { beef: Beef; txid: string } {
	const key = PrivateKey.fromHex(
		'0000000000000000000000000000000000000000000000000000000000000001',
	)
	const tx = new Transaction()
	tx.addOutput({
		lockingScript: new P2PKH().lock(key.toPublicKey().toAddress()),
		satoshis: 1000,
	})
	const beef = new Beef()
	beef.mergeTransaction(tx)
	return { beef, txid: tx.id('hex') }
}

function services(stack: () => Promise<StackStatus>): OneSatServices {
	const svc = new OneSatServices('main', 'https://stack.example')
	svc.submitToStack = stack
	return svc
}

const status = (txid: string, txStatus: string): StackStatus => ({
	txid,
	txStatus,
	timestamp: new Date(0).toISOString(),
})

describe('OneSatServices.postBeef', () => {
	const quiet: Array<ReturnType<typeof spyOn>> = []
	beforeEach(() => {
		for (const m of ['log', 'warn', 'error'] as const)
			quiet.push(spyOn(console, m).mockImplementation(() => {}))
	})
	afterEach(() => {
		for (const s of quiet.splice(0)) s.mockRestore()
	})

	test('stack accepts: success', async () => {
		const { beef, txid } = signedBeef()
		const svc = services(async () => status(txid, 'SEEN_ON_NETWORK'))
		const results = await svc.postBeef(beef, [txid])
		expect(results).toHaveLength(1)
		expect(results[0].name).toBe('1sat-api')
		expect(results[0].status).toBe('success')
		expect(results[0].txidResults[0]).toEqual({ txid, status: 'success' })
	})

	test('stack unreachable: serviceError, so the monitor retries', async () => {
		const { beef, txid } = signedBeef()
		const svc = services(async () => {
			throw new Error('connect ECONNREFUSED')
		})
		const results = await svc.postBeef(beef, [txid])
		expect(results).toHaveLength(1)
		expect(results[0].status).toBe('error')
		expect(results[0].txidResults[0].serviceError).toBe(true)
	})

	test('stack has no status yet: serviceError', async () => {
		const { beef, txid } = signedBeef()
		const svc = services(async () => status(txid, 'UNKNOWN'))
		const results = await svc.postBeef(beef, [txid])
		expect(results[0].status).toBe('error')
		expect(results[0].txidResults[0].serviceError).toBe(true)
	})

	test('stack rejects: final error', async () => {
		const { beef, txid } = signedBeef()
		const svc = services(async () => status(txid, 'REJECTED'))
		const results = await svc.postBeef(beef, [txid])
		expect(results).toHaveLength(1)
		expect(results[0].status).toBe('error')
		expect(results[0].txidResults[0].serviceError).toBeUndefined()
		expect(results[0].txidResults[0].doubleSpend).toBeUndefined()
	})

	test('stack reports double spend: flagged as double spend', async () => {
		const { beef, txid } = signedBeef()
		const svc = services(async () => status(txid, 'DOUBLE_SPEND_ATTEMPTED'))
		const results = await svc.postBeef(beef, [txid])
		expect(results).toHaveLength(1)
		expect(results[0].status).toBe('error')
		expect(results[0].txidResults[0].doubleSpend).toBe(true)
		expect(results[0].txidResults[0].serviceError).toBeUndefined()
	})
})

describe('OneSatServices.getUtxoStatus', () => {
	const outpoint = `${'ab'.repeat(32)}.0`
	function withTxoGet(get: () => Promise<unknown>): OneSatServices {
		const svc = new OneSatServices('main', 'https://stack.example')
		;(svc.txo as unknown as { get: () => Promise<unknown> }).get = get
		return svc
	}

	test('404 means not a UTXO', async () => {
		const svc = withTxoGet(async () => {
			throw new HttpError(404, 'not found')
		})
		const r = await svc.getUtxoStatus('', undefined, outpoint)
		expect(r.status).toBe('success')
		expect(r.isUtxo).toBe(false)
	})

	test('an unreachable stack is unknown, not spent', async () => {
		for (const err of [new Error('ECONNREFUSED'), new HttpError(503, 'down')]) {
			const svc = withTxoGet(async () => {
				throw err
			})
			const r = await svc.getUtxoStatus('', undefined, outpoint)
			expect(r.status).toBe('error')
		}
	})
})
