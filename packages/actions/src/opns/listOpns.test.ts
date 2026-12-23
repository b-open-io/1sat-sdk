import { describe, expect, test } from 'bun:test'
import {
	Beef,
	type ListOutputsArgs,
	LockingScript,
	Transaction,
	type WalletInterface,
	type WalletOutput,
} from '@bsv/sdk'
import { createContext } from '../types.js'
import { listOpns } from './index.js'

function row(n: number, tags: string[], name?: string): WalletOutput {
	return {
		outpoint: `${n.toString(16).padStart(64, '0')}.0`,
		satoshis: 1,
		spendable: true,
		tags: ['opns', ...tags],
		...(name && { customInstructions: JSON.stringify({ name }) }),
	} as WalletOutput
}

/** A wallet holding `rows`: tags match exactly, listOutputs pages by `pageSize`. */
function contextOf(rows: WalletOutput[], pageSize = 1000) {
	const calls: ListOutputsArgs[] = []
	const wallet = {
		async listOutputs(args: ListOutputsArgs) {
			calls.push(args)
			const tags = args.tags ?? []
			const matches = rows.filter(
				(o) =>
					tags.length === 0 ||
					(args.tagQueryMode === 'all'
						? tags.every((t) => o.tags?.includes(t))
						: tags.some((t) => o.tags?.includes(t))),
			)
			const offset = args.offset ?? 0
			const page = matches.slice(
				offset,
				offset + Math.min(args.limit ?? 10, pageSize),
			)
			const beef = new Beef()
			for (const o of page) {
				const tx = new Transaction()
				tx.addOutput({ satoshis: 1, lockingScript: new LockingScript() })
				tx.lockTime = Number.parseInt(o.outpoint.slice(0, 64), 16)
				beef.mergeRawTx(tx.toBinary())
			}
			return {
				totalOutputs: matches.length,
				outputs: page.map((o) => ({
					...o,
					customInstructions: args.includeCustomInstructions
						? o.customInstructions
						: undefined,
					tags: args.includeTags ? o.tags : undefined,
				})),
				...(args.include === 'entire transactions' && {
					BEEF: beef.toBinary(),
				}),
			}
		},
	} as unknown as WalletInterface
	return { ctx: createContext(wallet), calls }
}

// alice was received (`name:` tag); bob was re-filed by a spend, which keeps
// the name in customInstructions only.
const ALICE = row(1, ['name:alice', 'id:a'], 'alice')
const BOB = row(2, ['id:b', 'opns:published'], 'bob')
const CAROL = row(3, ['id:c'], 'carol')
const ROWS = [ALICE, BOB, CAROL]

async function outpoints(
	input: Parameters<typeof listOpns.execute>[1],
	rows = ROWS,
	pageSize?: number,
) {
	const { ctx } = contextOf(rows, pageSize)
	return (await listOpns.execute(ctx, input)).outputs.map((o) => o.outpoint)
}

describe('listOpns names', () => {
	test('finds a name held in customInstructions only, and one in a tag', async () => {
		expect(await outpoints({ names: ['bob'] })).toEqual([BOB.outpoint])
		expect(await outpoints({ names: ['alice'] })).toEqual([ALICE.outpoint])
		expect(await outpoints({ names: ['dave'] })).toEqual([])
	})

	test('case and surrounding spaces do not matter', async () => {
		expect(await outpoints({ names: ['Alice', ' bob'] })).toEqual([
			ALICE.outpoint,
			BOB.outpoint,
		])
	})

	test('any: a name or a tag or an id; all: every one of them', async () => {
		expect(await outpoints({ names: ['bob'], ids: ['c'] })).toEqual([
			BOB.outpoint,
			CAROL.outpoint,
		])
		expect(
			await outpoints({
				names: ['bob'],
				tags: ['opns:published'],
				tagQueryMode: 'all',
			}),
		).toEqual([BOB.outpoint])
		expect(
			await outpoints({ names: ['bob'], ids: ['c'], tagQueryMode: 'all' }),
		).toEqual([])
	})

	test('reads every page; limit and offset count the matches', async () => {
		const { ctx } = contextOf(ROWS, 1)
		const names = ['bob', 'carol']
		const res = await listOpns.execute(ctx, { names, limit: 1, offset: 1 })
		expect(res.outputs.map((o) => o.outpoint)).toEqual([CAROL.outpoint])
		expect(res.totalOutputs).toBe(2)
	})

	test('the BEEF covers matches from every page', async () => {
		const { ctx } = contextOf(ROWS, 1)
		const res = await listOpns.execute(ctx, {
			names: ['alice', 'carol'],
			include: 'entire transactions',
		})
		expect(Beef.fromBinary(res.BEEF as number[]).txs).toHaveLength(2)
	})

	test('customInstructions and tags the caller declined are not returned', async () => {
		const { ctx } = contextOf(ROWS)
		const { outputs } = await listOpns.execute(ctx, {
			names: ['bob'],
			includeCustomInstructions: false,
			includeTags: false,
		})
		expect(outputs[0].customInstructions).toBeUndefined()
		expect(outputs[0].tags).toBeUndefined()
	})

	test('without names the wallet filters', async () => {
		const { ctx, calls } = contextOf(ROWS)
		await listOpns.execute(ctx, { ids: ['a'], limit: 5 })
		expect(calls).toHaveLength(1)
		expect(calls[0]).toMatchObject({ tags: ['id:a'], limit: 5, offset: 0 })
	})
})
