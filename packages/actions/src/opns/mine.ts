/**
 * mineOpns: mine a name with the user's own wallet.
 *
 * A name is mined one character at a time, each from the mine the last mint
 * made. One preparation transaction parks a coin per missing character in the
 * deposit basket; every mint then spends the mine and one coin that pays its
 * whole fee, so the wallet asks for one spend, at the preparation.
 *
 * Each mint is broadcast by the wallet, then submitted to the name overlay.
 * When somebody else mined there first, the overlay is asked for the mine
 * again and the step is done again from there.
 */

import { NameOverlayClient } from '@1sat/client'
import { OpNS, type OpNSData } from '@1sat/templates'
import {
	DEPOSIT_BASKET,
	depositHoldTag,
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
	P1SAT_PROTOCOL,
} from '@1sat/types'
import {
	Beef,
	type CreateActionArgs,
	P2PKH,
	PublicKey,
	type Script,
	Transaction,
} from '@bsv/sdk'
import {
	fundingScript,
	ORDLOCK_FUNDING_HOLD_MS,
} from '../apply/ordlockPurchase.js'
import type { Action, ActionOptions, OneSatContext } from '../types.js'
import {
	executeTrackedAction,
	randomActionId,
} from '../utils/createTrackedAction.js'
import { buildOrdinalCustomInstructions } from '../utils/ordinalRemittance.js'
import { signP2PKHInput } from '../utils/signP2PKH.js'
import type { OpnsOperationResponse } from './index.js'
import type { MineSolution, MineWork } from './miner/index.js'
import {
	NAME_NOT_HELD,
	type NameOverlayAnswer,
	submitNameAction,
} from './submit.js'

/** Tag of the coins mining parks in the deposit basket. */
export const OPNS_MINE_FUNDING_TAG = 'opns-mine-funding'

export interface MineOpnsRequest extends ActionOptions {
	/** The name to mine: `a-z`, `0-9` and `-` */
	name: string
	/**
	 * Root URL of the OpNS name instance (e.g. `https://1sat.name`): the mine
	 * is asked there, and each mint is submitted there.
	 */
	opnsOverlay: string
	/** Does the proof of work (`createMiner` of `@1sat/actions/opns-miner`) */
	work: MineWork
	/**
	 * Aborted: nothing further is built; a mint already begun is finished.
	 * The answer is `error: 'stopped'` with what was minted.
	 */
	signal?: AbortSignal
	onProgress?: (progress: MineProgress) => void
}

export interface MineProgress {
	name: string
	/** Characters of the name that are mined */
	mined: number
	doing: 'asking' | 'funding' | 'working' | 'minting'
}

/** One mint the wallet broadcast. */
export interface MinedName {
	name: string
	txid: string
	/** Atomic BEEF (BRC-95) of the mint */
	tx: number[]
	/**
	 * What the name overlay said. With an `error` or a `note` the overlay does
	 * not hold this mint; the same `tx` can be submitted again (`submitName`).
	 */
	overlay?: NameOverlayAnswer
}

/** `txid`, `tx` and `overlay` are the wanted name's, set only without an `error`. */
export interface MineOpnsResult extends OpnsOperationResponse {
	/** Every mint broadcast in this run, in order, also beside an `error` */
	minted: MinedName[]
}

/** Fee rate the coins are sized for: the wallet toolbox's default. */
const SATS_PER_KB = 100

/** P2PKH unlock reservation for a coin. */
const COIN_UNLOCK_LENGTH = 108

/**
 * Room in the mint's unlock for change the wallet may add: 8 P2PKH outputs of
 * 34 bytes, the most the toolbox adds. The covenant takes them in the unlock.
 */
const CHANGE_ROOM = 8 * 34

/**
 * A claimed field with every character of a name in it ('z' is bit 122): the
 * longest there is. Coins are sized for it, so a coin still pays its step when
 * other miners have claimed characters of the mine meanwhile.
 */
const FULLY_CLAIMED = new Array(16).fill(0x7f)

const varIntSize = (n: number): number =>
	n < 253 ? 1 : n < 0x10000 ? 3 : n < 0x100000000 ? 5 : 9
const pushSize = (n: number): number =>
	n + (n < 76 ? 1 : n < 256 ? 2 : n < 0x10000 ? 3 : 5)

/** One character still to mine. */
interface Step {
	/** The name this step's mint makes */
	name: string
	char: number
	/** The new name's locking script */
	owner: Script
	/** Length reserved for the mine's unlock */
	unlockLength: number
	/** Satoshis that pay the mint's whole fee, whatever the mine has claimed */
	satoshis: number
}

/** A parked output that pays for one mint. */
interface Coin {
	outpoint: string
	keyID: string
	beef: Beef
}

/** The mine the next mint spends. */
interface Mine {
	outpoint: string
	data: OpNSData
	beef: Beef
}

/** Lengths of a mint: known before its solution, whose size is fixed. */
function mintSize(
	{ claimed, domain }: Pick<OpNSData, 'claimed' | 'domain'>,
	char: number,
	owner: Script,
): { unlockLength: number; size: number } {
	const anyPow = new Array(32).fill(1)
	const name = domain + String.fromCharCode(char)
	const mineLength = (c: number[], d: string) =>
		OpNS.lock(c, d, anyPow).toBinary().length
	const source = mineLength(claimed, domain)
	const outputs = [
		mineLength(OpNS.claimBit(claimed, char), domain),
		mineLength([0], name),
		OpNS.buildInscription(name, owner).toBinary().length,
	]
	// BIP-143: version, hashPrevouts, hashSequence, outpoint, the source script,
	// satoshis, sequence, hashOutputs, lock time, scope.
	const preimage =
		4 + 32 + 32 + 36 + varIntSize(source) + source + 8 + 4 + 32 + 4 + 4
	const unlockLength =
		pushSize(1) +
		pushSize(32) +
		pushSize(owner.toBinary().length) +
		pushSize(CHANGE_ROOM) +
		pushSize(preimage)
	const size =
		4 +
		1 +
		(40 + varIntSize(unlockLength) + unlockLength) +
		(40 + varIntSize(COIN_UNLOCK_LENGTH) + COIN_UNLOCK_LENGTH) +
		1 +
		outputs.reduce((sum, n) => sum + 8 + varIntSize(n) + n, 0) +
		4
	return { unlockLength, size }
}

/** The steps from a mine to `name`, sized. */
async function planSteps(
	ctx: OneSatContext,
	name: string,
	mine: OpNSData,
): Promise<Step[]> {
	const steps: Step[] = []
	let state: Pick<OpNSData, 'claimed' | 'domain'> = mine
	while (state.domain.length < name.length) {
		const next = name.slice(0, state.domain.length + 1)
		const char = name.charCodeAt(state.domain.length)
		const { publicKey } = await ctx.wallet.getPublicKey({
			protocolID: OPNS_NAME_PROTOCOL,
			keyID: next,
			counterparty: 'self',
			forSelf: true,
		})
		const owner = new P2PKH().lock(PublicKey.fromString(publicKey).toAddress())
		steps.push({
			name: next,
			char,
			owner,
			unlockLength: mintSize(state, char, owner).unlockLength,
			// The mint's three outputs take 3 sats, the mine brings 1.
			satoshis:
				Math.ceil(
					(mintSize(
						{ claimed: FULLY_CLAIMED, domain: state.domain },
						char,
						owner,
					).size /
						1000) *
						SATS_PER_KB,
				) + 2,
		})
		state = { claimed: [0], domain: next }
	}
	return steps
}

/** One preparation transaction: a held deposit output for each step. */
async function parkCoins(
	ctx: OneSatContext,
	name: string,
	steps: Step[],
): Promise<Coin[]> {
	const run = randomActionId()
	const keyIDs = steps.map((_, i) => `opns-mine ${run} ${i}`)
	const hold = depositHoldTag(Date.now() + ORDLOCK_FUNDING_HOLD_MS)
	const outputs = await Promise.all(
		steps.map(async (step, i) => ({
			...(await fundingScript(ctx.wallet, keyIDs[i])),
			satoshis: step.satoshis,
			outputDescription: 'Fee of one mined character',
			basket: DEPOSIT_BASKET,
			tags: [OPNS_MINE_FUNDING_TAG, hold],
		})),
	)
	const { txid, tx } = await ctx.wallet.createAction({
		description: `Fund mining OpNS ${name}`.slice(0, 50),
		outputs,
		// Broadcast now: the first mint spends output 0 right after.
		options: { randomizeOutputs: false, acceptDelayedBroadcast: false },
	})
	if (!txid || !tx) throw new Error('mining: the preparation failed')
	const beef = Beef.fromBinary(Array.from(tx))
	return keyIDs.map((keyID, i) => ({ outpoint: `${txid}.${i}`, keyID, beef }))
}

/** Builds, signs and broadcasts the mint of one character. */
async function mint(
	ctx: OneSatContext,
	mine: Mine,
	step: Step,
	coin: Coin,
	solution: MineSolution,
): Promise<OpnsOperationResponse> {
	const { claimed, domain } = mine.data
	const { name, char, owner } = step
	const inputBEEF = new Beef()
	inputBEEF.mergeBeef(mine.beef)
	inputBEEF.mergeBeef(coin.beef)
	// The mint is the name's origin: the bare tag, its txid is not known yet.
	const tags = ['opns', 'origin', 'type:application/op-ns', `name:${name}`]
	const args: CreateActionArgs = {
		description: `Mine OpNS ${name}`.slice(0, 50),
		inputBEEF: inputBEEF.toBinary(),
		inputs: [
			{
				outpoint: mine.outpoint,
				inputDescription: 'The mine',
				unlockingScriptLength: step.unlockLength,
			},
			{
				outpoint: coin.outpoint,
				inputDescription: 'Fee of one mined character',
				unlockingScriptLength: COIN_UNLOCK_LENGTH,
			},
		],
		outputs: [
			{
				lockingScript: OpNS.lock(
					OpNS.claimBit(claimed, char),
					domain,
					solution.hash,
				).toHex(),
				satoshis: 1,
				outputDescription: 'The mine again',
			},
			{
				lockingScript: OpNS.lock([0], name, solution.hash).toHex(),
				satoshis: 1,
				outputDescription: 'The new mine',
			},
			{
				lockingScript: OpNS.buildInscription(name, owner).toHex(),
				satoshis: 1,
				outputDescription: `OpNS name ${name}`.slice(0, 50),
				basket: OPNS_BASKET,
				tags,
				customInstructions: buildOrdinalCustomInstructions({
					protocolID: OPNS_NAME_PROTOCOL,
					keyID: name,
					counterparty: 'self',
					tags,
					name,
				}),
			},
		],
		options: { randomizeOutputs: false, trustSelf: 'known' },
	}
	const { txid, tx, error } = await executeTrackedAction(
		ctx.wallet,
		args,
		undefined,
		args.inputBEEF as number[],
		async (unsigned) => {
			const mineUnlock = await OpNS.unlock(char, solution.nonce, owner).sign(
				unsigned,
				0,
			)
			const coinUnlock = await signP2PKHInput(
				ctx,
				unsigned,
				1,
				P1SAT_PROTOCOL,
				coin.keyID,
				'self',
			)
			if (typeof coinUnlock !== 'string') throw new Error(coinUnlock.error)
			return {
				0: { unlockingScript: mineUnlock.toHex() },
				1: { unlockingScript: coinUnlock },
			}
		},
	)
	return error ? { error } : { txid, tx }
}

/** Broadcast answers that say the mint is no transaction: its inputs are free. */
const REFUSED = ['doubleSpend', 'invalidTx']

/**
 * The status a refused broadcast has for its transaction, from a wallet's
 * `WERR_REVIEW_ACTIONS`; undefined for any other error. The error's `code`
 * differs by transport (the name in process, 5 over HTTP), its results do not.
 */
function broadcastStatus(error: unknown): string | undefined {
	const { txid, reviewActionResults } = (error ?? {}) as {
		txid?: string
		reviewActionResults?: Array<{ txid: string; status: string }>
	}
	if (!Array.isArray(reviewActionResults)) return undefined
	return reviewActionResults.find((r) => r.txid === txid)?.status ?? 'no status'
}

/**
 * True when the overlay's answer says another spend of the mine stands there:
 * it holds a rival (409 `InputSpent`), or not the mine we spent.
 */
function overlayLost(answer: NameOverlayAnswer | undefined): boolean {
	return (
		answer?.note === NAME_NOT_HELD ||
		answer?.error?.startsWith('InputSpent') === true
	)
}

/**
 * Mine a name into the OPNS basket: every missing character is one mint, so
 * the names on the way are minted too (`sq` and `sqz` for `sqzx`).
 */
export const mineOpns: Action<MineOpnsRequest, MineOpnsResult> = {
	meta: {
		name: 'mineOpns',
		description:
			'Mine an unclaimed OpNS name into the OPNS basket, one mint per missing character (called from code: `work` is a function doing the proof of work)',
		category: 'opns',
		requiresServices: false,
		inputSchema: {
			type: 'object',
			properties: {
				name: { type: 'string', description: 'The name: a-z, 0-9 and -' },
				opnsOverlay: {
					type: 'string',
					description:
						'Root URL of the OpNS name instance the mine is asked at and each mint is submitted to (e.g. https://1sat.name)',
				},
			},
			required: ['name', 'opnsOverlay'],
		},
	},
	async execute(ctx, input) {
		const minted: MinedName[] = []
		const fail = (error: string): MineOpnsResult => ({ error, minted })
		if (typeof input.work !== 'function') return fail('work-required')
		const { name, opnsOverlay, work, signal } = input
		if (!/^[a-z0-9-]+$/.test(name)) return fail('name-not-mintable')

		let mined = 0
		const report = (doing: MineProgress['doing']) =>
			input.onProgress?.({ name, mined, doing })

		try {
			const overlay = new NameOverlayClient(opnsOverlay)
			let coins: Coin[] = []
			/** The last mine whose spend was refused, and by what. */
			let lost: { outpoint: string; why: string } | undefined

			// Each pass asks for the mine and goes on until a step is lost.
			asking: for (;;) {
				if (signal?.aborted) return fail('stopped')
				report('asking')
				const at = await overlay.mineOf(name)
				if (!at) return fail('mine-not-found')
				if (at.taken) return fail('name-taken')
				if (lost?.outpoint === at.outpoint) {
					return fail(
						`mine-spent: the spend of this mine was refused (${lost.why}) and the name overlay still names it; most likely someone else has mined here and it has not heard of it`,
					)
				}
				const beef = Beef.fromBinary(at.beef)
				const script = beef.findTxid(at.outpoint.split('.')[0])?.tx?.outputs[
					at.outputIndex
				]?.lockingScript
				const data = script && OpNS.decode(script)
				if (
					!data ||
					data.domain !== at.prefix ||
					data.domain.length >= name.length ||
					!name.startsWith(data.domain)
				) {
					return fail('not-a-mine')
				}
				let mine: Mine = { outpoint: at.outpoint, data, beef }
				mined = data.domain.length

				const steps = await planSteps(ctx, name, data)
				const missing = steps.length - coins.length
				if (missing > 0) {
					if (signal?.aborted) return fail('stopped')
					report('funding')
					// Coins left belong to the last steps.
					coins = [
						...(await parkCoins(ctx, name, steps.slice(0, missing))),
						...coins,
					]
				}

				for (const [i, step] of steps.entries()) {
					if (signal?.aborted) return fail('stopped')
					report('working')
					let solution: MineSolution
					try {
						solution = await work(mine.data.pow, step.char, signal)
					} catch (error) {
						if (signal?.aborted) return fail('stopped')
						throw error
					}
					if (signal?.aborted) return fail('stopped')
					report('minting')
					const coinAt = coins.length - (steps.length - i)
					let sent: OpnsOperationResponse
					try {
						sent = await mint(ctx, mine, step, coins[coinAt], solution)
					} catch (error) {
						const status = broadcastStatus(error)
						if (!status) throw error
						sent = { error: `broadcast-${status}` }
					}
					if (sent.error) {
						const why = sent.error.replace(/^broadcast-/, '')
						if (REFUSED.includes(why)) {
							// The coin is spendable again.
							lost = { outpoint: mine.outpoint, why }
							continue asking
						}
						return fail(
							sent.error.startsWith('broadcast-')
								? `broadcast-unknown: the mint of ${step.name} was not confirmed as sent (${why}); it may still reach the network`
								: sent.error,
						)
					}
					coins.splice(coinAt, 1)
					const { txid, tx } = sent
					if (!txid || !tx) return fail('the wallet answered no transaction')
					const { overlay: said } = await submitNameAction(sent, opnsOverlay)
					minted.push({ name: step.name, txid, tx, overlay: said })
					if (overlayLost(said)) {
						lost = {
							outpoint: mine.outpoint,
							why: said?.error ?? said?.note ?? '',
						}
						continue asking
					}
					if (!said?.admitted.length) {
						return fail(
							`overlay-unanswered: ${step.name} is minted, but the name overlay did not take it: ${said?.error ?? said?.note}`,
						)
					}
					mined = step.name.length
					if (step.name === name) return { txid, tx, overlay: said, minted }

					// The next mine is this mint's output 1.
					const next = OpNS.decode(
						Transaction.fromAtomicBEEF(tx).outputs[1].lockingScript,
					)
					if (!next) return fail('not-a-mine')
					mine = {
						outpoint: `${txid}.1`,
						data: next,
						beef: Beef.fromBinary(tx),
					}
				}
			}
		} catch (error) {
			return fail(error instanceof Error ? error.message : String(error))
		}
	},
}
