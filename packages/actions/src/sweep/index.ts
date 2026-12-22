/**
 * Sweep Module
 *
 * Functions for sweeping assets from external wallets into a BRC-100 wallet.
 */

import { NameOverlayClient } from '@1sat/client'
import { BSV20, BSV21, OrdLockV2 } from '@1sat/templates'
import type { IndexedOutput } from '@1sat/types'
import type { OrdfsMetadata } from '@1sat/types'
import {
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
	formatOrdinalOutpoint,
	formatOutpoint,
	parseOutpoint,
} from '@1sat/types'
import {
	type CreateActionOutput,
	P2PKH,
	type PrivateKey,
	PublicKey,
	Script,
	Transaction,
	Utils,
} from '@bsv/sdk'
import { BSV20_BASKET, BSV21_BASKET, P1SAT_PROTOCOL } from '../constants.js'
import { NAME_NOT_HELD, currentName, submitNameAction } from '../opns/submit.js'
import { resolveOrdinalTags } from '../ordinals/index.js'
import type { Action, ActionLogEntry, OneSatContext } from '../types.js'
import {
	bsv21FilterTags,
	buildBsv21CustomInstructions,
} from '../utils/bsv21Remittance.js'
import {
	createTrackedAction,
	executeTrackedAction,
} from '../utils/createTrackedAction.js'
import { buildOrdinalCustomInstructions } from '../utils/ordinalRemittance.js'
import type {
	SweepBsv20Request,
	SweepBsv20Response,
	SweepBsv21Request,
	SweepBsv21Response,
	SweepBsvRequest,
	SweepBsvResponse,
	SweepInput,
	SweepLeft,
	SweepOrdinalsRequest,
	SweepOrdinalsResponse,
} from './types.js'

export * from './types.js'

/**
 * Prepare sweep inputs from IndexedOutput objects by fetching locking scripts.
 * This extracts locking scripts from the raw transactions in BEEF format.
 */
export async function prepareSweepInputs(
	ctx: OneSatContext,
	utxos: IndexedOutput[],
): Promise<SweepInput[]> {
	if (!ctx.services) {
		throw new Error('Services required for prepareSweepInputs')
	}

	// Group UTXOs by txid to minimize BEEF fetches
	const byTxid = new Map<string, { vout: number; utxo: IndexedOutput }[]>()
	for (const utxo of utxos) {
		const { txid, vout } = parseOutpoint(utxo.outpoint)
		const existing = byTxid.get(txid) ?? []
		existing.push({ vout, utxo })
		byTxid.set(txid, existing)
	}

	const results: SweepInput[] = []

	// Fetch BEEF for each txid and extract locking scripts
	for (const [txid, outputs] of byTxid) {
		const beef = await ctx.services.getBeefForTxid(txid)
		const beefTx = beef.findTxid(txid)

		if (!beefTx?.tx) {
			throw new Error(`Transaction ${txid} not found in BEEF`)
		}

		for (const { vout, utxo } of outputs) {
			const output = beefTx.tx.outputs[vout]
			if (!output) {
				throw new Error(`Output ${vout} not found in transaction ${txid}`)
			}

			results.push({
				outpoint: utxo.outpoint,
				satoshis: utxo.satoshis ?? output.satoshis ?? 0,
				lockingScript: output.lockingScript?.toHex() ?? '',
			})
		}
	}

	return results
}

/** Build a map of SDK-formatted outpoint → PrivateKey from parallel arrays */
function buildKeyMap(
	inputs: { outpoint: string }[],
	keys: PrivateKey[],
): Map<string, PrivateKey> {
	const map = new Map<string, PrivateKey>()
	for (let i = 0; i < inputs.length; i++) {
		const { txid, vout } = parseOutpoint(inputs[i].outpoint)
		map.set(formatOutpoint(txid, vout), keys[i])
	}
	return map
}

/** Build a map of SDK-formatted outpoint → source output info */
function buildSourceMap(
	inputs: { outpoint: string; satoshis: number; lockingScript: string }[],
): Map<string, { script: Script; satoshis: number }> {
	const map = new Map<string, { script: Script; satoshis: number }>()
	for (const input of inputs) {
		const { txid, vout } = parseOutpoint(input.outpoint)
		map.set(formatOutpoint(txid, vout), {
			script: Script.fromHex(input.lockingScript),
			satoshis: input.satoshis,
		})
	}
	return map
}

function assignLegacyUnlock(
	txInput: Transaction['inputs'][number],
	key: PrivateKey,
	source: { script: Script; satoshis: number } | undefined,
): void {
	if (source?.script && OrdLockV2.isOrdLockV2(source.script)) {
		// A listed output has no spend path other than the seller's cancel branch,
		// so importing one necessarily cancels the listing.
		txInput.unlockingScriptTemplate = OrdLockV2.cancelListing(
			key,
			'all',
			true,
			source.satoshis,
			source.script,
		)
	} else {
		txInput.unlockingScriptTemplate = new P2PKH().unlock(
			key,
			'all',
			true,
			source?.satoshis,
			source?.script,
		)
	}
}

async function signLegacySweepInputs(
	tx: Transaction,
	keyMap: Map<string, PrivateKey>,
	sourceMap: Map<string, { script: Script; satoshis: number }>,
): Promise<Record<number, { unlockingScript: string }>> {
	for (let i = 0; i < tx.inputs.length; i++) {
		const txInput = tx.inputs[i]
		const inputOutpoint = formatOutpoint(
			txInput.sourceTXID!,
			txInput.sourceOutputIndex,
		)
		const key = keyMap.get(inputOutpoint)
		if (!key) continue
		assignLegacyUnlock(txInput, key, sourceMap.get(inputOutpoint))
	}
	await tx.sign()
	const spends: Record<number, { unlockingScript: string }> = {}
	for (let i = 0; i < tx.inputs.length; i++) {
		const txInput = tx.inputs[i]
		const inputOutpoint = formatOutpoint(
			txInput.sourceTXID!,
			txInput.sourceOutputIndex,
		)
		if (!keyMap.has(inputOutpoint)) continue
		spends[i] = { unlockingScript: txInput.unlockingScript?.toHex() ?? '' }
	}
	return spends
}

/**
 * Sweep BSV from external inputs into the destination wallet.
 *
 * If amount is specified, only that amount is swept and the remainder
 * is returned to the source address. If amount is omitted, all input
 * value is swept (minus fees).
 */
export const sweepBsv: Action<SweepBsvRequest, SweepBsvResponse> = {
	meta: {
		name: 'sweepBsv',
		description:
			'Sweep BSV from external wallet (via WIF) into the connected wallet',
		category: 'sweep',
		requiresServices: true,
		inputSchema: {
			type: 'object',
			properties: {
				inputs: {
					type: 'array',
					description: 'UTXOs to sweep (use prepareSweepInputs to build these)',
					items: {
						type: 'object',
						properties: {
							outpoint: { type: 'string', description: 'Outpoint (txid_vout)' },
							satoshis: { type: 'integer', description: 'Satoshis in output' },
							lockingScript: {
								type: 'string',
								description: 'Locking script hex',
							},
						},
						required: ['outpoint', 'satoshis', 'lockingScript'],
					},
				},
				wif: {
					type: 'string',
					description: 'WIF private key controlling the inputs',
				},
				amount: {
					type: 'integer',
					description:
						'Amount to sweep (satoshis). If omitted, sweeps all input value.',
				},
			},
			required: ['inputs', 'wif'],
		},
	},

	async execute(ctx, request): Promise<SweepBsvResponse> {
		if (!ctx.services) {
			return { error: 'services-required' }
		}

		try {
			const { inputs, keys, amount } = request

			if (!inputs || inputs.length === 0) {
				return { error: 'no-inputs' }
			}

			const inputTotal = inputs.reduce((sum, i) => sum + i.satoshis, 0)
			const isPartial = amount !== undefined && amount < inputTotal

			if (amount !== undefined) {
				if (amount <= 0) {
					return { error: 'invalid-amount' }
				}
				if (amount > inputTotal) {
					return { error: 'insufficient-funds' }
				}
			}

			const keyMap = buildKeyMap(inputs, keys)
			const sourceMap = buildSourceMap(inputs)

			// Fetch BEEF for all input transactions (carries full proof chain)
			const txids = [
				...new Set(inputs.map((i) => parseOutpoint(i.outpoint).txid)),
			]
			const mergedBeef = await ctx.services.getBeefForTxid(txids[0])
			for (let i = 1; i < txids.length; i++) {
				mergedBeef.mergeBeef(await ctx.services.getBeefForTxid(txids[i]))
			}
			const beefData = mergedBeef.toBinary()

			// Describe each external input. wallet-toolbox uses the BEEF to
			// validate proofs and replaces the unlockingScriptLength placeholder
			// with the script returned from the signing callback below.
			const inputDescriptors = inputs.map((input) => {
				const { txid, vout } = parseOutpoint(input.outpoint)
				return {
					outpoint: formatOutpoint(txid, vout),
					inputDescription: `Legacy BSV ${input.outpoint}`,
					unlockingScriptLength: 108,
					sequenceNumber: 0xffffffff,
				}
			})

			// Full sweep: no explicit outputs; the wallet's change output absorbs
			// all input value (minus fee) into the default basket with BRC-29
			// derivation — that change is the deposit.
			//
			// Partial sweep: one explicit return-to-source output sized
			// inputTotal - amount. The wallet's change output then receives
			// amount - fee into the default basket.
			const outputs: CreateActionOutput[] = []
			if (isPartial) {
				const sourceAddress = keys[0].toPublicKey().toAddress(ctx.chain)
				outputs.push({
					lockingScript: new P2PKH().lock(sourceAddress).toHex(),
					satoshis: inputTotal - amount,
					outputDescription: 'Return to legacy address',
				})
			}

			const result = await executeTrackedAction(
				ctx.wallet,
				{
					description: isPartial
						? `Sweep ${amount} sats from ${inputs.length} legacy BSV UTXO${inputs.length !== 1 ? 's' : ''}`
						: `Sweep ${inputs.length} legacy BSV UTXO${inputs.length !== 1 ? 's' : ''}`,
					inputBEEF: beefData,
					inputs: inputDescriptors,
					outputs,
					options: { randomizeOutputs: false },
				},
				undefined,
				beefData as number[],
				async (tx) => signLegacySweepInputs(tx, keyMap, sourceMap),
			)

			if (ctx.debug && ctx.log) {
				ctx.log({
					timestamp: new Date().toISOString(),
					action: 'sweepBsv',
					input: { inputCount: inputs.length },
					txid: result.txid,
					rawtx: result.tx ? Utils.toHex(result.tx) : undefined,
				})
			}

			return {
				txid: result.txid ?? '',
				beef: result.tx,
			}
		} catch (error) {
			console.error('[sweepBsv]', error)
			if (ctx.debug && ctx.log) {
				ctx.log({
					timestamp: new Date().toISOString(),
					action: 'sweepBsv',
					input: { inputCount: request.inputs?.length },
					error: error instanceof Error ? error.message : 'unknown-error',
				})
			}
			return {
				error: error instanceof Error ? error.message : 'unknown-error',
			}
		}
	},
}

/**
 * Sweep ordinals from external inputs into the destination wallet.
 *
 * Each input is expected to be a 1-sat ordinal output. Each ordinal is
 * transferred to a derived address using the wallet's key derivation.
 *
 * An OpNS name among the inputs is swept only when it is the name's current
 * output at `opnsOverlay`; its name and origin are the overlay's. The others
 * are left where they are and reported (`left`). A sweep that carries names
 * is submitted to `tm_opns` there after the wallet's broadcast (`overlay`).
 */
export const sweepOrdinals: Action<
	SweepOrdinalsRequest,
	SweepOrdinalsResponse
> = {
	meta: {
		name: 'sweepOrdinals',
		description:
			'Sweep ordinals from external wallet (via WIF) into the connected wallet',
		category: 'sweep',
		requiresServices: true,
		inputSchema: {
			type: 'object',
			properties: {
				inputs: {
					type: 'array',
					description: 'Ordinal UTXOs to sweep',
					items: {
						type: 'object',
						properties: {
							outpoint: {
								type: 'string',
								description: 'Outpoint (txid_vout)',
							},
							satoshis: {
								type: 'integer',
								description: 'Satoshis (should be 1)',
							},
							lockingScript: {
								type: 'string',
								description: 'Locking script hex',
							},
						},
						required: ['outpoint', 'satoshis', 'lockingScript'],
					},
				},
				wif: {
					type: 'string',
					description: 'WIF private key controlling the inputs',
				},
				opnsOverlay: {
					type: 'string',
					description:
						'Root URL of the OpNS name instance (e.g. https://1sat.name) that names among the inputs are checked with and submitted to; without it names are left',
				},
			},
			required: ['inputs', 'wif'],
		},
	},

	async execute(ctx, request): Promise<SweepOrdinalsResponse> {
		if (!ctx.services) {
			return { error: 'services-required' }
		}

		try {
			const { inputs: given, keys, opnsOverlay } = request

			if (!given || given.length === 0) {
				return { error: 'no-inputs' }
			}

			const keyMap = buildKeyMap(given, keys)
			const sourceMap = buildSourceMap(given)

			// Resolve metadata for all inputs from ORDFS (API max 100/request)
			const outpoints = given.map((i) => i.outpoint)
			console.log(
				`[sweepOrdinals] Resolving metadata for ${outpoints.length} outpoints`,
			)
			const metadata = new Map<string, OrdfsMetadata>()
			const BULK_METADATA_LIMIT = 100
			for (let i = 0; i < outpoints.length; i += BULK_METADATA_LIMIT) {
				const chunk = outpoints.slice(i, i + BULK_METADATA_LIMIT)
				const metadataMap = await ctx.services.ordfs.bulkMetadata(
					chunk.map((op) => `${op}:-2`),
				)
				for (const [op, meta] of Object.entries(metadataMap)) {
					if (meta) metadata.set(op.replace(/:-2$/, ''), meta)
				}
			}

			// Names: only one the overlay holds at this outpoint is swept.
			const isName = (outpoint: string) =>
				metadata.get(outpoint)?.contentType?.split(';')[0]?.trim() ===
				'application/op-ns'
			const names = new Map<string, { name: string; origin: string }>()
			const left: SweepLeft[] = []
			const client = opnsOverlay
				? new NameOverlayClient(opnsOverlay)
				: undefined
			for (const { outpoint } of given) {
				if (!isName(outpoint)) continue
				if (!client) {
					left.push({ outpoint, reason: 'no name overlay was given' })
					continue
				}
				const held = await currentName(client, outpoint)
				if (held) names.set(outpoint, held)
				else left.push({ outpoint, reason: NAME_NOT_HELD })
			}
			const inputs = given.filter(
				({ outpoint }) => !isName(outpoint) || names.has(outpoint),
			)
			if (inputs.length === 0) return { left }

			// Fetch BEEF for all input transactions and merge them
			const txids = [
				...new Set(inputs.map((i) => parseOutpoint(i.outpoint).txid)),
			]
			console.log(
				`[sweepOrdinals] Fetching BEEF for ${txids.length} transactions`,
			)

			const firstBeef = await ctx.services.getBeefForTxid(txids[0])
			for (let i = 1; i < txids.length; i++) {
				const additionalBeef = await ctx.services.getBeefForTxid(txids[i])
				firstBeef.mergeBeef(additionalBeef)
			}

			console.log(
				`[sweepOrdinals] Merged BEEF valid=${firstBeef.isValid()}, txs=${firstBeef.txs.length}`,
			)

			// Build input descriptors
			const inputDescriptors = inputs.map((input) => {
				const { txid, vout } = parseOutpoint(input.outpoint)
				const meta = metadata.get(input.outpoint)
				return {
					outpoint: formatOutpoint(txid, vout),
					inputDescription: `Ordinal ${meta?.origin ?? input.outpoint}`,
					unlockingScriptLength: 108,
					sequenceNumber: 0xffffffff,
				}
			})

			// Build outputs - one per ordinal, each 1 sat to derived address
			const outputs: CreateActionOutput[] = []
			const outputProtocols: [0 | 1 | 2, string][] = []
			for (const input of inputs) {
				const meta = metadata.get(input.outpoint)
				const contentType = meta?.contentType

				if (contentType === 'application/bsv-20') {
					return {
						error: `Cannot sweep BSV-20 token ${input.outpoint} through ordinal sweep — use sweepBsv21 instead`,
					}
				}

				const mapName = meta?.map?.name
				// An OPNS name and its origin are the overlay's, never MAP's or
				// ORDFS's.
				const held = names.get(input.outpoint)
				const nameHint =
					held?.name ?? (typeof mapName === 'string' ? mapName : undefined)
				const {
					tags,
					basket,
					name: resolvedName,
				} = await resolveOrdinalTags(ctx, input.outpoint, {
					contentType,
					origin: held ? formatOrdinalOutpoint(held.origin) : meta?.origin,
					name: nameHint,
					map: meta?.map as Record<string, unknown> | undefined,
					parent: meta?.parent,
				})

				// Names derive under the OpNS name protocol; ordinals keep P1SAT.
				const protocolID =
					basket === OPNS_BASKET ? OPNS_NAME_PROTOCOL : P1SAT_PROTOCOL
				outputProtocols.push(protocolID)
				const pubKeyResult = await ctx.wallet.getPublicKey({
					protocolID,
					keyID: input.outpoint,
					forSelf: true,
				})

				if (!pubKeyResult.publicKey) {
					return { error: `Failed to derive key for ${input.outpoint}` }
				}

				const derivedAddress = PublicKey.fromString(
					pubKeyResult.publicKey,
				).toAddress(ctx.chain)

				const ordName =
					resolvedName ??
					(!held && typeof mapName === 'string'
						? mapName.slice(0, 64)
						: undefined)
				outputs.push({
					lockingScript: new P2PKH().lock(derivedAddress).toHex(),
					satoshis: 1,
					outputDescription: `Ordinal ${meta?.origin ?? input.outpoint}`,
					basket,
					tags,
					customInstructions: buildOrdinalCustomInstructions({
						protocolID,
						keyID: input.outpoint,
						counterparty: 'self',
						tags,
						name: ordName,
					}),
				})
			}

			const beefData = firstBeef.toBinary()

			// CRITICAL: randomizeOutputs must be false to preserve ordinal satoshi positions
			const result = await executeTrackedAction(
				ctx.wallet,
				{
					description: `Sweep ${inputs.length} ordinal${inputs.length !== 1 ? 's' : ''}`,
					inputBEEF: beefData,
					inputs: inputDescriptors,
					outputs,
					options: { randomizeOutputs: false },
				},
				undefined,
				beefData as number[],
				async (tx) => signLegacySweepInputs(tx, keyMap, sourceMap),
			)

			if (ctx.debug && ctx.log) {
				const logOutputs: ActionLogEntry['outputs'] = inputs.map((inp, i) => ({
					index: i,
					protocolID: outputProtocols[i],
					keyID: inp.outpoint,
					satoshis: 1,
				}))
				ctx.log({
					timestamp: new Date().toISOString(),
					action: 'sweepOrdinals',
					input: { inputCount: inputs.length },
					txid: result.txid,
					rawtx: result.tx ? Utils.toHex(result.tx) : undefined,
					outputs: logOutputs,
				})
			}

			if (result.error) return { error: result.error }

			const { overlay } =
				opnsOverlay && names.size > 0
					? await submitNameAction(result, opnsOverlay)
					: { overlay: undefined }
			return {
				txid: result.txid,
				beef: result.tx,
				spentOutpoints: inputs.map((i) => i.outpoint),
				...(left.length > 0 && { left }),
				...(overlay && { overlay }),
			}
		} catch (error) {
			console.error('[sweepOrdinals]', error)
			if (ctx.debug && ctx.log) {
				ctx.log({
					timestamp: new Date().toISOString(),
					action: 'sweepOrdinals',
					input: { inputCount: request.inputs?.length },
					error: error instanceof Error ? error.message : 'unknown-error',
				})
			}
			if (error && typeof error === 'object' && 'sendWithResults' in error) {
				const werr = error as {
					sendWithResults?: unknown
					txid?: string
					message?: string
				}
				console.error('[sweepOrdinals] WERR_REVIEW_ACTIONS details:', {
					message: werr.message,
					txid: werr.txid,
					sendWithResults: JSON.stringify(werr.sendWithResults, null, 2),
				})
			}
			return {
				error: error instanceof Error ? error.message : 'unknown-error',
			}
		}
	},
}

/**
 * Sweep BSV-21 tokens from external inputs into the destination wallet.
 *
 * Consolidates all token inputs into a single output. All inputs must be
 * for the same tokenId. Creates a fee output to the overlay fund address.
 */
export const sweepBsv21: Action<SweepBsv21Request, SweepBsv21Response> = {
	meta: {
		name: 'sweepBsv21',
		description:
			'Sweep BSV-21 tokens from external wallet (via WIF) into the connected wallet',
		category: 'sweep',
		requiresServices: true,
		inputSchema: {
			type: 'object',
			properties: {
				inputs: {
					type: 'array',
					description: 'Token UTXOs to sweep (must all be same tokenId)',
					items: {
						type: 'object',
						properties: {
							outpoint: { type: 'string', description: 'Outpoint (txid_vout)' },
							satoshis: {
								type: 'integer',
								description: 'Satoshis (should be 1)',
							},
							lockingScript: {
								type: 'string',
								description: 'Locking script hex',
							},
							tokenId: {
								type: 'string',
								description: 'Token ID (txid_vout format)',
							},
							amount: { type: 'string', description: 'Token amount as string' },
						},
						required: [
							'outpoint',
							'satoshis',
							'lockingScript',
							'tokenId',
							'amount',
						],
					},
				},
				wif: {
					type: 'string',
					description: 'WIF private key controlling the inputs',
				},
			},
			required: ['inputs', 'wif'],
		},
	},

	async execute(ctx, request): Promise<SweepBsv21Response> {
		if (!ctx.services) {
			return { error: 'services-required' }
		}

		try {
			const { inputs, keys } = request

			if (!inputs || inputs.length === 0) {
				return { error: 'no-inputs' }
			}

			const keyMap = buildKeyMap(inputs, keys)
			const sourceMap = buildSourceMap(inputs)

			// Validate all inputs have the same tokenId
			const tokenId = inputs[0].tokenId
			if (!inputs.every((i) => i.tokenId === tokenId)) {
				return { error: 'mixed-token-ids' }
			}

			const tokenDetails = await ctx.services.bsv21.getTokenDetails(tokenId, {
				fresh: true,
			})
			const { fee_address, fee_per_output } = tokenDetails.status

			// Spend only inputs the overlay reports valid: one invalid input in
			// the transfer would burn the valid ones alongside it.
			let statuses: Awaited<
				ReturnType<typeof ctx.services.bsv21.getOutputStatus>
			>
			try {
				statuses = await ctx.services.bsv21.getOutputStatus(
					tokenId,
					inputs.map((i) => i.outpoint),
				)
			} catch (e) {
				console.error('[sweepBsv21] overlay validation error:', e)
				return { error: 'overlay-validation-failed' }
			}
			const validSet = new Set(
				statuses.filter((s) => s.state === 'valid').map((s) => s.outpoint),
			)
			const inputsToSpend = inputs.filter((i) => validSet.has(i.outpoint))
			if (inputsToSpend.length === 0) {
				return { error: 'unvalidated-inputs' }
			}

			const totalAmount = inputsToSpend.reduce(
				(sum, i) => sum + BigInt(i.amount),
				0n,
			)
			if (totalAmount <= 0n) {
				return { error: 'no-token-amount' }
			}

			const txids = [
				...new Set(inputsToSpend.map((i) => parseOutpoint(i.outpoint).txid)),
			]
			console.log(`[sweepBsv21] Fetching BEEF for ${txids.length} transactions`)

			const firstBeef = await ctx.services.getBeefForTxid(txids[0])
			for (let i = 1; i < txids.length; i++) {
				const additionalBeef = await ctx.services.getBeefForTxid(txids[i])
				firstBeef.mergeBeef(additionalBeef)
			}

			console.log(
				`[sweepBsv21] Merged BEEF valid=${firstBeef.isValid()}, txs=${firstBeef.txs.length}`,
			)

			const inputDescriptors = inputsToSpend.map((input) => {
				const { txid, vout } = parseOutpoint(input.outpoint)
				return {
					outpoint: formatOutpoint(txid, vout),
					inputDescription: `Token input ${input.outpoint}`,
					unlockingScriptLength: 108,
					sequenceNumber: 0xffffffff,
				}
			})

			// Build outputs
			const outputs: CreateActionOutput[] = []

			// 1. Token output (1 sat) - derive key for this token
			const keyID = `${tokenId}-${Date.now()}`
			const pubKeyResult = await ctx.wallet.getPublicKey({
				protocolID: P1SAT_PROTOCOL,
				keyID,
				forSelf: true,
			})

			if (!pubKeyResult.publicKey) {
				return { error: 'failed-to-derive-key' }
			}

			const derivedAddress = PublicKey.fromString(
				pubKeyResult.publicKey,
			).toAddress(ctx.chain)
			const p2pkh = new P2PKH()
			const destinationLockingScript = p2pkh.lock(derivedAddress)
			const transferScript = BSV21.transfer(tokenId, totalAmount).lock(
				destinationLockingScript,
			)

			outputs.push({
				lockingScript: transferScript.toHex(),
				satoshis: 1,
				outputDescription: `Sweep ${totalAmount} tokens`,
				basket: BSV21_BASKET,
				tags: bsv21FilterTags({ tokenId }),
				customInstructions: buildBsv21CustomInstructions({
					token: {
						id: tokenId,
						amt: String(totalAmount),
						op: 'transfer',
						sym: tokenDetails.token.sym,
						dec: tokenDetails.token.dec ?? 0,
						icon: tokenDetails.token.icon,
					},
					protocolID: P1SAT_PROTOCOL,
					keyID,
					counterparty: 'self',
				}),
			})

			if (fee_address && fee_per_output) {
				outputs.push({
					lockingScript: p2pkh.lock(fee_address).toHex(),
					satoshis: fee_per_output,
					outputDescription: 'Overlay processing fee',
					tags: [],
				})
			}

			const beefData = firstBeef.toBinary()

			const result = await executeTrackedAction(
				ctx.wallet,
				{
					description: `Sweep ${inputsToSpend.length} token UTXO${inputsToSpend.length !== 1 ? 's' : ''}`,
					labels: [`bsv21 ${tokenId}`],
					inputBEEF: beefData,
					inputs: inputDescriptors,
					outputs,
					options: { randomizeOutputs: false },
				},
				undefined,
				beefData as number[],
				async (tx) => signLegacySweepInputs(tx, keyMap, sourceMap),
			)

			// Submit to overlay service for indexing
			if (result.tx) {
				try {
					const overlayResult = await ctx.services.overlay.submitBsv21(
						result.tx,
						tokenId,
					)
					console.log('[sweepBsv21] Overlay submission result:', overlayResult)
				} catch (overlayError) {
					console.warn('[sweepBsv21] Overlay submission failed:', overlayError)
				}
			}

			if (ctx.debug && ctx.log) {
				ctx.log({
					timestamp: new Date().toISOString(),
					action: 'sweepBsv21',
					input: {
						tokenId,
						inputCount: inputs.length,
						totalAmount: totalAmount.toString(),
					},
					txid: result.txid,
					rawtx: result.tx ? Utils.toHex(result.tx) : undefined,
					outputs: [
						{
							index: 0,
							protocolID: P1SAT_PROTOCOL,
							keyID,
							basket: BSV21_BASKET,
							satoshis: 1,
						},
					],
				})
			}

			return {
				txid: result.txid,
				beef: result.tx,
				spentOutpoints: inputsToSpend.map((i) => i.outpoint),
			}
		} catch (error) {
			console.error('[sweepBsv21]', error)
			if (ctx.debug && ctx.log) {
				ctx.log({
					timestamp: new Date().toISOString(),
					action: 'sweepBsv21',
					input: { inputCount: request.inputs?.length },
					error: error instanceof Error ? error.message : 'unknown-error',
				})
			}
			return {
				error: error instanceof Error ? error.message : 'unknown-error',
			}
		}
	},
}

/**
 * Sweep BSV-20 tokens from external inputs into the destination wallet.
 *
 * Consolidates all inputs for one ticker into a single transfer inscription.
 */
export const sweepBsv20: Action<SweepBsv20Request, SweepBsv20Response> = {
	meta: {
		name: 'sweepBsv20',
		description:
			'Sweep BSV-20 tokens from external wallet (via WIF) into the connected wallet',
		category: 'sweep',
		requiresServices: true,
		inputSchema: {
			type: 'object',
			properties: {
				inputs: { type: 'array' },
				keys: { type: 'array' },
			},
			required: ['inputs', 'keys'],
		},
	},
	async execute(ctx, request): Promise<SweepBsv20Response> {
		if (!ctx.services) return { error: 'services-required' }

		try {
			const { inputs, keys } = request
			if (!inputs || inputs.length === 0) return { error: 'no-inputs' }

			const tick = inputs[0].tick
			if (!tick) return { error: 'missing-tick' }
			if (!inputs.every((i) => i.tick === tick)) {
				return { error: 'mixed-token-ids' }
			}

			const totalAmount = inputs.reduce((sum, i) => sum + BigInt(i.amount), 0n)
			if (totalAmount <= 0n) return { error: 'no-token-amount' }

			const keyMap = buildKeyMap(inputs, keys)
			const sourceMap = buildSourceMap(inputs)

			const txids = [
				...new Set(inputs.map((i) => parseOutpoint(i.outpoint).txid)),
			]
			const firstBeef = await ctx.services.getBeefForTxid(txids[0])
			for (let i = 1; i < txids.length; i++) {
				firstBeef.mergeBeef(await ctx.services.getBeefForTxid(txids[i]))
			}

			const inputDescriptors = inputs.map((input) => {
				const { txid, vout } = parseOutpoint(input.outpoint)
				return {
					outpoint: formatOutpoint(txid, vout),
					inputDescription: `Token input ${input.outpoint}`,
					unlockingScriptLength: 108,
					sequenceNumber: 0xffffffff,
				}
			})

			const keyID = `bsv20:${tick}-${Date.now()}`
			const pubKeyResult = await ctx.wallet.getPublicKey({
				protocolID: P1SAT_PROTOCOL,
				keyID,
				forSelf: true,
			})
			if (!pubKeyResult.publicKey) return { error: 'failed-to-derive-key' }

			const derivedAddress = PublicKey.fromString(
				pubKeyResult.publicKey,
			).toAddress(ctx.chain)
			const destinationLockingScript = new P2PKH().lock(derivedAddress)
			const transferScript = BSV20.transfer(tick, totalAmount).lock(
				destinationLockingScript,
			)

			const beefData = firstBeef.toBinary()
			const result = await executeTrackedAction(
				ctx.wallet,
				{
					description: `Sweep ${inputs.length} BSV-20 UTXO${inputs.length !== 1 ? 's' : ''}`,
					labels: [`bsv20 ${tick}`],
					inputBEEF: beefData,
					inputs: inputDescriptors,
					outputs: [
						{
							lockingScript: transferScript.toHex(),
							satoshis: 1,
							outputDescription: `Sweep ${totalAmount} ${tick}`,
							basket: BSV20_BASKET,
							tags: [`bsv20:${tick}`, `amt:${totalAmount}`, `sym:${tick}`],
							customInstructions: JSON.stringify({
								protocolID: P1SAT_PROTOCOL,
								keyID,
								counterparty: 'self',
								tick,
								amt: String(totalAmount),
								op: 'transfer',
							}),
						},
					],
					options: { randomizeOutputs: false },
				},
				undefined,
				beefData as number[],
				async (tx) => signLegacySweepInputs(tx, keyMap, sourceMap),
			)

			if (ctx.debug && ctx.log) {
				ctx.log({
					timestamp: new Date().toISOString(),
					action: 'sweepBsv20',
					input: {
						tick,
						inputCount: inputs.length,
						totalAmount: totalAmount.toString(),
					},
					txid: result.txid,
					rawtx: result.tx ? Utils.toHex(result.tx) : undefined,
					outputs: [
						{
							index: 0,
							protocolID: P1SAT_PROTOCOL,
							keyID,
							basket: BSV20_BASKET,
							satoshis: 1,
						},
					],
				})
			}

			return { txid: result.txid, beef: result.tx }
		} catch (error) {
			console.error('[sweepBsv20]', error)
			if (ctx.debug && ctx.log) {
				ctx.log({
					timestamp: new Date().toISOString(),
					action: 'sweepBsv20',
					input: { inputCount: request.inputs?.length },
					error: error instanceof Error ? error.message : 'unknown-error',
				})
			}
			return {
				error: error instanceof Error ? error.message : 'unknown-error',
			}
		}
	},
}

// Deposit sweep: rotate plain BSV from DEPOSIT_BASKET into FUNDING_BASKET
export {
	sweepDeposit,
	type SweepDepositInput,
	type SweepDepositResult,
} from './sweepDeposit.js'

// Export actions array for registry
export const sweepActions = [sweepBsv, sweepOrdinals, sweepBsv21, sweepBsv20]

// Export scan module
export {
	bsv20SweepBatches,
	bsv21SweepBatches,
	groupBsv20Tokens,
	isBsv20Output,
	isBsv21Output,
	isListedOutput,
	parseBsv20Token,
	parseBsv21Amount,
	partitionListed,
	scanAddress,
	scanAddresses,
} from './scan.js'

// Export types
export type {
	Bsv20Balance,
	PrepareResult,
	ScanProgress,
	ScanResult,
	TokenBalance,
} from './types.js'

/**
 * Prepare a BSV sweep transaction for client-side signing.
 * Returns unsigned tx + reference -- client signs externally, then calls completeSweep.
 */
export async function prepareSweepBsv(
	ctx: OneSatContext,
	inputs: SweepInput[],
	amount?: number,
): Promise<import('./types.js').PrepareResult> {
	if (!ctx.services) throw new Error('Services required')
	if (!inputs.length) throw new Error('No inputs provided')

	const inputTotal = inputs.reduce((sum, i) => sum + i.satoshis, 0)
	if (amount !== undefined && amount > inputTotal)
		throw new Error('Insufficient funds')

	// Fetch BEEF for all input transactions and merge them
	const txids = [...new Set(inputs.map((i) => parseOutpoint(i.outpoint).txid))]

	const firstBeef = await ctx.services.getBeefForTxid(txids[0])
	for (let i = 1; i < txids.length; i++) {
		const additionalBeef = await ctx.services.getBeefForTxid(txids[i])
		firstBeef.mergeBeef(additionalBeef)
	}

	// Build input descriptors
	const inputDescriptors = inputs.map((input) => {
		const { txid, vout } = parseOutpoint(input.outpoint)
		return {
			outpoint: formatOutpoint(txid, vout),
			inputDescription: 'Sweep input',
			unlockingScriptLength: 108, // P2PKH unlocking script length
			sequenceNumber: 0xffffffff,
		}
	})

	// Build outputs array
	const outputs: CreateActionOutput[] = []

	// If amount specified, we need the source address for the return output.
	// Since we don't have the WIF here (client-side signing), the caller must
	// handle partial sweeps by adding a return output before calling this.
	// For prepareSweepBsv, always sweep all -- wallet creates change.

	const createResult = await createTrackedAction(ctx.wallet, {
		description: amount ? `Sweep ${amount} sats` : `Sweep ${inputTotal} sats`,
		inputBEEF: firstBeef.toBinary(),
		inputs: inputDescriptors,
		outputs,
	})

	if ('error' in createResult && createResult.error) {
		throw new Error(String(createResult.error))
	}

	if (!createResult.signableTransaction) {
		throw new Error('No signable transaction returned')
	}

	// Parse the transaction to build inputsToSign mapping
	const tx = Transaction.fromBEEF(createResult.signableTransaction.tx)

	const ourOutpoints = new Set(
		inputs.map((input) => {
			const { txid, vout } = parseOutpoint(input.outpoint)
			return formatOutpoint(txid, vout)
		}),
	)

	const inputsToSign: import('./types.js').PrepareResult['inputsToSign'] = []
	for (let idx = 0; idx < tx.inputs.length; idx++) {
		const txInput = tx.inputs[idx]
		const op = formatOutpoint(txInput.sourceTXID!, txInput.sourceOutputIndex)
		if (ourOutpoints.has(op)) {
			const matchingInput = inputs.find((i) => {
				const { txid, vout } = parseOutpoint(i.outpoint)
				return formatOutpoint(txid, vout) === op
			})
			inputsToSign.push({
				index: idx,
				outpoint: matchingInput?.outpoint ?? '',
				satoshis: matchingInput?.satoshis ?? 0,
				lockingScript: matchingInput?.lockingScript ?? '',
			})
		}
	}

	// Convert tx BEEF to hex for JSON transport
	const txHex = Utils.toHex(createResult.signableTransaction.tx)

	return {
		txHex,
		reference: createResult.signableTransaction.reference,
		inputsToSign,
	}
}

/**
 * Complete a sweep by broadcasting with signed spends.
 * Called after client-side signing with the reference from prepare.
 */
export async function completeSweep(
	ctx: OneSatContext,
	reference: string,
	spends: Record<number, { unlockingScript: string }>,
): Promise<{ txid: string; rawTx?: string }> {
	const signResult = await ctx.wallet.signAction({
		reference,
		spends,
		options: { acceptDelayedBroadcast: false },
	})

	if ('error' in signResult) {
		throw new Error(String(signResult.error))
	}

	return {
		txid: signResult.txid!,
		rawTx: signResult.tx ? Utils.toHex(signResult.tx) : undefined,
	}
}
