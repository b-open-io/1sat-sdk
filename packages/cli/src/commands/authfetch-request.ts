import { AuthFetch, Utils, type WalletInterface } from '@bsv/sdk'

/** Raw request bytes from `--body-hex`: an even count of hex digits, nothing else. */
export function bodyFromHex(hex: string): Uint8Array<ArrayBuffer> {
	if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex))
		throw new Error('--body-hex wants an even number of hex digits')
	return new Uint8Array(Utils.toArray(hex, 'hex'))
}

/** True when a response's Content-Type is text (`text/*`) or JSON (`application/json`, `*+json`). */
export function isTextContentType(contentType: string | null): boolean {
	const media = (contentType ?? '').split(';')[0].trim().toLowerCase()
	return (
		media.startsWith('text/') ||
		media === 'application/json' ||
		media.endsWith('+json')
	)
}

/**
 * A response body as the CLI prints it: text and JSON as text (JSON parsed when
 * it parses), any other non-empty body as hex.
 */
export async function readResponseBody(
	res: Response,
): Promise<{ text: string; parsed: unknown } | { bodyHex: string }> {
	const contentType = res.headers.get('content-type')
	const bytes = new Uint8Array(await res.arrayBuffer())
	if (bytes.length > 0 && !isTextContentType(contentType))
		return { bodyHex: Utils.toHex(Array.from(bytes)) }
	const text = new TextDecoder().decode(bytes)
	let parsed: unknown = text
	if ((contentType ?? '').includes('application/json') && text.length > 0) {
		try {
			parsed = JSON.parse(text)
		} catch {
			/* keep raw */
		}
	}
	return { text, parsed }
}

export class PaymentRequired extends Error {
	constructor(readonly satoshis: number) {
		super('Payment requires approval')
	}
}

/**
 * Enforce approval at the wallet boundary; SDK retry=0 does not disable payment.
 *
 * The SDK pays in two wallet calls: `createAction` with `noSend` prepares the
 * payment (a reservation it can still abort), then `createAction` with
 * `sendWith` broadcasts it. Preparation needs an approval for the quoted
 * amount and happens at most once per approval; only the transaction it
 * prepared may be sent, and only once.
 */
export function createApprovalAuth(wallet: WalletInterface) {
	let approved: false | number = false
	let prepared = false
	let preparedTxid: string | undefined
	let submitted = false
	let paidSendPermitted = false
	const prepare = async (
		target: WalletInterface,
		args: Parameters<WalletInterface['createAction']>,
	) => {
		const satoshis =
			args[0].outputs?.reduce((sum, output) => sum + output.satoshis, 0) ?? 0
		if (!Number.isSafeInteger(satoshis) || satoshis <= 0)
			throw new Error('Invalid HTTP payment amount')
		if (approved === false) throw new PaymentRequired(satoshis)
		if (typeof approved === 'number' && satoshis !== approved)
			throw new Error(
				'Payment amount changed; review the new quote before retrying',
			)
		if (args[0].options?.noSend !== true)
			throw new Error('HTTP payment must be prepared without broadcasting')
		if (prepared)
			throw new Error(
				'Payment already submitted; reconcile wallet activity before retrying',
			)
		prepared = true
		const result = await target.createAction(...args)
		preparedTxid = result.txid
		return result
	}
	const submit = async (
		target: WalletInterface,
		args: Parameters<WalletInterface['createAction']>,
	) => {
		const sendWith = args[0].options?.sendWith
		if (
			!preparedTxid ||
			sendWith?.length !== 1 ||
			sendWith[0] !== preparedTxid ||
			args[0].inputs?.length ||
			args[0].outputs?.length
		)
			throw new Error('Unexpected HTTP payment submission')
		if (submitted)
			throw new Error(
				'Payment already submitted; reconcile wallet activity before retrying',
			)
		submitted = true
		const result = await target.createAction(...args)
		// Arm the one paid send only for the acceptance the SDK itself requires
		// before it sends: this transaction, broadcast and unproven.
		const sent = result.sendWithResults
		paidSendPermitted =
			sent?.length === 1 &&
			sent[0].txid === preparedTxid &&
			sent[0].status === 'unproven'
		return result
	}
	const guarded = new Proxy(wallet, {
		get(target, property) {
			if (property === 'createAction')
				return (...args: Parameters<WalletInterface['createAction']>) =>
					args[0].options?.sendWith
						? submit(target, args)
						: prepare(target, args)
			if (property === 'signAction')
				return async () => {
					throw new Error('Unexpected HTTP payment signing request')
				}
			const value = Reflect.get(target, property, target)
			return typeof value === 'function' ? value.bind(target) : value
		},
	})
	/**
	 * The SDK carries the request's send budget into the paid send it makes
	 * (via `this.fetch`, tagged with `paymentContext`) after a 402: a mutation's
	 * spent budget of one, or a read's stale-session budget of three. The
	 * payment we just broadcast pays for exactly one send, so the paid send gets
	 * a budget of one whatever it carried. A stale-session retry of the paid
	 * send reuses the context and gets no budget.
	 */
	class ApprovalAuthFetch extends AuthFetch {
		override fetch(url: string, config?: Parameters<AuthFetch['fetch']>[1]) {
			if (!config?.paymentContext || !paidSendPermitted)
				return super.fetch(url, config)
			paidSendPermitted = false
			return super.fetch(url, { ...config, retryCounter: 1 })
		}
	}
	return {
		auth: new ApprovalAuthFetch(guarded),
		/** Approve exactly this many satoshis for the next payment. */
		authorizePayment: (satoshis: number) => {
			approved = satoshis
		},
	}
}

export interface PaymentApprovalRequired {
	error: 'approval_required'
	status: 402
	ok: false
	message: string
	satoshis?: number
}

/**
 * The amount a 402 asks for: a whole number of satoshis, 1 to 16 digits, a safe
 * integer above zero. Anything else (missing, "0", "-1", "1e3", "1.5", too
 * large) is no amount.
 */
export function readAmount(res: Response): number | undefined {
	const header = res.headers.get('x-bsv-payment-satoshis-required')
	if (header === null || !/^\d{1,16}$/.test(header)) return undefined
	const value = Number(header)
	return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** Keep request replay and payment decisions separate from wallet setup/output. */
export async function requestWithApproval(
	url: string,
	init: RequestInit &
		Pick<
			NonNullable<Parameters<AuthFetch['fetch']>[1]>,
			'headers' | 'signal'
		> & {
			method: string
		},
	options: { yes?: boolean; interactive: boolean },
	dependencies: {
		auth: Pick<AuthFetch, 'fetch'>
		plainFetch: typeof fetch
		confirmPayment: (message: string) => Promise<boolean>
		authorizePayment?: (satoshis: number) => void
	},
): Promise<Response | PaymentApprovalRequired> {
	const send = () => {
		const config = {
			...init,
			paymentRetryAttempts: 1,
			...(init.method === 'GET' || init.method === 'HEAD'
				? {}
				: { retryCounter: 1 }),
		}
		return dependencies.auth.fetch(url, config)
	}
	let res: Response
	try {
		res = await send()
	} catch (error) {
		if (error instanceof PaymentRequired) {
			res = new Response(null, {
				status: 402,
				headers: { 'x-bsv-payment-satoshis-required': String(error.satoshis) },
			})
		} else {
			// Match only the SDK's known unauthenticated-response error, not
			// transport, signature verification, or other authentication failures.
			const missingAuthentication =
				error instanceof Error &&
				/^Received HTTP \d{3}(?: [^\n]*)? from /.test(error.message) &&
				(error.message.includes(
					` from ${url} without valid BSV authentication (missing headers: `,
				) ||
					error.message.includes(
						` from ${url} without valid BSV authentication (response lacked required BSV auth headers)`,
					))
			if (!missingAuthentication) throw error
			if (init.method !== 'GET' && init.method !== 'HEAD') {
				throw new Error(
					'Authentication could not be verified. The request outcome may be unknown; verify activity before retrying.',
					{ cause: error },
				)
			}
			res = await dependencies.plainFetch(url, init)
		}
	}

	if (res.status !== 402) return res

	let satoshis = readAmount(res)
	if (satoshis === undefined) {
		// A 402 without a usable amount is never paid blind. Send once more
		// without approval: the wallet boundary reports the amount the SDK would
		// pay (PaymentRequired), or the server names it this time.
		try {
			const again = await send()
			if (again.status !== 402) return again
			satoshis = readAmount(again)
		} catch (error) {
			if (!(error instanceof PaymentRequired)) throw error
			satoshis = error.satoshis
		}
	}
	if (satoshis === undefined) {
		throw new Error(
			`Server requires payment (402) for ${init.method} ${url} but gave no amount. Nothing was paid.`,
		)
	}
	const message = `Pay ${satoshis} sats for ${init.method} ${url}?`
	if (!options.yes) {
		if (!options.interactive) {
			return {
				error: 'approval_required',
				status: 402,
				ok: false,
				message:
					'Payment requires approval. Review the payment and rerun with --yes to authorize it, or run in an interactive terminal.',
				satoshis,
			}
		}
		if (!(await dependencies.confirmPayment(message))) {
			throw new Error('Payment cancelled.')
		}
	}
	dependencies.authorizePayment?.(satoshis)
	return send()
}
