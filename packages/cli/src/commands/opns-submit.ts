/**
 * What a name command does with the transaction the SDK signed. The SDK's
 * name actions submit to no name overlay; with `--opns-overlay <root>` the
 * command submits the returned Atomic BEEF to `tm_opns` at
 * `<root>/overlay/submit` (BRC-22) itself.
 */

import { OverlayClient, parseHandle } from '@1sat/client'
import type { STEAK } from '@bsv/sdk'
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
