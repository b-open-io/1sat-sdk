import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { PrivateKey } from '@bsv/sdk'
import { handleOpnsCommand } from '../src/commands/opns.js'

const OPTS = {
	json: false,
	quiet: false,
	yes: true,
	chain: 'main',
	help: false,
	version: false,
} as unknown as Parameters<typeof handleOpnsCommand>[1]

let exit: ReturnType<typeof spyOn>
let stderr: ReturnType<typeof spyOn>

beforeEach(() => {
	exit = spyOn(process, 'exit').mockImplementation((() => {
		throw new Error('exit')
	}) as never)
	stderr = spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
	exit.mockRestore()
	stderr.mockRestore()
})

/** Run `1sat opns <args>`, which must refuse; answers what it printed. */
async function refused(...args: string[]): Promise<string> {
	await expect(handleOpnsCommand(args, OPTS)).rejects.toThrow('exit')
	expect(exit).toHaveBeenCalledWith(1)
	return stderr.mock.calls.flat().join('\n')
}

describe('a name command without --opns-overlay is refused', () => {
	for (const args of [
		['register', '--id', 'x', '--domain', '1sat.name'],
		['deregister', '--id', 'x'],
		['cancel-listing', '--id', 'x'],
		['sell', '--id', 'x', '--price', '10'],
		['buy', '--outpoint', `${'ab'.repeat(32)}.0`],
		['send', '--id', 'x', '--to', 'bob@names.example'],
		['mine', '--name', 'sq'],
	]) {
		test(args[0], async () => {
			expect(await refused(...args)).toContain('Missing --opns-overlay')
		})
	}
})

describe('opns send --to takes a handle only', () => {
	const key = PrivateKey.fromRandom().toPublicKey()
	for (const [what, to] of [
		['an address', key.toAddress()],
		['an identity key', key.toString()],
		['self', 'self'],
	]) {
		test(`${what} is refused`, async () => {
			expect(
				await refused(
					'send',
					'--id',
					'x',
					'--to',
					to,
					'--opns-overlay',
					'https://opns.example',
				),
			).toContain('--to: ')
		})
	}
})

test('opns mine without --name is refused', async () => {
	expect(
		await refused('mine', '--opns-overlay', 'https://opns.example'),
	).toContain('Missing --name <name>')
})

describe('opns deliver without --to is refused', () => {
	for (const [what, args] of [
		['--txid', ['--txid', 'ab'.repeat(32)]],
		['--beef', ['--beef', '010203']],
	] as Array<[string, string[]]>) {
		test(what, async () => {
			expect(await refused('deliver', ...args)).toContain(
				'Missing --to <handle>',
			)
		})
	}
})
