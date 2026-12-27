import type { ClientOptions } from '@1sat/types'
import { Beef, Utils } from '@bsv/sdk'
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

/** What `ls_opns` `mine` answers for a name: the output to mine it from. */
export interface NameMine extends NameNow {
	/** The name itself is mined: this is its origin. Else absent. */
	taken?: true
	/** The prefix whose mine this is ('' the root); absent when taken. */
	prefix?: string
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
	outputs?: Array<{ beef: number[]; outputIndex: number; context?: number[] }>
}

/**
 * Client for a name (OpNS) instance, given by its root URL
 * (e.g. `https://1sat.name`):
 * - `GET <root>/opns/output/<txid>.<vout>`: the name an outpoint held;
 * - `POST <root>/overlay/lookup`, `ls_opns` `name`: a name's current output;
 * - the same, `ls_opns` `mine`: the mine a name is mined from, or its origin;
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
		return (await this.lookupName('name', name))?.now ?? null
	}

	/**
	 * Where a name is mined from (`ls_opns` `mine`): the mine of its longest
	 * mined prefix, or, `taken`, the origin of the name itself. null when the
	 * overlay holds neither.
	 */
	async mineOf(name: string): Promise<NameMine | null> {
		const answer = await this.lookupName('mine', name)
		if (!answer) return null
		const { now, context } = answer
		// A mint's outputs: 0 the mine again, 1 the new mine, 2 the name.
		if (now.outputIndex === 2) return { ...now, taken: true }
		return { ...now, prefix: Utils.toUTF8(context ?? []) }
	}

	/** The one output `ls_opns` answers for a name, or null. */
	private async lookupName(
		type: 'name' | 'mine',
		name: string,
	): Promise<{ now: NameNow; context?: number[] } | null> {
		const answer = await this.request<LookupAnswer>('/overlay/lookup', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ service: 'ls_opns', query: { type, name } }),
		})
		const item = answer?.outputs?.[0]
		if (!item) return null
		const beef = Beef.fromBinary(item.beef)
		const txid = beef.txs[beef.txs.length - 1]?.txid
		if (!txid) throw new Error(`the overlay's answer for ${name} has no BEEF`)
		return {
			now: {
				outpoint: `${txid}.${item.outputIndex}`,
				outputIndex: item.outputIndex,
				beef: item.beef,
			},
			context: item.context,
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
