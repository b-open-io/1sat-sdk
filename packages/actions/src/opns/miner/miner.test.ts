import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpNS } from '@1sat/templates'
import { Random, Transaction } from '@bsv/sdk'
import { createMiner } from './index.js'

/** The first mint on mainnet: the root mine's 's'. */
const MINT = '935e2a477bda8709874c548fda2d504d490891ccfa5f8443705a8b6a3f403fda'
const TESTDATA = join(import.meta.dir, '../../../../templates/src/opns/testdata')

const hasZig = spawnSync('mise', ['where', 'zig@0.16.0']).status === 0

test('solutions of random seeds pass OpNS.testSolution', async () => {
	const { work } = await createMiner()
	for (const char of [0x2d, 0x30, 0x61, 0x7a]) {
		const pow = Random(32)
		const { nonce, hash } = await work(pow, char)
		expect(nonce).toHaveLength(32)
		expect(OpNS.testSolution(pow, char, nonce)).toEqual(hash)
	}
}, 120_000)

test('the mine a mainnet mint made is solved, a new nonce each time', async () => {
	const mint = Transaction.fromHex(
		readFileSync(join(TESTDATA, `${MINT}.hex`), 'utf8').trim(),
	)
	const mine = OpNS.decode(mint.outputs[1].lockingScript)
	if (!mine) throw new Error('not a mine')
	const { work } = await createMiner()
	// Two jobs at once on one instance.
	const [a, b] = await Promise.all([
		work(mine.pow, 0x71),
		work(mine.pow, 0x71),
	])
	expect(OpNS.testSolution(mine.pow, 0x71, a.nonce)).toEqual(a.hash)
	expect(OpNS.testSolution(mine.pow, 0x71, b.nonce)).toEqual(b.hash)
	expect(a.nonce).not.toEqual(b.nonce)
}, 120_000)

test('an aborted signal ends the work', async () => {
	const { work } = await createMiner()
	await expect(
		work(Random(32), 0x61, AbortSignal.abort(new Error('stop'))),
	).rejects.toThrow('stop')
	const controller = new AbortController()
	// Many jobs, so that one is still at work when the signal comes.
	const jobs = Array.from({ length: 50 }, () =>
		work(Random(32), 0x61, controller.signal),
	)
	setTimeout(() => controller.abort(new Error('stop')), 0)
	const ended = await Promise.allSettled(jobs)
	expect(
		ended.some((r) => r.status === 'rejected' && r.reason.message === 'stop'),
	).toBe(true)
}, 120_000)

test.skipIf(!hasZig)(
	'the committed wasm.ts is what build.sh makes',
	() => {
		const dir = mkdtempSync(join(tmpdir(), 'opns-pow-'))
		try {
			const out = join(dir, 'wasm.ts')
			const run = spawnSync(join(import.meta.dir, 'build.sh'), [out])
			expect(run.stderr.toString()).toBe('')
			expect(run.status).toBe(0)
			expect(readFileSync(out, 'utf8')).toBe(
				readFileSync(join(import.meta.dir, 'wasm.ts'), 'utf8'),
			)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	},
	120_000,
)
