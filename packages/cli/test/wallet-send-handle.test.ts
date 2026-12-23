/**
 * `1sat wallet send --to` through the CLI's entry with the `sendBsv` action
 * mocked. HOME is a temporary folder and the key is random.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrivateKey } from '@bsv/sdk'

const home = mkdtempSync(join(tmpdir(), '1sat-send-handle-'))
const cli = new URL('../src/cli.ts', import.meta.url).pathname
const preload = new URL('./fixtures/mock-send-bsv.ts', import.meta.url).pathname
const key = PrivateKey.fromRandom()
const address = key.toAddress()
const txid = 'ab'.repeat(32)
const DELIVERED = { txid, tx: [1, 2, 3], delivered: 'envelope' }
const FAILED = {
	txid,
	tx: [1, 2, 3],
	error: 'delivery-failed: messagebox down',
}

beforeAll(() => {
	const dataDir = join(home, '.1sat', 'cli', 'data')
	mkdirSync(dataDir, { recursive: true })
	// A live monitor owner: the CLI starts no background run.
	writeFileSync(join(dataDir, 'monitor.pid'), `${process.pid}\n`)
})

afterAll(() => rmSync(home, { recursive: true, force: true }))

async function send(result: unknown, ...args: string[]) {
	const child = Bun.spawn(
		[
			process.execPath,
			'--preload',
			preload,
			cli,
			'wallet',
			'send',
			'--yes',
			...args,
		],
		{
			env: {
				...process.env,
				HOME: home,
				PRIVATE_KEY_WIF: key.toWif(),
				MOCK_SEND_RESULT: JSON.stringify(result),
				NO_COLOR: '1',
			},
			cwd: home,
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: 'pipe',
		},
	)
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	const sent = stderr.match(/^sendBsv (.*)$/m)?.[1]
	return { stdout, stderr, code, input: sent && JSON.parse(sent) }
}

describe('wallet send --to', () => {
	for (const handle of ['@bob@names.example', 'bob@names.example']) {
		test(`${handle} goes as a handle, with the memo`, async () => {
			const r = await send(
				DELIVERED,
				...['--to', handle, '--sats', '5', '--memo', 'lunch'],
			)
			expect(r.input).toEqual({
				requests: [{ handle, memo: 'lunch', satoshis: 5 }],
			})
			expect(r.stdout).toContain(`txid: ${txid}`)
			expect(r.stdout).toContain('delivered: envelope')
			expect(r.code).toBe(0)
		}, 30_000)
	}

	test('--json prints the whole result', async () => {
		const r = await send(
			DELIVERED,
			...['--to', '@bob@names.example', '--sats', '5', '--json'],
		)
		expect(JSON.parse(r.stdout)).toEqual(DELIVERED)
		expect(r.input).toEqual({
			requests: [{ handle: '@bob@names.example', satoshis: 5 }],
		})
	}, 30_000)

	test('a failed delivery keeps the txid and the transaction, and fails', async () => {
		const args = ['--to', '@bob@names.example', '--sats', '5']
		const plain = await send(FAILED, ...args)
		expect(plain.stderr).toContain(FAILED.error)
		expect(plain.stdout).toContain(`txid: ${txid}`)
		expect(plain.stdout).toContain('tx: 010203')
		expect(plain.code).toBe(1)
		const json = await send(FAILED, ...args, '--json')
		expect(JSON.parse(json.stdout)).toEqual(FAILED)
		expect(json.code).toBe(1)
	}, 30_000)

	test('an address goes as an address', async () => {
		const r = await send({ txid, tx: [1] }, '--to', address, '--sats', '5')
		expect(r.input).toEqual({ requests: [{ address, satoshis: 5 }] })
		expect(r.stdout.trim()).toBe(`txid: ${txid}`)
		expect(r.code).toBe(0)
	}, 30_000)

	test('neither a handle nor an address is refused', async () => {
		const bad = `${address.slice(0, -1)}${address.endsWith('1') ? '2' : '1'}`
		const r = await send({ txid }, '--to', bad, '--sats', '5')
		expect(r.stderr).toContain('--to is neither')
		expect(r.input).toBeUndefined()
		expect(r.code).toBe(1)
	}, 30_000)

	test('--memo without a handle is refused, not dropped', async () => {
		const r = await send(
			{ txid },
			...['--to', address, '--sats', '5', '--memo', 'lunch'],
		)
		expect(r.stderr).toContain('--memo')
		expect(r.input).toBeUndefined()
		expect(r.code).toBe(1)
	}, 30_000)
})
