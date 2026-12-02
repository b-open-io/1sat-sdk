import { AuthFetch, type WalletInterface } from '@bsv/sdk'

class PaymentRequired extends Error {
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
	let approved: false | number | true = false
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
		authorizePayment: (satoshis?: number) => {
			approved = satoshis ?? true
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

/** Keep request replay and payment decisions separate from wallet setup/output. */
export async function requestWithApproval(
	url: string,
	init: RequestInit & { method: string },
	options: { yes?: boolean; interactive: boolean },
	dependencies: {
		auth: Pick<AuthFetch, 'fetch'>
		plainFetch: typeof fetch
		confirmPayment: (message: string) => Promise<boolean>
		authorizePayment?: (satoshis?: number) => void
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

	const amount = res.headers.get('x-bsv-payment-satoshis-required')
	const value =
		amount !== null && /^\d{1,16}$/.test(amount) ? Number(amount) : Number.NaN
	const satoshis = Number.isSafeInteger(value) ? value : undefined
	const message =
		satoshis !== undefined
			? `Pay ${satoshis} sats for ${init.method} ${url}?`
			: `Server requires payment (402) for ${init.method} ${url}. Continue?`
	if (!options.yes) {
		if (!options.interactive) {
			return {
				error: 'approval_required',
				status: 402,
				ok: false,
				message:
					'Payment requires approval. Review the payment and rerun with --yes to authorize it, or run in an interactive terminal.',
				...(satoshis !== undefined ? { satoshis } : {}),
			}
		}
		if (!(await dependencies.confirmPayment(message))) {
			throw new Error('Payment cancelled.')
		}
	}
	dependencies.authorizePayment?.(satoshis)
	return send()
}
