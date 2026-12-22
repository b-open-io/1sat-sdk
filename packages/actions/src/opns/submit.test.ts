import { afterEach, describe, expect, test } from 'bun:test'
import { NameOverlayClient } from '@1sat/client'
import {
	LockingScript,
	MerklePath,
	Transaction,
	UnlockingScript,
} from '@bsv/sdk'
import { currentName, submitName, submitNameAction } from './submit.js'

const ROOT = 'https://names.example'
const TXID = 'ab'.repeat(32)
const realFetch = globalThis.fetch

interface Asked {
	url: string
	topics: string | null
	body: number[]
}

/** Stand in for the overlay: records what is posted, answers `answer`. */
function fakeOverlay(answer: () => Response): Asked[] {
	const asked: Asked[] = []
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		const body = init?.body
		asked.push({
			url: String(url),
			topics: new Headers(init?.headers).get('X-Topics'),
			body:
				body instanceof Blob
					? Array.from(new Uint8Array(await body.arrayBuffer()))
					: [],
		})
		return answer()
	}) as typeof fetch
	return asked
}

afterEach(() => {
	globalThis.fetch = realFetch
})

describe('submitName', () => {
	test('posts the BEEF once to <root>/overlay/submit under tm_opns; a trailing slash is dropped', async () => {
		const steak = { tm_opns: { outputsToAdmit: [0], coinsToRetain: [] } }
		const asked = fakeOverlay(() => Response.json(steak))
		expect(await submitName(`${ROOT}/`, [1, 2, 3])).toEqual(steak)
		expect(asked).toEqual([
			{ url: `${ROOT}/overlay/submit`, topics: 'tm_opns', body: [1, 2, 3] },
		])
	})

	test('a refusal throws', async () => {
		fakeOverlay(() =>
			Response.json({ status: 'error', message: 'rival' }, { status: 409 }),
		)
		await expect(submitName(ROOT, [1])).rejects.toThrow('rival')
	})
})

describe('submitNameAction', () => {
	const result = { txid: TXID, tx: [1, 2, 3] }

	test('taken: the admitted outputs and the steak', async () => {
		const steak = {
			tm_opns: { outputsToAdmit: [0], coinsToRetain: [], coinsRemoved: [0] },
		}
		const asked = fakeOverlay(() => Response.json(steak))
		expect(await submitNameAction(result, ROOT)).toEqual({
			...result,
			overlay: { admitted: [0], steak },
		})
		expect(asked).toHaveLength(1)
	})

	test('took nothing: it says the overlay does not hold the current state', async () => {
		const steak = {
			tm_opns: { outputsToAdmit: [], coinsToRetain: [], coinsRemoved: [] },
		}
		fakeOverlay(() => Response.json(steak))
		expect(await submitNameAction(result, ROOT)).toEqual({
			...result,
			overlay: {
				admitted: [],
				steak,
				note: "the overlay does not hold this name's current state",
			},
		})
	})

	test('nothing admitted but a coin removed (a burn): no note', async () => {
		const steak = {
			tm_opns: { outputsToAdmit: [], coinsToRetain: [], coinsRemoved: [0] },
		}
		fakeOverlay(() => Response.json(steak))
		expect((await submitNameAction(result, ROOT)).overlay).toEqual({
			admitted: [],
			steak,
		})
	})

	test('a host without tm_opns: it says so', async () => {
		fakeOverlay(() => Response.json({}))
		expect((await submitNameAction(result, ROOT)).overlay).toEqual({
			admitted: [],
			steak: {},
			note: 'this overlay does not host tm_opns',
		})
	})

	test('refused or unreachable: overlay.error, the txid and tx kept, no top-level error', async () => {
		fakeOverlay(() =>
			Response.json(
				{ status: 'error', message: 'missing source' },
				{ status: 422 },
			),
		)
		const refused = await submitNameAction(result, ROOT)
		expect(refused.error).toBeUndefined()
		expect(refused).toMatchObject(result)
		expect(refused.overlay?.admitted).toEqual([])
		expect(refused.overlay?.error).toContain('missing source')

		fakeOverlay(() => {
			throw new Error('connection refused')
		})
		expect(await submitNameAction(result, ROOT)).toEqual({
			...result,
			overlay: { admitted: [], error: 'connection refused' },
		})
	})

	test('an error, or no tx: answered as it is, nothing posted', async () => {
		const asked = fakeOverlay(() => Response.json({}))
		const failed = { txid: TXID, tx: [1], error: 'broadcast-failed' }
		expect(await submitNameAction(failed, ROOT)).toBe(failed)
		const bare = { txid: TXID }
		expect(await submitNameAction(bare, ROOT)).toBe(bare)
		expect(asked).toEqual([])
	})
})

describe('currentName', () => {
	/** A proven transaction with two 1-sat outputs. */
	function held(): Transaction {
		const parent = new Transaction()
		parent.addOutput({ lockingScript: new LockingScript([]), satoshis: 9 })
		parent.merklePath = new MerklePath(1, [
			[{ offset: 0, hash: parent.id('hex'), txid: true }],
		])
		const tx = new Transaction()
		tx.addInput({
			sourceTransaction: parent,
			sourceOutputIndex: 0,
			unlockingScript: new UnlockingScript([]),
		})
		for (let i = 0; i < 2; i++) {
			tx.addOutput({ lockingScript: new LockingScript([]), satoshis: 1 })
		}
		return tx
	}
	const tx = held()
	const now = `${tx.id('hex')}.1`
	const origin = `${'cd'.repeat(32)}.2`

	function client(known: boolean, status = 200) {
		return new NameOverlayClient(ROOT, {
			fetch: (async (url: RequestInfo | URL) => {
				if (String(url).includes('/opns/output/')) {
					return known
						? Response.json({ name: 'alice', origin }, { status })
						: Response.json({ message: 'no name' }, { status: 404 })
				}
				return Response.json({
					outputs: [{ beef: tx.toBEEF(), outputIndex: 1 }],
				})
			}) as typeof fetch,
		})
	}

	test('held: name, origin and BEEF, for either outpoint form', async () => {
		const answer = { name: 'alice', origin, beef: tx.toBEEF() }
		expect(await currentName(client(true), now)).toEqual(answer)
		expect(await currentName(client(true), now.replace('.', '_'))).toEqual(
			answer,
		)
	})

	test('no name there → null', async () => {
		expect(await currentName(client(false), now)).toBeNull()
	})

	test('an outpoint the name has left → null', async () => {
		expect(await currentName(client(true), `${tx.id('hex')}.0`)).toBeNull()
	})

	test('a failed read throws', async () => {
		await expect(currentName(client(true, 500), now)).rejects.toThrow()
	})
})
