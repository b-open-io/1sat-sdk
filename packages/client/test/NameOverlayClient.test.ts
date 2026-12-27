import { describe, expect, test } from 'bun:test'
import {
	LockingScript,
	MerklePath,
	Transaction,
	UnlockingScript,
} from '@bsv/sdk'
import { NameOverlayClient } from '../src/index.js'

const ROOT = 'https://names.example'

interface Seen {
	url: string
	init?: RequestInit
}

function client(
	answer: (url: string, init?: RequestInit) => Response,
	seen: Seen[] = [],
): NameOverlayClient {
	const fetchImpl = (async (
		input: string | URL | Request,
		init?: RequestInit,
	) => {
		seen.push({ url: String(input), init })
		return answer(String(input), init)
	}) as typeof fetch
	return new NameOverlayClient(`${ROOT}/`, { fetch: fetchImpl })
}

/** A proven parent with `n` outputs. */
function parent(n: number): Transaction {
	const tx = new Transaction()
	for (let i = 0; i < n; i++) {
		tx.addOutput({ lockingScript: new LockingScript([]), satoshis: 1 + i })
	}
	tx.merklePath = new MerklePath(1, [
		[{ offset: 0, hash: tx.id('hex'), txid: true }],
	])
	return tx
}

/** A spender of `source` outputs `vouts`, as BEEF bytes (spender last). */
function spender(source: Transaction, vouts: number[]): Transaction {
	const tx = new Transaction()
	for (const vout of vouts) {
		tx.addInput({
			sourceTransaction: source,
			sourceOutputIndex: vout,
			unlockingScript: new UnlockingScript([]),
		})
	}
	tx.addOutput({ lockingScript: new LockingScript([]), satoshis: 1 })
	return tx
}

describe('NameOverlayClient.nameAt', () => {
	const OUTPOINT = `${'ab'.repeat(32)}.3`

	test('200 → { name, origin }', async () => {
		const seen: Seen[] = []
		const c = client(
			() => Response.json({ name: 'alice', origin: `${'cd'.repeat(32)}.2` }),
			seen,
		)
		expect(await c.nameAt(OUTPOINT)).toEqual({
			name: 'alice',
			origin: `${'cd'.repeat(32)}.2`,
		})
		expect(seen[0].url).toBe(`${ROOT}/opns/output/${OUTPOINT}`)
	})

	test('404 → null', async () => {
		const c = client(() =>
			Response.json(
				{ status: 'error', message: `no name at ${OUTPOINT}` },
				{ status: 404 },
			),
		)
		expect(await c.nameAt(OUTPOINT)).toBeNull()
	})

	test("an overlay's error body: its description is the error's message", async () => {
		const c = client(() =>
			Response.json(
				{
					status: 'error',
					code: 'ERR_SPENT',
					description: 'InputSpent: input a.1 is already spent by b',
				},
				{ status: 409 },
			),
		)
		await expect(c.nameAt(OUTPOINT)).rejects.toMatchObject({
			name: 'HttpError',
			status: 409,
			message: 'InputSpent: input a.1 is already spent by b',
		})
	})

	test('500 → throws', async () => {
		const c = client(() => new Response('down', { status: 500 }))
		await expect(c.nameAt(OUTPOINT)).rejects.toThrow()
	})
})

describe('NameOverlayClient.mineOf', () => {
	const tx = spender(parent(1), [0])
	const answering = (outputs: unknown[], seen: Seen[] = []) =>
		client(() => Response.json({ type: 'output-list', outputs }), seen)

	test('asks ls_opns mine; answers the mine and the prefix it stands for', async () => {
		const seen: Seen[] = []
		const c = answering(
			[{ beef: tx.toBEEF(), outputIndex: 1, context: [115, 113] }],
			seen,
		)
		expect(await c.mineOf('sqz')).toEqual({
			outpoint: `${tx.id('hex')}.1`,
			outputIndex: 1,
			beef: tx.toBEEF(),
			prefix: 'sq',
		})
		expect(seen).toHaveLength(1)
		expect(seen[0].url).toBe(`${ROOT}/overlay/lookup`)
		expect(JSON.parse(String(seen[0].init?.body))).toEqual({
			service: 'ls_opns',
			query: { type: 'mine', name: 'sqz' },
		})
	})

	test("the root mine: prefix ''", async () => {
		const c = answering([{ beef: tx.toBEEF(), outputIndex: 0, context: [] }])
		expect(await c.mineOf('b')).toMatchObject({ outputIndex: 0, prefix: '' })
	})

	test('a mined name: taken, with its origin and no prefix', async () => {
		const c = answering([{ beef: tx.toBEEF(), outputIndex: 2 }])
		expect(await c.mineOf('sq')).toEqual({
			outpoint: `${tx.id('hex')}.2`,
			outputIndex: 2,
			beef: tx.toBEEF(),
			taken: true,
		})
	})

	test('an empty list → null', async () => {
		expect(await answering([]).mineOf('sq')).toBeNull()
	})

	for (const status of [409, 500]) {
		test(`${status} → throws`, async () => {
			const c = client(() => new Response('no', { status }))
			await expect(c.mineOf('sq')).rejects.toThrow()
		})
	}
})

describe('NameOverlayClient.nameNow', () => {
	test("asks ls_opns name; answers the output's outpoint and BEEF", async () => {
		const src = parent(1)
		const holder = spender(src, [0])
		const seen: Seen[] = []
		const c = client(
			() =>
				Response.json({
					type: 'output-list',
					outputs: [{ beef: holder.toBEEF(), outputIndex: 0 }],
				}),
			seen,
		)
		expect(await c.nameNow('alice')).toEqual({
			outpoint: `${holder.id('hex')}.0`,
			outputIndex: 0,
			beef: holder.toBEEF(),
		})
		expect(seen).toHaveLength(1)
		expect(seen[0].url).toBe(`${ROOT}/overlay/lookup`)
		expect(seen[0].init?.method).toBe('POST')
		expect(JSON.parse(String(seen[0].init?.body))).toEqual({
			service: 'ls_opns',
			query: { type: 'name', name: 'alice' },
		})
	})

	test('an empty list → null', async () => {
		const c = client(() => Response.json({ type: 'output-list', outputs: [] }))
		expect(await c.nameNow('alice')).toBeNull()
	})

	test('a failure → throws', async () => {
		const c = client(() => new Response('down', { status: 500 }))
		await expect(c.nameNow('alice')).rejects.toThrow()
	})
})

describe('NameOverlayClient.spenders', () => {
	test('one bulk ls_opns spender query; outputs matched to the asked outpoints', async () => {
		const src = parent(3)
		const a = `${src.id('hex')}.0`
		const b = `${src.id('hex')}.2`
		const unspent = `${src.id('hex')}.1`
		const spendA = spender(src, [0])
		const spendB = spender(src, [1, 2]) // spends b at input 1
		const seen: Seen[] = []
		const c = client(
			() =>
				Response.json({
					type: 'output-list',
					outputs: [
						{ beef: spendA.toBEEF(), outputIndex: 0 },
						{ beef: spendB.toAtomicBEEF(), outputIndex: 1 },
					],
				}),
			seen,
		)
		const { spenders, unmatched } = await c.spenders([a, b, unspent])
		expect(seen).toHaveLength(1)
		expect(seen[0].url).toBe(`${ROOT}/overlay/lookup`)
		expect(seen[0].init?.method).toBe('POST')
		expect(JSON.parse(String(seen[0].init?.body))).toEqual({
			service: 'ls_opns',
			query: { type: 'spender', outpoints: [a, b, unspent] },
		})
		expect(unmatched).toEqual([])
		expect([...spenders.keys()]).toEqual([a, b])
		expect(spenders.get(a)).toEqual({
			beef: spendA.toBEEF(),
			outputIndex: 0,
			txid: spendA.id('hex'),
		})
		expect(spenders.get(b)?.txid).toBe(spendB.id('hex'))
		expect(spenders.get(b)?.outputIndex).toBe(1)
	})

	test('an empty list → an empty map, nothing asked', async () => {
		const seen: Seen[] = []
		const c = client(() => Response.json({ outputs: [] }), seen)
		const { spenders, unmatched } = await c.spenders([])
		expect(spenders.size).toBe(0)
		expect(unmatched).toEqual([])
		expect(seen).toHaveLength(0)
	})

	test('an output matching no asked outpoint is dropped and reported', async () => {
		const src = parent(2)
		const other = spender(src, [1])
		const c = client(() =>
			Response.json({
				type: 'output-list',
				outputs: [{ beef: other.toBEEF(), outputIndex: 0 }],
			}),
		)
		const { spenders, unmatched } = await c.spenders([`${src.id('hex')}.0`])
		expect(spenders.size).toBe(0)
		expect(unmatched).toEqual([{ txid: other.id('hex'), outputIndex: 0 }])
	})
})
