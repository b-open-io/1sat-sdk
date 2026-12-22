/** What the CLI prints for a handle send or a notice sent again. */

import type { NameOverlayAnswer } from '@1sat/actions'
import { Utils } from '@bsv/sdk'

/** The answer of a handle send or a notice sent again (`sendOpns`, `deliverOpns`). */
export interface HandleDeliveryResult {
	txid?: string
	tx?: number[]
	/** What the name overlay said (a send only) */
	overlay?: NameOverlayAnswer
	delivered?: 'envelope'
	error?: string
}

/**
 * What a handle send or a notice sent again prints, and whether it failed.
 * With a txid the transfer is on the chain, whatever failed: a failed notice
 * keeps the txid, the Atomic BEEF (hex), and the command that sends the
 * notice again. When the overlay took nothing or failed, the Atomic BEEF is
 * printed too: it can be submitted again.
 */
export function handleDeliveryReport(
	result: HandleDeliveryResult,
	json: boolean,
): { data: unknown; failed: boolean } {
	const { txid, tx, overlay, delivered, error } = result
	if (error && !txid) {
		return { data: json ? result : { error }, failed: true }
	}
	const again = `1sat opns deliver --txid ${txid} --to <handle>`
	if (json) {
		return error
			? { data: { ...result, again }, failed: true }
			: { data: result, failed: false }
	}
	const said = overlay?.note ?? overlay?.error
	return {
		data: {
			...(error && { error }),
			txid,
			...(overlay && { overlay: said ?? overlay.steak }),
			...((error || said) && tx && { tx: Utils.toHex(tx) }),
			...(error ? { again } : { delivered }),
		},
		failed: !!error,
	}
}
