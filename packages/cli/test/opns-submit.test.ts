import { afterEach, describe, expect, test } from 'bun:test'
import { PrivateKey } from '@bsv/sdk'
import {
	handleDeliveryReport,
	NOT_SUBMITTED,
	parseOpnsDestination,
	submitToNameOverlay,
} from '../src/commands/opns-submit.js'

const realFetch = globalThis.fetch
afterEach(() => {
	globalThis.fetch = realFetch
})

interface Posted {
	url: string
	topics: string | null
	body: number[]
}

function fakeOverlay(): Posted[] {
	const posted: Posted[] = []
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		const blob = init?.body as Blob
		const topics = new Headers(init?.headers).get('X-Topics')
		posted.push({
			url: String(url),
			topics,
			body: Array.from(new Uint8Array(await blob.arrayBuffer())),
		})
		return Response.json({
			tm_opns: { outputsToAdmit: [0], coinsToRetain: [] },
		})
	}) as typeof fetch
	return posted
}

describe('name commands and --opns-overlay', () => {
	test('with a root: the tx is posted to <root>/overlay/submit with X-Topics tm_opns', async () => {
		const posted = fakeOverlay()
		const res = await submitToNameOverlay([1, 2, 3], 'https://opns.example/')
		expect(posted).toEqual([
			{
				url: 'https://opns.example/overlay/submit',
				topics: 'tm_opns',
				body: [1, 2, 3],
			},
		])
		expect(res).toEqual({
			submitted: true,
			steak: { tm_opns: { outputsToAdmit: [0], coinsToRetain: [] } },
		})
	})

	test('without one: nothing is posted, and it says so', async () => {
		const posted = fakeOverlay()
		const res = await submitToNameOverlay([1, 2, 3], undefined)
		expect(posted).toEqual([])
		expect(res).toEqual({ submitted: false, note: NOT_SUBMITTED })
		expect(NOT_SUBMITTED).toBe('not submitted to a name overlay')
	})
})

describe('opns send --to', () => {
	test('self, a handle, an identity key, an address', () => {
		const key = PrivateKey.fromRandom().toPublicKey()
		expect(parseOpnsDestination('self')).toEqual({ counterparty: 'self' })
		expect(parseOpnsDestination('@bob@names.example')).toEqual({
			handle: '@bob@names.example',
		})
		expect(parseOpnsDestination('bob@names.example')).toEqual({
			handle: 'bob@names.example',
		})
		expect(parseOpnsDestination(key.toString())).toEqual({
			counterparty: key.toString(),
		})
		expect(parseOpnsDestination(key.toAddress())).toEqual({
			address: key.toAddress(),
		})
	})
})

describe('a handle send report', () => {
	const failed = {
		txid: 'ab'.repeat(32),
		tx: [1, 2, 3],
		error: 'delivery-failed: messagebox down',
	}

	test('a failed delivery keeps the txid, the tx and the command that delivers again', () => {
		expect(handleDeliveryReport(failed, false)).toEqual({
			data: {
				error: 'delivery-failed: messagebox down',
				txid: 'ab'.repeat(32),
				tx: '010203',
				again: `1sat opns deliver --txid ${'ab'.repeat(32)}`,
			},
			failed: true,
		})
		expect(handleDeliveryReport(failed, true)).toEqual({
			data: { ...failed, again: `1sat opns deliver --txid ${'ab'.repeat(32)}` },
			failed: true,
		})
	})

	test('delivered: the txid; nothing built: the error only', () => {
		expect(
			handleDeliveryReport(
				{ txid: 'cd'.repeat(32), tx: [1], delivered: 'envelope' },
				false,
			),
		).toEqual({
			data: { txid: 'cd'.repeat(32), delivered: 'envelope' },
			failed: false,
		})
		expect(handleDeliveryReport({ error: 'handle-required' }, false)).toEqual({
			data: { error: 'handle-required' },
			failed: true,
		})
	})
})
