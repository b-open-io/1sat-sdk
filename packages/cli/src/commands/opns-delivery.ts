/** What the CLI prints for a handle send or a re-delivery of a name. */

import { Utils } from '@bsv/sdk'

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
