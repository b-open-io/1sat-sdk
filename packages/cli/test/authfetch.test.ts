import { describe, expect, mock, test } from 'bun:test'
import {
	Beef,
	type CreateActionArgs,
	LockingScript,
	Transaction,
	Utils,
	type WalletInterface,
} from '@bsv/sdk'
import {
	bodyFromHex,
	createApprovalAuth,
	isTextContentType,
	PaymentRequired,
	readResponseBody,
	requestWithApproval,
} from '../src/commands/authfetch-request.js'

const url = 'https://example.test/resource'
const missingAuth = () =>
	new Error(
		`Received HTTP 200 OK from ${url} without valid BSV authentication (missing headers: x-bsv-auth-signature)`,
	)

/** A wallet result for the SDK's noSend preparation: Atomic BEEF paying the request. */
function preparedPayment(args: CreateActionArgs) {
	const source = new Transaction()
	source.addOutput({
		satoshis: 1000,
		lockingScript: LockingScript.fromHex(args.outputs![0].lockingScript),
	})
	const tx = new Transaction()
	tx.addInput({
		sourceTransaction: source,
		sourceOutputIndex: 0,
		unlockingScript: new LockingScript([]),
	})
	tx.addOutput({
		satoshis: args.outputs![0].satoshis,
		lockingScript: LockingScript.fromHex(args.outputs![0].lockingScript),
	})
	const beef = new Beef()
	beef.mergeTransaction(source)
	beef.mergeTransaction(tx)
	return { txid: tx.id('hex'), tx: beef.toBinaryAtomic(tx.id('hex')) }
}

function setup(first: Response | Error) {
	const authenticated = mock(async () => {
		if (first instanceof Error) throw first
		return first
	})
	const plainFetch = mock(async () => new Response('public'))
	const confirmPayment = mock(async (_message: string) => true)
	const authorizePayment = mock((_satoshis: number) => {})
	return {
		authenticated,
		plainFetch,
		confirmPayment,
		authorizePayment,
		dependencies: {
			auth: { fetch: authenticated },
			plainFetch: plainFetch as unknown as typeof fetch,
			confirmPayment,
			authorizePayment,
		},
	}
}

describe('authenticated request replay and payment approval', () => {
	for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
		test(`${method} with missing authentication is never replayed`, async () => {
			const state = setup(missingAuth())
			await expect(
				requestWithApproval(
					url,
					{ method, body: '{"write":true}' },
					{ interactive: false },
					state.dependencies,
				),
			).rejects.toThrow(
				'outcome may be unknown; verify activity before retrying',
			)
			expect(state.authenticated).toHaveBeenCalledTimes(1)
			expect(state.plainFetch).not.toHaveBeenCalled()
		})
	}

	for (const method of ['GET', 'HEAD']) {
		test(`${method} permits the public read fallback`, async () => {
			const state = setup(missingAuth())
			const init = { method }
			const result = await requestWithApproval(
				url,
				init,
				{ interactive: false },
				state.dependencies,
			)
			expect(result).toBeInstanceOf(Response)
			expect(state.authenticated).toHaveBeenCalledTimes(1)
			expect(state.authenticated).toHaveBeenCalledWith(url, {
				...init,
				paymentRetryAttempts: 1,
			})
			expect(state.plainFetch).toHaveBeenCalledTimes(1)
			expect(state.plainFetch).toHaveBeenCalledWith(url, init)
		})
	}

	for (const message of [
		'Invalid authentication signature',
		'Network failed',
		'Unrelated error without valid BSV authentication',
	]) {
		test(`other errors do not fall back: ${message}`, async () => {
			const error = new Error(message)
			const state = setup(error)
			await expect(
				requestWithApproval(
					url,
					{ method: 'GET' },
					{ interactive: false },
					state.dependencies,
				),
			).rejects.toBe(error)
			expect(state.authenticated).toHaveBeenCalledTimes(1)
			expect(state.plainFetch).not.toHaveBeenCalled()
		})
	}

	for (const amount of ['25']) {
		test(`noninteractive 402 requires approval, amount ${amount}`, async () => {
			const state = setup(
				new Response(null, {
					status: 402,
					headers: { 'x-bsv-payment-satoshis-required': amount },
				}),
			)
			const result = await requestWithApproval(
				url,
				{ method: 'POST' },
				{ interactive: false },
				state.dependencies,
			)
			expect(result).toMatchObject({ error: 'approval_required', status: 402 })
			if ('error' in result) {
				expect(result.satoshis).toBe(25)
				expect(result.message).toContain('--yes')
			}
			expect(state.authenticated).toHaveBeenCalledTimes(1)
			expect(state.plainFetch).not.toHaveBeenCalled()
			expect(state.confirmPayment).not.toHaveBeenCalled()
		})
	}

	for (const yes of [true, false]) {
		test(`${yes ? '--yes' : 'interactive approval'} permits one payment retry`, async () => {
			const quote = () =>
				new Response(null, {
					status: 402,
					headers: { 'x-bsv-payment-satoshis-required': '25' },
				})
			const state = setup(quote())
			const paid = new Response('paid')
			state.authenticated.mockResolvedValueOnce(quote())
			state.authenticated.mockResolvedValueOnce(paid)
			const init = { method: 'POST', body: '{"write":true}' }
			expect(
				await requestWithApproval(
					url,
					init,
					{ yes, interactive: !yes },
					state.dependencies,
				),
			).toBe(paid)
			expect(state.authenticated).toHaveBeenCalledTimes(2)
			expect(state.authenticated).toHaveBeenNthCalledWith(1, url, {
				...init,
				paymentRetryAttempts: 1,
				retryCounter: 1,
			})
			expect(state.authenticated).toHaveBeenNthCalledWith(2, url, {
				...init,
				paymentRetryAttempts: 1,
				retryCounter: 1,
			})
			expect(state.plainFetch).not.toHaveBeenCalled()
			expect(state.confirmPayment).toHaveBeenCalledTimes(yes ? 0 : 1)
			expect(state.authorizePayment).toHaveBeenCalledTimes(1)
			expect(state.authorizePayment).toHaveBeenCalledWith(25)
		})
	}

	test('interactive cancellation makes no payment retry', async () => {
		const state = setup(
			new Response(null, {
				status: 402,
				headers: { 'x-bsv-payment-satoshis-required': '25' },
			}),
		)
		state.confirmPayment.mockResolvedValue(false)
		await expect(
			requestWithApproval(
				url,
				{ method: 'POST' },
				{ interactive: true },
				state.dependencies,
			),
		).rejects.toThrow('Payment cancelled.')
		expect(state.authenticated).toHaveBeenCalledTimes(1)
		expect(state.plainFetch).not.toHaveBeenCalled()
		expect(state.confirmPayment).toHaveBeenCalledWith(
			`Pay 25 sats for POST ${url}?`,
		)
		expect(state.authorizePayment).not.toHaveBeenCalled()
	})

	for (const amount of [
		undefined,
		'0',
		'-1',
		'NaN',
		'1e3',
		'1.5',
		'9007199254740992',
	]) {
		for (const mode of ['--yes', 'interactive', 'noninteractive'] as const) {
			test(`402 with no usable amount (${amount ?? 'none'}, ${mode}) pays nothing`, async () => {
				const state = setup(
					new Response(null, {
						status: 402,
						headers:
							amount === undefined
								? {}
								: { 'x-bsv-payment-satoshis-required': amount },
					}),
				)
				await expect(
					requestWithApproval(
						url,
						{ method: 'POST' },
						{ yes: mode === '--yes', interactive: mode === 'interactive' },
						state.dependencies,
					),
				).rejects.toThrow(
					`Server requires payment (402) for POST ${url} but gave no amount. Nothing was paid.`,
				)
				expect(state.authenticated).toHaveBeenCalledTimes(2)
				expect(state.confirmPayment).not.toHaveBeenCalled()
				expect(state.authorizePayment).not.toHaveBeenCalled()
				expect(state.plainFetch).not.toHaveBeenCalled()
			})
		}
	}

	for (const yes of [true, false]) {
		test(`a bare 402 asks the wallet boundary for the amount, then pays exactly it (${yes ? '--yes' : 'interactive'})`, async () => {
			const state = setup(new Response(null, { status: 402 }))
			const paid = new Response('paid')
			state.authenticated.mockResolvedValueOnce(
				new Response(null, { status: 402 }),
			)
			state.authenticated.mockRejectedValueOnce(new PaymentRequired(40))
			state.authenticated.mockResolvedValueOnce(paid)
			expect(
				await requestWithApproval(
					url,
					{ method: 'POST' },
					{ yes, interactive: !yes },
					state.dependencies,
				),
			).toBe(paid)
			expect(state.authenticated).toHaveBeenCalledTimes(3)
			expect(state.authorizePayment).toHaveBeenCalledTimes(1)
			expect(state.authorizePayment).toHaveBeenCalledWith(40)
			if (yes) expect(state.confirmPayment).not.toHaveBeenCalled()
			else
				expect(state.confirmPayment).toHaveBeenCalledWith(
					`Pay 40 sats for POST ${url}?`,
				)
		})
	}
})

describe('installed SDK payment enforcement', () => {
	function fixture() {
		const key =
			'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
		const createAction = mock(async () => {
			throw new Error('simulated ambiguous submission')
		})
		const wallet = {
			getPublicKey: mock(async () => ({ publicKey: key })),
			createHmac: mock(async () => ({ hmac: Array(32).fill(7) })),
			createAction,
			abortAction: mock(async () => ({ aborted: true })),
		} as unknown as WalletInterface
		const guard = createApprovalAuth(wallet)
		const processor = Reflect.get(guard.auth, 'handlePaymentAndRetry') as (
			url: string,
			init: object,
			response: Response,
		) => Promise<Response>
		const processPayment = (amount: number) =>
			processor.call(
				guard.auth,
				url,
				{ method: 'POST', paymentRetryAttempts: 1 },
				new Response(null, {
					status: 402,
					headers: {
						'x-bsv-payment-version': '1.0',
						'x-bsv-payment-satoshis-required': String(amount),
						'x-bsv-auth-identity-key': key,
						'x-bsv-payment-derivation-prefix': 'test-prefix',
					},
				}),
			)
		return { ...guard, createAction, processPayment }
	}
	test('real SDK cannot create a payment without approval', async () => {
		const f = fixture()
		const result = await requestWithApproval(
			url,
			{ method: 'POST' },
			{ interactive: false },
			{
				auth: { fetch: () => f.processPayment(25) },
				plainFetch: fetch,
				confirmPayment: async () => false,
				authorizePayment: f.authorizePayment,
			},
		)
		expect(result).toMatchObject({
			error: 'approval_required',
			satoshis: 25,
			status: 402,
		})
		expect(f.createAction).not.toHaveBeenCalled()
	})
	test('changed quote cannot spend the previously approved amount', async () => {
		const f = fixture()
		f.authorizePayment(25)
		await expect(f.processPayment(26)).rejects.toThrow('Payment amount changed')
		expect(f.createAction).not.toHaveBeenCalled()
	})
	test('ambiguous payment creation is never attempted twice', async () => {
		const f = fixture()
		f.authorizePayment(25)
		await expect(f.processPayment(25)).rejects.toThrow(
			'simulated ambiguous submission',
		)
		await expect(f.processPayment(25)).rejects.toThrow(
			'Payment already submitted',
		)
		expect(f.createAction).toHaveBeenCalledTimes(1)
	})
})

describe('installed SDK stale-session mutation recovery', () => {
	for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
		test(`${method} cannot replay inside the real SDK`, async () => {
			const guard = createApprovalAuth({} as WalletInterface)
			const send = mock(async () => {
				throw new Error('Session not found for nonce: stale')
			})
			const peer = {
				pendingCertificateRequests: [],
				identityKey: 'cached-identity',
				peer: {
					listenForGeneralMessages: () => 1,
					stopListeningForGeneralMessages: () => {},
					toPeer: send,
				},
			}
			// Retain the simulated server across SDK session-cache deletion, so
			// a recursive retry would perform and count another actual SDK send.
			guard.auth.peers = new Proxy(
				{},
				{
					get: () => peer,
					deleteProperty: () => true,
				},
			) as typeof guard.auth.peers
			await expect(
				requestWithApproval(
					url,
					{ method, body: 'mutation' },
					{ interactive: false },
					{
						...guard,
						plainFetch: fetch,
						confirmPayment: async () => false,
					},
				),
			).rejects.toThrow('maximum number of retries')
			expect(send).toHaveBeenCalledTimes(1)
		})
	}

	test('only a successful approved payment restores one exhausted send', async () => {
		let preparedTxid = ''
		const createAction = mock(async (args: CreateActionArgs) => {
			if (args.options?.sendWith)
				return {
					sendWithResults: [{ txid: preparedTxid, status: 'unproven' }],
				}
			const prepared = preparedPayment(args)
			preparedTxid = prepared.txid
			return prepared
		})
		const key =
			'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
		const guard = createApprovalAuth({
			getPublicKey: async () => ({ publicKey: key }),
			createHmac: async () => ({ hmac: Array(32).fill(7) }),
			createAction,
			abortAction: async () => ({ aborted: true }),
		} as unknown as WalletInterface)
		const config = { method: 'POST', paymentRetryAttempts: 1, retryCounter: 0 }
		const processor = Reflect.get(guard.auth, 'handlePaymentAndRetry') as (
			url: string,
			config: object,
			response: Response,
		) => Promise<Response>
		const response = new Response(null, {
			status: 402,
			headers: {
				'x-bsv-payment-version': '1.0',
				'x-bsv-payment-satoshis-required': '25',
				'x-bsv-auth-identity-key': key,
				'x-bsv-payment-derivation-prefix': 'test-prefix',
			},
		})
		await expect(
			processor.call(guard.auth, url, config, response),
		).rejects.toThrow('approval')
		expect(config.retryCounter).toBe(0)
		expect(createAction).not.toHaveBeenCalled()
		guard.authorizePayment(25)
		// The paid request takes the SDK's real fetch path; it fails at a stale
		// session once, and must not silently send that paid mutation twice.
		const send = mock(async () => {
			throw new Error('Session not found for nonce: stale')
		})
		guard.auth.peers = new Proxy(
			{},
			{
				get: () => ({
					pendingCertificateRequests: [],
					peer: {
						listenForGeneralMessages: () => 1,
						stopListeningForGeneralMessages: () => {},
						toPeer: send,
					},
				}),
				deleteProperty: () => true,
			},
		) as typeof guard.auth.peers
		await expect(
			processor.call(guard.auth, url, config, response),
		).rejects.toThrow()
		// Prepared once, sent once: no second payment and no second send.
		expect(createAction).toHaveBeenCalledTimes(2)
		expect(createAction.mock.calls[1][0].options?.sendWith).toEqual([
			preparedTxid,
		])
		expect(send).toHaveBeenCalledTimes(1)
	})

	test('a paid read is sent once, whatever retry budget the SDK gave it', async () => {
		let preparedTxid = ''
		const createAction = mock(async (args: CreateActionArgs) => {
			if (args.options?.sendWith)
				return {
					sendWithResults: [{ txid: preparedTxid, status: 'unproven' }],
				}
			const prepared = preparedPayment(args)
			preparedTxid = prepared.txid
			return prepared
		})
		const key =
			'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
		const guard = createApprovalAuth({
			getPublicKey: async () => ({ publicKey: key }),
			createHmac: async () => ({ hmac: Array(32).fill(7) }),
			createAction,
			abortAction: async () => ({ aborted: true }),
		} as unknown as WalletInterface)
		// A GET carries the SDK's own stale-session budget of 3, not 0.
		const config = { method: 'GET', paymentRetryAttempts: 1, retryCounter: 3 }
		const processor = Reflect.get(guard.auth, 'handlePaymentAndRetry') as (
			url: string,
			config: object,
			response: Response,
		) => Promise<Response>
		const response = new Response(null, {
			status: 402,
			headers: {
				'x-bsv-payment-version': '1.0',
				'x-bsv-payment-satoshis-required': '25',
				'x-bsv-auth-identity-key': key,
				'x-bsv-payment-derivation-prefix': 'test-prefix',
			},
		})
		guard.authorizePayment(25)
		const send = mock(async () => {
			throw new Error('Session not found for nonce: stale')
		})
		guard.auth.peers = new Proxy(
			{},
			{
				get: () => ({
					pendingCertificateRequests: [],
					peer: {
						listenForGeneralMessages: () => 1,
						stopListeningForGeneralMessages: () => {},
						toPeer: send,
					},
				}),
				deleteProperty: () => true,
			},
		) as typeof guard.auth.peers
		await expect(
			processor.call(guard.auth, url, config, response),
		).rejects.toThrow()
		// One payment, and the request that carries it goes out once.
		expect(createAction).toHaveBeenCalledTimes(2)
		expect(send).toHaveBeenCalledTimes(1)
	})

	test('a broadcast that is not accepted leaves no paid send to use', async () => {
		let preparedTxid = ''
		const createAction = mock(async (args: CreateActionArgs) => {
			if (args.options?.sendWith)
				return { sendWithResults: [{ txid: preparedTxid, status: 'failed' }] }
			const prepared = preparedPayment(args)
			preparedTxid = prepared.txid
			return prepared
		})
		const key =
			'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
		const guard = createApprovalAuth({
			getPublicKey: async () => ({ publicKey: key }),
			createHmac: async () => ({ hmac: Array(32).fill(7) }),
			createAction,
			abortAction: async () => ({ aborted: true }),
		} as unknown as WalletInterface)
		const processor = Reflect.get(guard.auth, 'handlePaymentAndRetry') as (
			url: string,
			config: object,
			response: Response,
		) => Promise<Response>
		const response = new Response(null, {
			status: 402,
			headers: {
				'x-bsv-payment-version': '1.0',
				'x-bsv-payment-satoshis-required': '25',
				'x-bsv-auth-identity-key': key,
				'x-bsv-payment-derivation-prefix': 'test-prefix',
			},
		})
		guard.authorizePayment(25)
		const send = mock(async () => {
			throw new Error('Session not found for nonce: stale')
		})
		guard.auth.peers = new Proxy(
			{},
			{
				get: () => ({
					pendingCertificateRequests: [],
					peer: {
						listenForGeneralMessages: () => 1,
						stopListeningForGeneralMessages: () => {},
						toPeer: send,
					},
				}),
				deleteProperty: () => true,
			},
		) as typeof guard.auth.peers
		await expect(
			processor.call(
				guard.auth,
				url,
				{ method: 'POST', paymentRetryAttempts: 1, retryCounter: 0 },
				response,
			),
		).rejects.toThrow()
		expect(createAction).toHaveBeenCalledTimes(2)
		expect(send).not.toHaveBeenCalled()
		// A later request carrying a payment context gets no send budget back.
		await expect(
			guard.auth.fetch(url, {
				method: 'POST',
				retryCounter: 0,
				paymentContext: { txid: preparedTxid },
			} as Parameters<typeof guard.auth.fetch>[1]),
		).rejects.toThrow()
		expect(send).not.toHaveBeenCalled()
	})
})

test('real SDK sends approved payment after the challenge, preserving the config budget', async () => {
	const key =
		'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
	let preparedTxid = ''
	const createAction = mock(async (args: CreateActionArgs) => {
		if (args.options?.sendWith)
			return { sendWithResults: [{ txid: preparedTxid, status: 'unproven' }] }
		const prepared = preparedPayment(args)
		preparedTxid = prepared.txid
		return prepared
	})
	const guard = createApprovalAuth({
		getPublicKey: async () => ({ publicKey: key }),
		createHmac: async () => ({ hmac: Array(32).fill(7) }),
		createAction,
		abortAction: async () => ({ aborted: true }),
	} as unknown as WalletInterface)
	let listener: (key: string, payload: number[]) => void = () => {}
	let sends = 0
	const toPeer = mock(async (payload: number[]) => {
		sends++
		const paid = sends === 3
		const writer = new Utils.Writer().write(payload.slice(0, 32))
		writer.writeVarIntNum(paid ? 200 : 402)
		const headers = paid
			? {}
			: {
					'x-bsv-payment-version': '1.0',
					'x-bsv-payment-satoshis-required': '25',
					'x-bsv-payment-derivation-prefix': 'test-prefix',
				}
		writer.writeVarIntNum(Object.keys(headers).length)
		for (const [name, value] of Object.entries(headers)) {
			writer.writeVarIntNum(name.length).write(Utils.toArray(name))
			writer.writeVarIntNum(value.length).write(Utils.toArray(value))
		}
		writer.writeVarIntNum(0)
		listener(key, writer.toArray())
	})
	guard.auth.peers[new URL(url).origin] = {
		pendingCertificateRequests: [],
		identityKey: key,
		peer: {
			listenForGeneralMessages: (callback: typeof listener) => {
				listener = callback
				return 1
			},
			stopListeningForGeneralMessages: () => {},
			toPeer,
		} as never,
	}
	const result = await requestWithApproval(
		url,
		{ method: 'POST', body: 'mutation' },
		{ yes: true, interactive: false },
		{ ...guard, plainFetch: fetch, confirmPayment: async () => false },
	)
	expect(result.status).toBe(200)
	// One preparation and one broadcast of that same payment.
	expect(createAction).toHaveBeenCalledTimes(2)
	expect(createAction.mock.calls[1][0].options?.sendWith).toEqual([
		preparedTxid,
	])
	expect(toPeer).toHaveBeenCalledTimes(3)
})

for (const method of ['GET', 'HEAD']) {
	test(`${method} retains SDK stale-session recovery`, async () => {
		const guard = createApprovalAuth({} as WalletInterface)
		const send = mock(async () => {
			throw new Error('Session not found for nonce: stale')
		})
		guard.auth.peers = new Proxy(
			{},
			{
				get: () => ({
					pendingCertificateRequests: [],
					peer: {
						listenForGeneralMessages: () => 1,
						stopListeningForGeneralMessages: () => {},
						toPeer: send,
					},
				}),
				deleteProperty: () => true,
			},
		) as typeof guard.auth.peers
		await expect(
			requestWithApproval(
				url,
				{ method },
				{ interactive: false },
				{
					...guard,
					plainFetch: fetch,
					confirmPayment: async () => false,
				},
			),
		).rejects.toThrow('maximum number of retries')
		expect(send).toHaveBeenCalledTimes(4)
	})
}

describe('raw-bytes bodies', () => {
	test('--body-hex takes an even count of hex digits', () => {
		expect(Array.from(bodyFromHex('a0'))).toEqual([0xa0])
		expect(Array.from(bodyFromHex('00FFa1'))).toEqual([0, 255, 0xa1])
		expect(bodyFromHex('')).toHaveLength(0)
		for (const bad of ['a', 'zz', '0xa0', 'a0 ', 'a0b']) {
			expect(() => bodyFromHex(bad)).toThrow('even number of hex digits')
		}
	})

	test('text and JSON content types are text; others are not', () => {
		for (const ct of [
			'text/plain',
			'text/html; charset=utf-8',
			'application/json',
			'Application/JSON; charset=utf-8',
			'application/problem+json',
		]) {
			expect(isTextContentType(ct)).toBe(true)
		}
		for (const ct of [
			'application/octet-stream',
			'application/cbor',
			'image/png',
			'',
			null,
		]) {
			expect(isTextContentType(ct)).toBe(false)
		}
	})

	test('a binary response reads as hex', async () => {
		const res = new Response(new Uint8Array([0xa1, 0x61, 0x61, 0x01]), {
			headers: { 'content-type': 'application/octet-stream' },
		})
		expect(await readResponseBody(res)).toEqual({ bodyHex: 'a1616101' })
	})

	test('a response without a content type reads as hex', async () => {
		const res = new Response(new Uint8Array([0xff, 0x00]))
		res.headers.delete('content-type')
		expect(await readResponseBody(res)).toEqual({ bodyHex: 'ff00' })
	})

	test('text and JSON responses read as today', async () => {
		expect(
			await readResponseBody(
				new Response('{"a":1}', {
					headers: { 'content-type': 'application/json' },
				}),
			),
		).toEqual({ text: '{"a":1}', parsed: { a: 1 } })
		expect(
			await readResponseBody(
				new Response('hello', { headers: { 'content-type': 'text/plain' } }),
			),
		).toEqual({ text: 'hello', parsed: 'hello' })
		expect(await readResponseBody(new Response(null))).toEqual({
			text: '',
			parsed: '',
		})
	})

	test('real SDK signs and sends Uint8Array bodies byte for byte', async () => {
		const key =
			'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
		const guard = createApprovalAuth({
			getPublicKey: async () => ({ publicKey: key }),
		} as unknown as WalletInterface)
		let listener: (key: string, payload: number[]) => void = () => {}
		const sent: number[][] = []
		const answer = [0xa1, 0x62, 0x6f, 0x6b, 0xf5]
		const toPeer = mock(async (payload: number[]) => {
			sent.push(payload)
			const writer = new Utils.Writer().write(payload.slice(0, 32))
			writer.writeVarIntNum(200)
			const name = 'content-type'
			const value = 'application/octet-stream'
			writer.writeVarIntNum(1)
			writer.writeVarIntNum(name.length).write(Utils.toArray(name))
			writer.writeVarIntNum(value.length).write(Utils.toArray(value))
			writer.writeVarIntNum(answer.length).write(answer)
			listener(key, writer.toArray())
		})
		guard.auth.peers[new URL(url).origin] = {
			pendingCertificateRequests: [],
			identityKey: key,
			peer: {
				listenForGeneralMessages: (callback: typeof listener) => {
					listener = callback
					return 1
				},
				stopListeningForGeneralMessages: () => {},
				toPeer,
			} as never,
		}
		// dag-cbor {"topic": "t"}: bytes that are not UTF-8 text.
		const body = bodyFromHex('a165746f7069636174')
		const result = await requestWithApproval(
			url,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/octet-stream' },
				body,
			},
			{ interactive: false },
			{ ...guard, plainFetch: fetch, confirmPayment: async () => false },
		)
		expect(toPeer).toHaveBeenCalledTimes(1)
		const tail = new Utils.Writer()
			.writeVarIntNum(body.length)
			.write(Array.from(body))
			.toArray()
		expect(sent[0].slice(-tail.length)).toEqual(tail)
		const contentType = Utils.toArray('application/octet-stream', 'utf8')
		expect(Utils.toHex(sent[0]).includes(Utils.toHex(contentType))).toBeTrue()
		if (!(result instanceof Response)) throw new Error('no response')
		expect(await readResponseBody(result)).toEqual({
			bodyHex: Utils.toHex(answer),
		})
	})
})
