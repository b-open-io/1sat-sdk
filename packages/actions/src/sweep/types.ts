/**
 * Sweep Module Types
 */

import type { IndexedOutput } from '@1sat/types'
import type { PrivateKey } from '@bsv/sdk'
import type { NameOverlayAnswer } from '../opns/submit.js'

/** Page size for ordinal / OpNS / listing batches in CLI, sweep-ui, and Yours. */
export const SWEEP_BATCH_SIZE = 25

/** Input for sweep operations - a UTXO to be swept */
export interface SweepInput {
	/** Outpoint in format "txid_vout" */
	outpoint: string
	/** Satoshis in this output */
	satoshis: number
	/** Locking script hex */
	lockingScript: string
}

/** Request to sweep BSV funds */
export interface SweepBsvRequest {
	/** UTXOs to spend from source wallet */
	inputs: SweepInput[]
	/** Private keys for signing, parallel to inputs */
	keys: PrivateKey[]
	/** Amount to sweep (in satoshis). If omitted, sweeps all input value. */
	amount?: number
}

/** Response from sweep operation */
export interface SweepBsvResponse {
	/** Transaction ID if successful */
	txid?: string
	/** BEEF (transaction with validity proof) */
	beef?: number[]
	/** Error message if failed */
	error?: string
}

/** Request to sweep ordinals */
export interface SweepOrdinalsRequest {
	/** Ordinal UTXOs to sweep */
	inputs: SweepInput[]
	/** Private keys for signing, parallel to inputs */
	keys: PrivateKey[]
	/**
	 * Root URL of the OpNS name instance (e.g. `https://1sat.name`). Needed
	 * for the names among the inputs only: each is checked there first, and
	 * the sweep is submitted there. Without it, names are left (`left`).
	 */
	opnsOverlay?: string
}

/** An input a sweep did not spend, and why. */
export interface SweepLeft {
	outpoint: string
	reason: string
}

/** Response from ordinal sweep operation */
export interface SweepOrdinalsResponse {
	/** Transaction ID if successful; none when every input was left */
	txid?: string
	/** BEEF (transaction with validity proof) */
	beef?: number[]
	/** Inputs the transaction spent */
	spentOutpoints?: string[]
	/** OpNS names not swept, and why */
	left?: SweepLeft[]
	/** What the name overlay said to a sweep that carries names */
	overlay?: NameOverlayAnswer
	/** Error message if failed */
	error?: string
}

/** Input for BSV-21 token sweep */
export interface SweepBsv21Input extends SweepInput {
	/** Token ID (txid_vout format) */
	tokenId: string
	/** Token amount as string (bigint serialization) */
	amount: string
}

/** Request to sweep BSV-21 tokens */
export interface SweepBsv21Request {
	/** Token UTXOs to sweep (must all be same tokenId) */
	inputs: SweepBsv21Input[]
	/** Private keys for signing, parallel to inputs */
	keys: PrivateKey[]
}

/** Response from BSV-21 token sweep operation */
export interface SweepBsv21Response {
	/** Transaction ID if successful */
	txid?: string
	/** BEEF (transaction with validity proof) */
	beef?: number[]
	/** Inputs the transaction spent: those the overlay reported valid */
	spentOutpoints?: string[]
	/** Error message if failed */
	error?: string
}

/** Input for BSV-20 token sweep */
export interface SweepBsv20Input extends SweepInput {
	/** Token ticker */
	tick: string
	/** Token amount as string (bigint serialization) */
	amount: string
}

/** Request to sweep BSV-20 tokens */
export interface SweepBsv20Request {
	/** Token UTXOs to sweep (must all be the same tick) */
	inputs: SweepBsv20Input[]
	/** Private keys for signing, parallel to inputs */
	keys: PrivateKey[]
}

/** Response from BSV-20 token sweep operation */
export interface SweepBsv20Response {
	txid?: string
	beef?: number[]
	error?: string
}

/** Result from a prepare operation -- contains unsigned tx for client-side signing */
export interface PrepareResult {
	/** BEEF hex of the unsigned transaction */
	txHex: string
	/** Opaque reference string for signAction */
	reference: string
	/** Inputs that need client-side signing */
	inputsToSign: Array<{
		/** Input index in the transaction */
		index: number
		/** Outpoint (txid_vout format) */
		outpoint: string
		/** Satoshis in the input */
		satoshis: number
		/** Locking script hex */
		lockingScript: string
	}>
}

/** Progress during address scanning */
export interface ScanProgress {
	phase: string
	detail?: string
}

/** A group of BSV-21 token outputs with overlay-validated data */
export interface TokenBalance {
	tokenId: string
	symbol?: string
	decimals: number
	icon?: string
	totalAmount: bigint
	/** Original outputs from the general indexer (have own: events for key resolution) */
	outputs: IndexedOutput[]
	/** Overlay-validated amounts: outpoint → token amount string */
	amounts: Map<string, string>
	isActive: boolean
}

/** A group of BSV-20 token outputs keyed by ticker */
export interface Bsv20Balance {
	tick: string
	decimals: number
	totalAmount: bigint
	outputs: IndexedOutput[]
	/** outpoint → token amount string */
	amounts: Map<string, string>
}

/** Categorized UTXOs from scanning an address */
export interface ScanResult {
	funding: IndexedOutput[]
	ordinals: IndexedOutput[]
	opnsNames: IndexedOutput[]
	bsv21Tokens: TokenBalance[]
	bsv20Tokens: IndexedOutput[]
	locked: IndexedOutput[]
	run: IndexedOutput[]
	/** OrdLock v2 marketplace listings (a sweep cancels them to import them). */
	listings: IndexedOutput[]
	/**
	 * Twetch NFTs ("twonks"). Unlocking one needs the hash-lock preimage as
	 * well as a signature, so a sweep must never spend them as funds.
	 */
	twetch: IndexedOutput[]
	totalFundingSats: number
}
