/**
 * `--json` through the CLI's real entry, in its own process: stdout is the
 * JSON document and nothing else, logs are on stderr. HOME is a temporary
 * folder, the key is random and the network is stubbed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrivateKey } from '@bsv/sdk'

const home = mkdtempSync(join(tmpdir(), '1sat-json-stdout-'))
const cli = new URL('../src/cli.ts', import.meta.url).pathname
const preload = new URL('./fixtures/offline-noisy.ts', import.meta.url).pathname
const wif = PrivateKey.fromRandom().toWif()

beforeAll(() => {
	const dataDir = join(home, '.1sat', 'cli', 'data')
	mkdirSync(dataDir, { recursive: true })
	// A live monitor owner: the CLI starts no background run.
	writeFileSync(join(dataDir, 'monitor.pid'), `${process.pid}\n`)
})

afterAll(() => rmSync(home, { recursive: true, force: true }))

async function run(...args: string[]) {
	const child = Bun.spawn(
		[process.execPath, '--preload', preload, cli, ...args],
		{
			env: { ...process.env, HOME: home, PRIVATE_KEY_WIF: wif },
			cwd: home,
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: 'pipe',
		},
	)
	const [stdout, stderr] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	return { stdout, stderr }
}

const SWEEP = JSON.stringify({
	inputs: [
		{
			outpoint: `${'ab'.repeat(32)}.0`,
			satoshis: 1,
			lockingScript: `76a914${'00'.repeat(20)}88ac`,
		},
	],
	keys: [wif],
})

describe('--json prints only the JSON document on stdout', () => {
	test('a command whose action logs and fetches', async () => {
		const { stdout, stderr } = await run(
			'action',
			'sweepOrdinals',
			SWEEP,
			'--json',
		)
		expect(JSON.parse(stdout)).toHaveProperty('error')
		expect(stderr).toContain('[sweepOrdinals] Resolving metadata')
		expect(stderr).toContain('[noise] console.log')
		expect(stderr).toContain('[noise] console.info')
		expect(stderr).toContain('[noise] process.stdout')
	}, 30_000)

	for (const args of [
		['--version'],
		['help'],
		['wallet', 'help'],
		['config', 'show'],
		['action'],
		['permissions', 'list'],
		['wallet', 'balance'],
		['wallet', 'address'],
		['wallet', 'info'],
		['opns', 'lookup'],
	]) {
		test(args.join(' '), async () => {
			const { stdout } = await run(...args, '--json')
			expect(() => JSON.parse(stdout)).not.toThrow()
		}, 30_000)
	}
})

test('without --json logs stay on stdout', async () => {
	const { stdout } = await run('action', 'sweepOrdinals', SWEEP)
	expect(stdout).toContain('[sweepOrdinals] Resolving metadata')
}, 30_000)
