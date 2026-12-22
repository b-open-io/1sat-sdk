/**
 * What the name actions and the inbox share about the name overlay: the
 * BRC-22 submit to `tm_opns`, the answer an action adds after the wallet's
 * send, and the read of a name's current output.
 */

import { type NameOverlayClient, OverlayClient } from '@1sat/client'
import { normalizeOutpoint } from '@1sat/types'
import type { STEAK } from '@bsv/sdk'
import type { OpnsOperationResponse } from './index.js'

/** The BRC-22 topic of OpNS names. */
export const OPNS_TOPIC = 'tm_opns'

/** The overlay does not hold the state a name transaction spends. */
export const NAME_NOT_HELD =
	"the overlay does not hold this name's current state"

/**
 * What the name overlay said to a transaction the wallet has already
 * broadcast. A `note` or an `error` here never means the transaction was not
 * sent: the same `tx` can be submitted again.
 */
export interface NameOverlayAnswer {
	/** Outputs `tm_opns` admitted */
	admitted: number[]
	/** The overlay's answer as it gave it */
	steak?: STEAK
	/** The overlay answered, and took nothing */
	note?: string
	/** The overlay could not be reached, or refused */
	error?: string
}

/** One BRC-22 submit to `tm_opns` at `<root>/overlay/submit`. Throws on failure. */
export async function submitName(root: string, beef: number[]): Promise<STEAK> {
	return new OverlayClient(`${root.replace(/\/+$/, '')}/overlay`).submitBrc22(
		beef,
		[OPNS_TOPIC],
	)
}

/**
 * After the wallet's send: submit `result.tx` to the name overlay and add its
 * answer as `overlay`. Never throws. A result with an `error` or without a
 * `tx` is answered as it is.
 */
export async function submitNameAction(
	result: OpnsOperationResponse,
	opnsOverlay: string,
): Promise<OpnsOperationResponse> {
	if (result.error || !result.tx) return result
	return { ...result, overlay: await overlayAnswer(opnsOverlay, result.tx) }
}

async function overlayAnswer(
	root: string,
	tx: number[],
): Promise<NameOverlayAnswer> {
	try {
		const steak = await submitName(root, tx)
		const taken = steak?.[OPNS_TOPIC]
		if (!taken) {
			return { admitted: [], steak, note: 'this overlay does not host tm_opns' }
		}
		const admitted = taken.outputsToAdmit ?? []
		// A burn admits nothing too, but it removes the name's coin.
		if (admitted.length === 0 && !taken.coinsRemoved?.length) {
			return { admitted, steak, note: NAME_NOT_HELD }
		}
		return { admitted, steak }
	} catch (error) {
		return {
			admitted: [],
			error: error instanceof Error ? error.message : String(error),
		}
	}
}

/**
 * The name whose current output `outpoint` is, with its origin and the BEEF
 * of that output; null when the overlay holds no name there or the name has
 * left it. A failed read throws.
 */
export async function currentName(
	client: NameOverlayClient,
	outpoint: string,
): Promise<{ name: string; origin: string; beef: number[] } | null> {
	const asked = normalizeOutpoint(outpoint)
	// The outpoint route also answers for outpoints a name has left.
	const at = await client.nameAt(asked)
	if (!at) return null
	const now = await client.nameNow(at.name)
	if (now?.outpoint !== asked) return null
	return { name: at.name, origin: at.origin, beef: now.beef }
}
