/**
 * What a name command does with the transaction the SDK signed. The SDK's
 * name actions submit to no name overlay; with `--opns-overlay <root>` the
 * command submits the returned Atomic BEEF to `tm_opns` at
 * `<root>/overlay/submit` (BRC-22) itself.
 */

import { OverlayClient, parseHandle } from '@1sat/client'
import { type STEAK, Utils } from '@bsv/sdk'
import { parseToFlag } from '../beef.js'

export const OPNS_TOPIC = 'tm_opns'
export const NOT_SUBMITTED = 'not submitted to a name overlay'

export type NameSubmission =
	{ submitted: true; steak: STEAK } | { submitted: false; note: string }

/**
 * Submit a name action's `tx` to `tm_opns` at the instance `root`, or, with
 * no root, say it was not submitted.
 */
export async function submitToNameOverlay(
	tx: number[] | undefined,
	root: string | undefined,
): Promise<NameSubmission> {
	if (!root || !tx) return { submitted: false, note: NOT_SUBMITTED }
	const client = new OverlayClient(`${root.replace(/\/+$/, '')}/overlay`)
	const steak = await client.submitBrc22(tx, [OPNS_TOPIC])
	return { submitted: true, steak }
}

/**
 * `--to` of `opns send`: `self`, a BRC-169 handle (recognised with
 * `parseHandle`), else an identity key or an address (`parseToFlag`).
 */
export function parseOpnsDestination(to: string): {
	handle?: string
	counterparty?: string
	address?: string
} {
	const trimmed = to.trim()
	if (trimmed === 'self') return { counterparty: 'self' }
	try {
		parseHandle(trimmed)
		return { handle: trimmed }
	} catch {
		return parseToFlag(trimmed)
	}
}

/** The answer of a handle send or a re-delivery (`sendOpns`, `deliverOpns`). */
export interface HandleDeliveryResult {
	txid?: string
	tx?: number[]
	delivered?: 'envelope'
	error?: string
}

/**
 * What a handle send or re-delivery prints, and whether it failed. A failed
 * delivery of a built transfer keeps what delivers it again: the txid, the
 * Atomic BEEF (hex), and the command (the transfer is a `never` action: it
 * cannot be aborted, only delivered again).
 */
export function handleDeliveryReport(
	result: HandleDeliveryResult,
	json: boolean,
): { data: unknown; failed: boolean } {
	if (!result.error) {
		return {
			data: json ? result : { txid: result.txid, delivered: result.delivered },
			failed: false,
		}
	}
	if (!result.txid) {
		return { data: json ? result : { error: result.error }, failed: true }
	}
	const again = `1sat opns deliver --txid ${result.txid}`
	if (json) return { data: { ...result, again }, failed: true }
	return {
		data: {
			error: result.error,
			txid: result.txid,
			...(result.tx && { tx: Utils.toHex(result.tx) }),
			again,
		},
		failed: true,
	}
}
