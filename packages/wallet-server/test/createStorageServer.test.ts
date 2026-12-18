import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { AuthFetch, PrivateKey, ProtoWallet } from '@bsv/sdk'
import type { StorageProvider, Wallet } from '@bsv/wallet-toolbox'
import {
	STORAGE_MAX_RESPONSE_BYTES,
	createStorageServer,
} from '../src/createStorageServer'

describe('createStorageServer', () => {
	test('raises the reply limit to 15 MiB, under what clients accept', () => {
		const server = createStorageServer({
			storage: {} as unknown as StorageProvider,
			wallet: { chain: 'test' } as unknown as Wallet,
			listen: { port: 0 },
		})
		const limits = server as unknown as { maxRpcResponseBytes: number }
		expect(STORAGE_MAX_RESPONSE_BYTES).toBe(15 * 1024 * 1024)
		expect(limits.maxRpcResponseBytes).toBe(STORAGE_MAX_RESPONSE_BYTES)
		// @bsv/sdk SimplifiedFetchTransport's default response cap.
		expect(STORAGE_MAX_RESPONSE_BYTES).toBeLessThan(16 * 1024 * 1024)
	})

	test("an operator's environment setting still wins", () => {
		const before = process.env.WALLET_STORAGE_RPC_MAX_RESPONSE_BYTES
		process.env.WALLET_STORAGE_RPC_MAX_RESPONSE_BYTES = '1048576'
		try {
			const server = createStorageServer({
				storage: {} as unknown as StorageProvider,
				wallet: { chain: 'test' } as unknown as Wallet,
				listen: { port: 0 },
			})
			const limits = server as unknown as { maxRpcResponseBytes: number }
			expect(limits.maxRpcResponseBytes).toBe(1_048_576)
		} finally {
			if (before === undefined)
				Reflect.deleteProperty(
					process.env,
					'WALLET_STORAGE_RPC_MAX_RESPONSE_BYTES',
				)
			else process.env.WALLET_STORAGE_RPC_MAX_RESPONSE_BYTES = before
		}
	})
})

describe('createStorageServer error log', () => {
	let server: ReturnType<typeof createStorageServer> | undefined

	afterEach(async () => {
		await server?.close()
		server = undefined
	})

	async function freePort(): Promise<number> {
		const probe = Bun.serve({ port: 0, fetch: () => new Response() })
		const { port } = probe
		probe.stop(true)
		return port as number
	}

	/** A storage server whose getSettings fails with a plain Error until told not to. */
	async function start(logErrors?: boolean) {
		const state = { fail: true }
		const storage = {
			async getSettings() {
				if (state.fail) throw new Error('boom detail')
				return { chain: 'test' }
			},
		}
		const port = await freePort()
		server = createStorageServer({
			storage: storage as unknown as StorageProvider,
			wallet: new ProtoWallet(PrivateKey.fromRandom()) as unknown as Wallet,
			listen: { port, host: '127.0.0.1' },
			logErrors,
		})
		server.start()
		const url = `http://127.0.0.1:${port}`
		for (let i = 0; i < 50; i++) {
			try {
				await fetch(`${url}/healthz`)
				break
			} catch {
				await Bun.sleep(20)
			}
		}
		const client = new AuthFetch(new ProtoWallet(PrivateKey.fromRandom()))
		const getSettings = async () => {
			const res = await client.fetch(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					jsonrpc: '2.0',
					method: 'getSettings',
					params: [],
					id: 1,
				}),
			})
			return (await res.json()) as Record<string, unknown>
		}
		return { state, getSettings }
	}

	/** JSON lines the sink wrote to stderr while `run` ran. */
	async function errorLines(run: () => Promise<void>) {
		const spy = spyOn(console, 'error').mockImplementation(() => {})
		try {
			await run()
			return spy.mock.calls.map(([line]) => JSON.parse(String(line)))
		} finally {
			spy.mockRestore()
		}
	}

	test('logs the original error once; the client still gets a bare WERR_INTERNAL', async () => {
		const { getSettings } = await start()
		let reply: Record<string, unknown> = {}
		const lines = await errorLines(async () => {
			reply = await getSettings()
		})

		expect(reply).toEqual({
			jsonrpc: '2.0',
			error: {
				isError: true,
				name: 'WERR_INTERNAL',
				message: 'An internal error has occurred.',
			},
			id: 1,
		})

		// One line: the rpc and http spans around the handler end without error
		// (the failure is answered as a JSON-RPC error with HTTP 200).
		expect(lines).toHaveLength(1)
		const [line] = lines
		expect(line.event).toBe('wallet.storage.handler')
		expect(line.component).toBe('wallet-storage-server')
		expect(line.rpcMethod).toBe('getSettings')
		expect(line.traceId).toMatch(/^[0-9a-f]{32}$/)
		expect(line.spanId).toMatch(/^[0-9a-f]{16}$/)
		expect(typeof line.durationMs).toBe('number')
		expect(line.error.name).toBe('Error')
		expect(line.error.message).toBe('boom detail')
		expect(line.error.stack).toContain('Error: boom detail')
		expect(line.error.stack).toContain('createStorageServer.test.ts')
	})

	test('a successful request writes nothing', async () => {
		const { state, getSettings } = await start()
		state.fail = false
		let reply: Record<string, unknown> = {}
		const lines = await errorLines(async () => {
			reply = await getSettings()
		})
		expect(reply.result).toEqual({ chain: 'test' })
		expect(lines).toHaveLength(0)
	})

	test('logErrors: false writes nothing', async () => {
		const { getSettings } = await start(false)
		let reply: Record<string, unknown> = {}
		const lines = await errorLines(async () => {
			reply = await getSettings()
		})
		expect((reply.error as { name: string }).name).toBe('WERR_INTERNAL')
		expect(lines).toHaveLength(0)
	})
})
