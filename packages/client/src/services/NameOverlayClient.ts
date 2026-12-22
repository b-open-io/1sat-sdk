import type { ClientOptions } from '@1sat/types'
import { Beef } from '@bsv/sdk'
import { HttpError } from '../errors.js'
import { BaseClient } from './BaseClient.js'

/** The name an outpoint held, as the name overlay states it. */
export interface NameAt {
	name: string
	/** The name's origin, `<txid>.<vout>` */
	origin: string
}

/** The transaction that spent an asked outpoint, with its BEEF. */
export interface NameSpender {
	/** BEEF bytes as the overlay answered them; the spender is its last transaction */
	beef: number[]
	/** Index of the spender's input that spends the asked outpoint */
	outputIndex: number
	/** The spender's txid */
	txid: string
}

/** A name's current output, with its transaction's BEEF. */
export interface NameNow {
	/** `<txid>.<vout>` */
	outpoint: string
	outputIndex: number
	/** BEEF bytes as the overlay answered them; the holder is its last transaction */
	beef: number[]
}

/** What `spenders` answered. */
export interface NameSpenders {
	/** Asked outpoint → its spender, for the outpoints that have one */
	spenders: Map<string, NameSpender>
	/** Answered items that spend none of the asked outpoints (dropped) */
	unmatched: Array<{ txid: string; outputIndex: number }>
}

interface LookupAnswer {
	type?: string
	outputs?: Array<{ beef: number[]; outputIndex: number }>
}

/**
 * Client for a name (OpNS) instance, given by its root URL
 * (e.g. `https://1sat.name`):
 * - `GET <root>/opns/output/<txid>.<vout>`: the name an outpoint held;
 * - `POST <root>/overlay/lookup`, `ls_opns` `name`: a name's current output;
 * - the same, `ls_opns` `spender`: which transaction spent each of a list of
 *   outpoints.
 *
 * Submissions go through `OverlayClient` on `<root>/overlay`.
 */
export class NameOverlayClient extends BaseClient {
	constructor(baseUrl: string, options: ClientOptions = {}) {
		super(baseUrl, options)
	}

	/**
	 * The name and origin the outpoint held, or null when the overlay knows
	 * no name there (404). Any other failure throws.
	 */
	async nameAt(outpoint: string): Promise<NameAt | null> {
		try {
			return await this.request<NameAt>(`/opns/output/${outpoint}`)
		} catch (error) {
			if (error instanceof HttpError && error.status === 404) return null
			throw error
		}
	}

	/**
	 * The name's current output (`ls_opns` `name`), or null when the overlay
	 * holds none (never mined, or burned).
	 */
	async nameNow(name: string): Promise<NameNow | null> {
		const answer = await this.request<LookupAnswer>('/overlay/lookup', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				service: 'ls_opns',
				query: { type: 'name', name },
			}),
		})
		const item = answer?.outputs?.[0]
		if (!item) return null
		const beef = Beef.fromBinary(item.beef)
		const txid = beef.txs[beef.txs.length - 1]?.txid
		if (!txid) throw new Error(`the overlay's answer for ${name} has no BEEF`)
		return {
			outpoint: `${txid}.${item.outputIndex}`,
			outputIndex: item.outputIndex,
			beef: item.beef,
		}
	}

	/**
	 * One bulk `ls_opns` `spender` query for `outpoints` (`<txid>.<vout>`).
	 * Each answered output is matched to the outpoint its spender spends at
	 * `outputIndex` (the spender is its BEEF's last transaction); an output
	 * that matches no asked outpoint is dropped and listed in `unmatched`.
	 */
	async spenders(outpoints: string[]): Promise<NameSpenders> {
		const spenders = new Map<string, NameSpender>()
		const unmatched: NameSpenders['unmatched'] = []
		if (outpoints.length === 0) return { spenders, unmatched }
		const asked = new Set(outpoints)
		const answer = await this.request<LookupAnswer>('/overlay/lookup', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				service: 'ls_opns',
				query: { type: 'spender', outpoints },
			}),
		})
		for (const item of answer?.outputs ?? []) {
			const beef = Beef.fromBinary(item.beef)
			const tx = beef.txs[beef.txs.length - 1]?.tx
			const input = tx?.inputs[item.outputIndex]
			const txid = tx?.id('hex') ?? ''
			const sourceTxid =
				input?.sourceTXID ?? input?.sourceTransaction?.id('hex')
			const spent = input && `${sourceTxid}.${input.sourceOutputIndex}`
			if (!spent || !asked.has(spent)) {
				unmatched.push({ txid, outputIndex: item.outputIndex })
				continue
			}
			spenders.set(spent, {
				beef: item.beef,
				outputIndex: item.outputIndex,
				txid,
			})
		}
		return { spenders, unmatched }
	}
}
