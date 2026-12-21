/**
 * OpNS Module
 *
 * Wallet-owned names live in OPNS_BASKET with id: tags.
 * Self-moves: id → one loadBasketOutputBeef → ordinalSeedTags + domain tags.
 * Ingress (internalizeOpns / buyOpns) stamps full tags including id:.
 */

import { NameOverlayClient, resolveHandle } from '@1sat/client'
import { Inscription, OpNS, OrdLockV2 } from '@1sat/templates'
import {
	BRC29_PROTOCOL_ID,
	buildInputAssetLabel,
	formatOrdinalOutpoint,
	IDENTITY_FIELD,
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
	OPNS_PAYOUT_SUFFIX,
	OPNS_PUBLISHED_TAG,
	OPNS_REGISTER_COUNTERPARTY,
	OPNS_REGISTER_SIG_PLACEHOLDER_LEN,
	ORDLOCK_V2_TAG,
	outpointToWire,
	PROFILE_FIELD,
	parseOutpoint,
	readAssetIdTag,
	TRANSACTION_DELIVERY_BOX,
} from '@1sat/types'
import { encodeProfile } from '@1sat/utils'
import {
	type BEEF,
	Beef,
	type CreateActionArgs,
	type CreateActionOutput,
	LockingScript,
	P2PKH,
	PublicKey,
	PushDrop,
	Transaction,
	Utils,
	type WalletCounterparty,
	type WalletOutput,
	type WalletProtocol,
} from '@bsv/sdk'
import { prepareP1SatArgs } from '../apply/index.js'
import { sendEnvelope } from '../metanet/deliver.js'
import { encodeTransactionDeliveryMime } from '../metanet/delivery.js'
import type { OrdinalTransferDelivery } from '../ordinals/index.js'
import {
	buildOrdinalTransferDelivery,
	buildOrdLockScript,
	buyOrdinal,
	deriveCancelAddressInternal,
} from '../ordinals/index.js'
import type { Action, ActionOptions, OneSatContext } from '../types.js'
import {
	executeTrackedAction,
	randomActionId,
} from '../utils/createTrackedAction.js'
import { loadBasketOutputBeef } from '../utils/loadBasketOutput.js'
import { buildOrdinalCustomInstructions } from '../utils/ordinalRemittance.js'
import { ordinalSeedTags } from '../utils/ordinalSeedTags.js'
import { ordLockCancelUnlockLength } from '../utils/ordlockCancelLength.js'
import { unlockingScriptLengthForInstructions } from '../utils/signOrdinalInput.js'
import { ensurePlaintextCi } from '../utils/walletMetadataCi.js'

const OPNS_CONTENT_TYPE = 'application/op-ns'

// ============================================================================
// Types
// ============================================================================

export interface OpnsOperationResponse {
	txid?: string
	/**
	 * Atomic BEEF (BRC-95) of the signed transaction. The SDK submits it to no
	 * name overlay; the caller submits it to the one it chooses.
	 */
	tx?: number[]
	deliveries?: OrdinalTransferDelivery[]
	/** `envelope`: a handle send, delivered to the recipient's messagebox */
	delivered?: 'envelope'
	error?: string
}

/** Wallet-owned OpNS spend: id of the basket row (bare or id: prefix). */
export interface OpnsIdInput extends ActionOptions {
	/** Tracking id of the OpNS UTXO in the OPNS basket */
	id: string
}

/** Inscription carried on the name coin after the PushDrop fields. */
export interface OpnsInscription {
	contentType: string
	content: number[] | Uint8Array
}

/**
 * The `profile` written on the name — same members as the on-chain DAG-CBOR
 * map; `avatar` is given as an outpoint and stored as its 36 bytes.
 */
export interface OpnsProfile {
	/**
	 * BRC-169 ecosystem domain the identity is reached at (e.g. `1sat.name`).
	 * Written exactly as given — not validated; fix a typo by republishing.
	 * Readers go `https://<domain>/manifest.json`.
	 */
	domain: string
	/**
	 * Presentation name (served by paymail public-profile). The OpNS name is
	 * the unique value; this is decoration.
	 */
	name?: string
	/** Origin outpoint (`txid_vout`) of an on-chain image ordinal */
	avatar?: string
}

export interface RegisterOpnsRequest extends OpnsIdInput {
	profile: OpnsProfile
	/**
	 * Optional inscription envelope appended after the PushDrop lock. ORDFS
	 * records it as a new rev of the name's origin (`/<origin>:-1`). The
	 * action does not interpret the content type.
	 */
	inscription?: OpnsInscription
	/**
	 * Further outputs (e.g. a hosting site's payment), appended after the
	 * publish output, which stays output 0. Unbasketed, as given.
	 */
	outputs?: CreateActionOutput[]
	/**
	 * Build and sign without broadcasting (`options.noSend`): the answer's
	 * `tx` is handed to the site's host, which publishes it. The caller then
	 * ends the action with `createAction({ options: { sendWith: [txid] } })`,
	 * or `abortAction({ reference: txid })` on a refusal.
	 */
	noSend?: boolean
}

export type DeregisterOpnsRequest = OpnsIdInput

export interface SellOpnsRequest extends OpnsIdInput {
	price: number
	/**
	 * Payment receive address. Default: the seller's own BRC-29 payout for
	 * this listing ({@link opnsPayoutAddress}), which `collectOpnsSales`
	 * collects. A sale paid to an address given here is not collected.
	 */
	payAddress?: string
}

/** Exactly one destination: `handle`, `counterparty` or `address`. */
export interface SendOpnsRequest extends OpnsIdInput {
	/**
	 * BRC-169 handle (`@handle@domain`): the transfer is built noSend
	 * (`p nosend expiry never`) and delivered to the handle's
	 * `transaction-delivery` box; the recipient publishes it.
	 */
	handle?: string
	/** `'self'`, or the recipient's identity key (broadcast, not delivered) */
	counterparty?: string
	/** P2PKH address (broadcast) */
	address?: string
	/** BRC-232 memo; handle sends only */
	memo?: string
}

export interface CancelOpnsListingRequest extends OpnsIdInput {}

export interface ListOpnsInput {
	tags?: string[]
	tagQueryMode?: 'all' | 'any'
	names?: string[]
	/** ids to filter (appended as id: tags) */
	ids?: string[]
	include?: 'locking scripts' | 'entire transactions'
	includeCustomInstructions?: boolean
	includeTags?: boolean
	includeLabels?: boolean
	limit?: number
	offset?: number
}

export interface ListOpnsResult {
	outputs: WalletOutput[]
	BEEF?: BEEF
	totalOutputs?: number
}

export interface InternalizeOpnsInput {
	/** AtomicBEEF (BRC-95) */
	tx: number[]
	/**
	 * Key the mint receipt is locked to. Default `[1,'opns name']`; give the
	 * old tuple for receipts already paid to an earlier address.
	 */
	protocolID?: WalletProtocol
	/** Default: the minted name */
	keyID?: string
	/** Default: self */
	counterparty?: WalletCounterparty
}

export interface InternalizeOpnsResult {
	txid?: string
	outpoint?: string
	name?: string
	id?: string
	error?: string
}

// ============================================================================
// Helpers
// ============================================================================

function findMintNameDelivery(tx: Transaction): {
	vout: number
	name: string
} | null {
	for (let i = 0; i + 2 < tx.outputs.length; i++) {
		const parent = OpNS.decode(tx.outputs[i].lockingScript)
		const child = OpNS.decode(tx.outputs[i + 1].lockingScript)
		if (!parent || !child) continue
		const name = child.domain.trim().slice(0, 64)
		if (!name) continue
		return { vout: i + 2, name }
	}
	return null
}

function nameFromOutput(out: WalletOutput): string | undefined {
	const fromTag = out.tags?.find((t) => t.startsWith('name:'))?.slice(5)
	if (fromTag) return fromTag.slice(0, 64)
	if (!out.customInstructions) return undefined
	try {
		const n = JSON.parse(out.customInstructions).name
		return typeof n === 'string' && n ? n.slice(0, 64) : undefined
	} catch {
		return undefined
	}
}

/** Load OPNS row + BEEF from wallet storage by id. */
async function loadOpnsSpend(
	ctx: OneSatContext,
	input: OpnsIdInput,
): Promise<{ output: WalletOutput; beef: number[] } | { error: string }> {
	return loadBasketOutputBeef(ctx.wallet, OPNS_BASKET, input.id)
}

/**
 * BRC-29 derivation of an OpNS listing's payout to the seller itself:
 * prefix = base64 of the listed-from outpoint as 36 bytes (the txid in
 * internal order, then the vout as 4-byte little-endian), suffix = base64 of
 * {@link OPNS_PAYOUT_SUFFIX}. Rebuilt from the listing row alone (its CI key
 * ID is the listed-from outpoint).
 */
export function opnsPayoutDerivation(outpoint: string): {
	derivationPrefix: string
	derivationSuffix: string
} {
	const { txid, vout } = parseOutpoint(outpoint)
	return {
		derivationPrefix: Utils.toBase64(Array.from(outpointToWire(txid, vout))),
		derivationSuffix: Utils.toBase64(Utils.toArray(OPNS_PAYOUT_SUFFIX, 'utf8')),
	}
}

/**
 * The seller's BRC-29 payout address for a listing of `outpoint`: the key
 * `[2,'3241645161d8']`, key ID `<prefix> <suffix>` of
 * {@link opnsPayoutDerivation}, counterparty self. A `wallet payment`
 * internalize with sender = this wallet's own identity key derives the same.
 */
export async function opnsPayoutAddress(
	ctx: OneSatContext,
	outpoint: string,
): Promise<string> {
	const { derivationPrefix, derivationSuffix } = opnsPayoutDerivation(outpoint)
	const { publicKey } = await ctx.wallet.getPublicKey({
		protocolID: BRC29_PROTOCOL_ID,
		keyID: `${derivationPrefix} ${derivationSuffix}`,
		counterparty: 'self',
		forSelf: true,
	})
	return PublicKey.fromString(publicKey).toAddress(ctx.chain)
}

/** Ordinal seed + opns domain tag; optional extras (ordlock, published, …). */
function opnsFileTags(output: WalletOutput, extra: string[] = []): string[] {
	const tags = ordinalSeedTags(output)
	if (!tags.includes('opns')) tags.unshift('opns')
	for (const e of extra) {
		if (e && !tags.includes(e)) tags.push(e)
	}
	return tags
}

// ============================================================================
// listOpns
// ============================================================================

export const listOpns: Action<ListOpnsInput, ListOpnsResult> = {
	meta: {
		name: 'listOpns',
		description:
			'List OpNS names from the wallet (metadata by default; optional BEEF)',
		category: 'opns',
		inputSchema: {
			type: 'object',
			properties: {
				tags: { type: 'array', items: { type: 'string' } },
				tagQueryMode: { type: 'string', enum: ['all', 'any'] },
				names: { type: 'array', items: { type: 'string' } },
				ids: { type: 'array', items: { type: 'string' } },
				include: {
					type: 'string',
					enum: ['locking scripts', 'entire transactions'],
				},
				includeCustomInstructions: { type: 'boolean' },
				includeTags: { type: 'boolean' },
				includeLabels: { type: 'boolean' },
				limit: { type: 'integer' },
				offset: { type: 'integer' },
			},
		},
	},
	async execute(ctx, input) {
		const tags = [...(input.tags ?? [])]
		for (const n of input.names ?? []) {
			if (n) tags.push(`name:${n}`)
		}
		for (const id of input.ids ?? []) {
			if (id) tags.push(id.startsWith('id:') ? id : `id:${id}`)
		}
		const filtering = tags.length > 0
		const result = await ctx.wallet.listOutputs({
			basket: OPNS_BASKET,
			...(filtering && {
				tags,
				tagQueryMode: input.tagQueryMode ?? 'any',
			}),
			...(input.include && { include: input.include }),
			includeCustomInstructions: input.includeCustomInstructions ?? true,
			includeTags: input.includeTags ?? true,
			...(input.includeLabels != null && {
				includeLabels: input.includeLabels,
			}),
			limit: input.limit ?? 100,
			offset: input.offset ?? 0,
		})
		return {
			outputs: result.outputs,
			BEEF: result.BEEF,
			// A decimal string only for `p <module> balance` selectors (@bsv/sdk 4).
			totalOutputs: Number(result.totalOutputs),
		}
	},
}

// ============================================================================
// internalizeOpns (ingress)
// ============================================================================

export const internalizeOpns: Action<
	InternalizeOpnsInput,
	InternalizeOpnsResult
> = {
	meta: {
		name: 'internalizeOpns',
		description:
			'Internalize a foreign-created OpNS mint (AtomicBEEF) into the OPNS basket (key default [1,"opns name"], key ID = the name, counterparty self)',
		category: 'opns',
		inputSchema: {
			type: 'object',
			properties: {
				tx: { type: 'array', items: { type: 'integer' } },
				protocolID: {
					type: 'array',
					description: 'Default [1,"opns name"]',
				},
				keyID: { type: 'string', description: 'Default: the minted name' },
				counterparty: { type: 'string', description: 'Default: self' },
			},
			required: ['tx'],
		},
	},
	async execute(ctx, input) {
		try {
			const parsed = Transaction.fromAtomicBEEF(input.tx)
			const txid = parsed.id('hex')
			const delivery = findMintNameDelivery(parsed)
			if (!delivery) return { error: 'not-an-opns-mint' }
			const { vout, name } = delivery
			const outpoint = `${txid}.${vout}`
			const actionId = randomActionId()
			const idTag = `id:${actionId}_${vout}`
			const counterparty = input.counterparty ?? 'self'
			await ctx.wallet.internalizeAction({
				tx: input.tx,
				outputs: [
					{
						outputIndex: vout,
						protocol: 'basket insertion',
						insertionRemittance: {
							basket: OPNS_BASKET,
							tags: [
								'opns',
								`type:${OPNS_CONTENT_TYPE}`,
								`origin:${formatOrdinalOutpoint(outpoint)}`,
								// OpNS keeps name: for listOutputs filter (domain key)
								`name:${name}`,
								idTag,
							],
							customInstructions: buildOrdinalCustomInstructions({
								protocolID: input.protocolID ?? OPNS_NAME_PROTOCOL,
								keyID: input.keyID ?? name,
								counterparty,
								tags: [`origin:${formatOrdinalOutpoint(outpoint)}`],
								name,
							}),
						},
					},
				],
				description: `opns name ${name}`.slice(0, 50),
			})
			return {
				txid,
				outpoint,
				name,
				id: `${actionId}_${vout}`,
			}
		} catch (err) {
			return {
				error: err instanceof Error ? err.message : String(err),
			}
		}
	},
}

// ============================================================================
// register / deregister
// ============================================================================

/**
 * Publish an OpNS name: lock the name coin in a signed PushDrop (the plain
 * template) whose fields are key/value pairs
 * `["identity", <identity key>, "profile", <dag-cbor {domain, name?, avatar?}>, <sig>]`.
 * The field codecs are in `@1sat/utils`; this action owns the layout (see
 * `docs/protocols/opns-paymail-bind.md`).
 *
 * With `inscription`, the output script is that PushDrop lock followed by a
 * standard 1-sat inscription envelope, so ORDFS serves the content as the
 * name's latest rev (`/<origin>:-1`). The action is ignorant of the content
 * type. Publishing a release or state is an `ordfs/dir` whose `"."` entry is
 * the root outpoint:
 *
 * ```ts
 * import { DIR_CONTENT_TYPE, DIR_VERSION, dirEncode } from '@1sat/actions'
 * await registerOpns.execute(ctx, {
 *   id,
 *   profile: { domain: '1sat.name' },
 *   inscription: {
 *     contentType: DIR_CONTENT_TYPE, // 'ordfs/dir'
 *     content: dirEncode({
 *       version: DIR_VERSION,
 *       entries: [{
 *         name: new TextEncoder().encode('.'),
 *         isDir: true,
 *         ref: { kind: 'outpoint', txid: rootTxid, vout: 0 },
 *       }],
 *     }),
 *   },
 * })
 * ```
 *
 * Two phases: the action emits the complete script with a zeroed signature
 * field (and the envelope already appended); `applyOpnsRegister` finds that
 * placeholder push and replaces it with the real signature. Nothing else in
 * the script changes, so the envelope simply stays where it is.
 */
export const registerOpns: Action<RegisterOpnsRequest, OpnsOperationResponse> =
	{
		meta: {
			name: 'registerOpns',
			description:
				'Bind BRC-100 identity key to an OpNS name via signed PushDrop identity + profile fields, optionally with an inscription',
			category: 'opns',
			inputSchema: {
				type: 'object',
				properties: {
					id: { type: 'string', description: 'OPNS basket tracking id' },
					profile: {
						type: 'object',
						description: 'Profile written on the name',
						properties: {
							domain: {
								type: 'string',
								description:
									'BRC-169 ecosystem domain, written as given (e.g. 1sat.name)',
							},
							name: {
								type: 'string',
								description: 'Presentation name for paymail public-profile',
							},
							avatar: {
								type: 'string',
								description:
									'Origin outpoint (txid_vout) of an on-chain image ordinal',
							},
						},
						required: ['domain'],
					},
					inscription: {
						type: 'object',
						description:
							'Optional inscription appended after the PushDrop (any content type)',
						properties: {
							contentType: { type: 'string' },
							content: { type: 'array', items: { type: 'integer' } },
						},
						required: ['contentType', 'content'],
					},
					outputs: {
						type: 'array',
						description:
							'Further outputs (e.g. the hosting site payment), after the publish output 0',
						items: { type: 'object' },
					},
					noSend: {
						type: 'boolean',
						description:
							'Sign without broadcasting; the caller hands tx to the site host, then sendWith or abortAction',
					},
				},
				required: ['id', 'profile'],
			},
		},
		async execute(ctx, input) {
			try {
				const loaded = await loadOpnsSpend(ctx, input)
				if ('error' in loaded) return loaded
				const { output, beef } = loaded
				if (!output.customInstructions) {
					return { error: 'missing-custom-instructions' }
				}

				// The published name's key: key ID = the outpoint it is spent from.
				const keyID = output.outpoint
				const { publicKey: identityKey } = await ctx.wallet.getPublicKey({
					identityKey: true,
				})
				const avatarOutpoint = input.profile?.avatar
				let avatar: number[] | undefined
				if (avatarOutpoint?.trim()) {
					const { txid, vout } = parseOutpoint(avatarOutpoint.trim())
					avatar = Array.from(outpointToWire(txid, vout))
				}
				// Key/value fields on the plain PushDrop template; this action owns
				// the layout.
				const fields = [
					Utils.toArray(IDENTITY_FIELD, 'utf8'),
					Utils.toArray(identityKey, 'hex'),
					Utils.toArray(PROFILE_FIELD, 'utf8'),
					encodeProfile({
						domain: input.profile?.domain ?? '',
						name: input.profile?.name,
						avatar,
					}),
				]
				// Complete script, signature field zeroed — apply swaps in the real
				// signature, so the size here is the size on chain.
				const pushDropLock = await new PushDrop(ctx.wallet).lock(
					[...fields, new Array(OPNS_REGISTER_SIG_PLACEHOLDER_LEN).fill(0)],
					OPNS_NAME_PROTOCOL,
					keyID,
					OPNS_REGISTER_COUNTERPARTY,
					true,
					false,
				)
				const unsealedLock = input.inscription
					? Inscription.create(
							Uint8Array.from(input.inscription.content),
							input.inscription.contentType,
							{ scriptPrefix: pushDropLock },
						).lock()
					: pushDropLock
				const name = nameFromOutput(output)
				const tags = opnsFileTags(output, [OPNS_PUBLISHED_TAG])
				const inputId = readAssetIdTag(output.tags)
				const labels = [
					...(inputId ? [buildInputAssetLabel(OPNS_BASKET, inputId)] : []),
				]

				const args: CreateActionArgs = {
					description: (name
						? `Publish OpNS ${name}`
						: 'Publish OpNS name'
					).slice(0, 50),
					inputBEEF: beef,
					labels,
					inputs: [
						{
							outpoint: output.outpoint,
							inputDescription: 'OpNS name to register',
							unlockingScriptLength: unlockingScriptLengthForInstructions(
								output.customInstructions,
							),
						},
					],
					outputs: [
						{
							lockingScript: unsealedLock.toHex(),
							satoshis: 1,
							outputDescription: 'OpNS identity bind',
							basket: OPNS_BASKET,
							tags,
							customInstructions: buildOrdinalCustomInstructions({
								protocolID: OPNS_NAME_PROTOCOL,
								keyID,
								counterparty: OPNS_REGISTER_COUNTERPARTY,
								tags,
								name,
							}),
						},
						...(input.outputs ?? []),
					],
					options: {
						randomizeOutputs: false,
						...(input.noSend && { noSend: true }),
					},
				}

				await prepareP1SatArgs(ctx, args)

				return await executeTrackedAction(
					ctx.wallet,
					args,
					input.fundingProvider,
					beef,
					undefined,
					{
						spends: inputId ? [{ basket: OPNS_BASKET, id: inputId }] : [],
						usePermissionModule:
							input.usePermissionModule ??
							input.useOneSatModule ??
							input.useModule,
						permissionScheme: 'opns',
					},
				)
			} catch (error) {
				console.error('[registerOpns]', error)
				return {
					error: error instanceof Error ? error.message : 'unknown-error',
				}
			}
		},
	}

export const deregisterOpns: Action<
	DeregisterOpnsRequest,
	OpnsOperationResponse
> = {
	meta: {
		name: 'deregisterOpns',
		description:
			'Remove identity bind from an OpNS name (self-transfer to P2PKH)',
		category: 'opns',
		inputSchema: {
			type: 'object',
			properties: {
				id: { type: 'string' },
			},
			required: ['id'],
		},
	},
	async execute(ctx, input) {
		try {
			const loaded = await loadOpnsSpend(ctx, input)
			if ('error' in loaded) return loaded
			const { output, beef } = loaded
			if (!output.customInstructions) {
				return { error: 'missing-custom-instructions' }
			}

			const outpoint = output.outpoint
			const { publicKey } = await ctx.wallet.getPublicKey({
				protocolID: OPNS_NAME_PROTOCOL,
				keyID: outpoint,
				counterparty: 'self',
				forSelf: true,
			})
			const address = PublicKey.fromString(publicKey).toAddress(ctx.chain)
			const tags = opnsFileTags(output)
			const name = nameFromOutput(output)
			const inputId = readAssetIdTag(output.tags)
			const args: CreateActionArgs = {
				description: (name
					? `Unpublish OpNS ${name}`
					: 'Unpublish OpNS name'
				).slice(0, 50),
				inputBEEF: beef,
				labels: [
					...(inputId ? [buildInputAssetLabel(OPNS_BASKET, inputId)] : []),
				],
				inputs: [
					{
						outpoint,
						inputDescription: 'OpNS name to deregister',
						unlockingScriptLength: unlockingScriptLengthForInstructions(
							output.customInstructions,
						),
					},
				],
				outputs: [
					{
						lockingScript: new P2PKH().lock(address).toHex(),
						satoshis: 1,
						outputDescription: 'OpNS name (unbound)',
						basket: OPNS_BASKET,
						tags,
						customInstructions: buildOrdinalCustomInstructions({
							protocolID: OPNS_NAME_PROTOCOL,
							keyID: outpoint,
							counterparty: 'self',
							tags,
							name,
						}),
					},
				],
				options: { randomizeOutputs: false },
			}
			await prepareP1SatArgs(ctx, args)

			return await executeTrackedAction(
				ctx.wallet,
				args,
				input.fundingProvider,
				beef,
				undefined,
				{
					spends: inputId ? [{ basket: OPNS_BASKET, id: inputId }] : [],
					usePermissionModule:
						input.usePermissionModule ??
						input.useOneSatModule ??
						input.useModule,
					permissionScheme: 'opns',
				},
			)
		} catch (error) {
			console.error('[deregisterOpns]', error)
			return {
				error: error instanceof Error ? error.message : 'unknown-error',
			}
		}
	},
}

// ============================================================================
// sell / send / cancel
// ============================================================================

export const sellOpns: Action<SellOpnsRequest, OpnsOperationResponse> = {
	meta: {
		name: 'sellOpns',
		description: 'List an OpNS name for sale',
		category: 'opns',
		inputSchema: {
			type: 'object',
			properties: {
				id: { type: 'string' },
				price: { type: 'integer' },
				payAddress: {
					type: 'string',
					description:
						"Payment address (default: the seller's BRC-29 payout for this listing, collected by collectOpnsSales)",
				},
			},
			required: ['id', 'price'],
		},
	},
	async execute(ctx, input) {
		try {
			if (input.price <= 0) return { error: 'invalid-price' }
			const loaded = await loadOpnsSpend(ctx, input)
			if ('error' in loaded) return loaded
			const { output, beef } = loaded
			if (!output.customInstructions) {
				return { error: 'missing-custom-instructions' }
			}

			const outpoint = output.outpoint
			const payAddress =
				input.payAddress ?? (await opnsPayoutAddress(ctx, outpoint))
			const cancelAddress = await deriveCancelAddressInternal(
				ctx,
				outpoint,
				OPNS_NAME_PROTOCOL,
			)
			const ordLockScript = buildOrdLockScript(
				cancelAddress,
				payAddress,
				input.price,
			)
			const lockingScript = ordLockScript.toHex()

			// Read the price back out of the script we just built, so the tag
			// can never drift from what the chain will actually enforce.
			const encoded = OrdLockV2.decode(ordLockScript)
			if (!encoded) {
				throw new Error('sellOpns: built OrdLock v2 script failed to decode')
			}
			const tags = opnsFileTags(output, [
				ORDLOCK_V2_TAG,
				`price:${encoded.price}`,
			])
			const name = nameFromOutput(output)
			const inputId = readAssetIdTag(output.tags)
			const args: CreateActionArgs = {
				description: `List OpNS for ${input.price} sats`.slice(0, 50),
				inputBEEF: beef,
				labels: [
					...(inputId ? [buildInputAssetLabel(OPNS_BASKET, inputId)] : []),
				],
				inputs: [
					{
						outpoint,
						inputDescription: 'OpNS name to list',
						unlockingScriptLength: unlockingScriptLengthForInstructions(
							output.customInstructions,
						),
					},
				],
				outputs: [
					{
						lockingScript,
						satoshis: 1,
						outputDescription: `List OpNS for ${input.price} sats`,
						basket: OPNS_BASKET,
						tags,
						customInstructions: buildOrdinalCustomInstructions({
							protocolID: OPNS_NAME_PROTOCOL,
							keyID: outpoint,
							counterparty: 'self',
							tags,
							name,
						}),
					},
				],
				options: { randomizeOutputs: false },
			}
			await prepareP1SatArgs(ctx, args)

			return await executeTrackedAction(
				ctx.wallet,
				args,
				input.fundingProvider,
				beef,
				undefined,
				{
					spends: inputId ? [{ basket: OPNS_BASKET, id: inputId }] : [],
					usePermissionModule:
						input.usePermissionModule ??
						input.useOneSatModule ??
						input.useModule,
					permissionScheme: 'opns',
				},
			)
		} catch (error) {
			console.error('[sellOpns]', error)
			return {
				error: error instanceof Error ? error.message : 'unknown-error',
			}
		}
	},
}

/** BRC-177 label of a handle send: the receiver publishes, never reclaimed. */
const OPNS_HANDLE_SEND_LABEL = 'p nosend expiry never'

/**
 * The tags that carry over with a name, sent as the annotation of its
 * delivery entry: the carried ordinal tags, `opns`, and `name:`. Never `id:`.
 * The receiver files what its name overlay answers, not these.
 */
function opnsCarriedTags(output: WalletOutput, name?: string): string[] {
	const tags = opnsFileTags(output)
	if (name && !tags.includes(`name:${name}`)) tags.push(`name:${name}`)
	return tags
}

/**
 * Transfer an OpNS name. Exactly one destination:
 *
 * - `handle` (BRC-169): the output is locked to the recipient's key under
 *   `[1,'opns name']`, key ID = the outpoint the name is spent from,
 *   counterparty = the recipient. The transfer is built `noSend` with the
 *   BRC-177 label `p nosend expiry never` and delivered as a BRC-232 body to
 *   the recipient's `transaction-delivery` box (one `basket insertion` into
 *   `opns`, `customInstructions` empty, the carried tags as an annotation,
 *   `lifecycles: []`). The recipient publishes it. On a failed delivery the
 *   answer carries the error with `txid` and `tx`.
 * - `counterparty` an identity key: the same key, broadcast by the wallet,
 *   not delivered; `deliveries` describes it.
 * - `counterparty: 'self'`: re-filed in `opns`.
 * - `address`: a P2PKH output to the address.
 */
export const sendOpns: Action<SendOpnsRequest, OpnsOperationResponse> = {
	meta: {
		name: 'sendOpns',
		description:
			'Transfer an OpNS name: to a BRC-169 handle (noSend, delivered to its transaction-delivery box; the recipient publishes), an identity key, an address, or self',
		category: 'opns',
		inputSchema: {
			type: 'object',
			properties: {
				id: { type: 'string' },
				handle: {
					type: 'string',
					description:
						'BRC-169 handle (@handle@domain): delivered, not broadcast',
				},
				counterparty: {
					type: 'string',
					description: "'self' or the recipient's identity key",
				},
				address: { type: 'string' },
				memo: {
					type: 'string',
					description: 'BRC-232 memo (handle sends only)',
				},
			},
			required: ['id'],
		},
	},
	async execute(ctx, input) {
		try {
			const destinations = [input.handle, input.counterparty, input.address]
			if (destinations.filter(Boolean).length !== 1) {
				return { error: 'must-provide-exactly-one-destination' }
			}
			const loaded = await loadOpnsSpend(ctx, input)
			if ('error' in loaded) return loaded
			const { output, beef } = loaded
			if (!output.customInstructions) {
				return { error: 'missing-custom-instructions' }
			}

			const outpoint = output.outpoint
			const inputId = readAssetIdTag(output.tags)
			const name = nameFromOutput(output)
			const tags = opnsFileTags(output)
			const nameInput = {
				outpoint,
				inputDescription: 'OpNS name to transfer',
				unlockingScriptLength: unlockingScriptLengthForInstructions(
					output.customInstructions,
				),
			}
			const inputLabels = inputId
				? [buildInputAssetLabel(OPNS_BASKET, inputId)]
				: []
			const trackedOptions = {
				spends: inputId ? [{ basket: OPNS_BASKET, id: inputId }] : [],
				usePermissionModule:
					input.usePermissionModule ?? input.useOneSatModule ?? input.useModule,
				permissionScheme: 'opns' as const,
			}
			const recipientKey = async (counterparty: string) => {
				const isSelf = counterparty === 'self'
				const { publicKey } = await ctx.wallet.getPublicKey({
					protocolID: OPNS_NAME_PROTOCOL,
					keyID: outpoint,
					counterparty,
					forSelf: isSelf,
				})
				return PublicKey.fromString(publicKey).toAddress(ctx.chain)
			}

			if (input.handle) {
				const resolution = await resolveHandle(input.handle)
				const handle = `@${resolution.handle}${resolution.tag ? `+${resolution.tag}` : ''}@${resolution.domain}`
				const recipientAddress = await recipientKey(resolution.identityKey)
				const { publicKey: senderIdentityKey } = await ctx.wallet.getPublicKey({
					identityKey: true,
				})
				const carried = opnsCarriedTags(output, name)
				// The delivery body, checked (memo bound) before the transfer
				// exists, so a bad memo leaves no noSend action behind.
				const deliveryMime = (txid: number[], txBeef: number[]) =>
					Array.from(
						encodeTransactionDeliveryMime({
							version: 1,
							txid: Uint8Array.from(txid),
							beef: Uint8Array.from(txBeef),
							outputs: [
								{
									outputIndex: 0,
									protocol: 'basket insertion',
									insertionRemittance: {
										basket: OPNS_BASKET,
										customInstructions: '',
										tags: carried,
									},
								},
							],
							// No code fetches the wallet's BRC-177 statements yet.
							lifecycles: [],
							...(input.memo !== undefined && { memo: input.memo }),
						}),
					)
				deliveryMime(new Array(32).fill(0), [])

				const args: CreateActionArgs = {
					description: (name
						? `Send OpNS ${name} to ${handle}`
						: `Send OpNS name to ${handle}`
					).slice(0, 50),
					inputBEEF: beef,
					labels: [...inputLabels, OPNS_HANDLE_SEND_LABEL],
					inputs: [nameInput],
					outputs: [
						{
							lockingScript: new P2PKH().lock(recipientAddress).toHex(),
							satoshis: 1,
							outputDescription: 'OpNS transfer',
							tags: [],
						},
					],
					options: { randomizeOutputs: false, noSend: true },
				}
				await prepareP1SatArgs(ctx, args)
				const result = await executeTrackedAction(
					ctx.wallet,
					args,
					input.fundingProvider,
					beef,
					undefined,
					trackedOptions,
				)
				if (result.error) return result
				if (!result.txid || !result.tx) return { error: 'no-transaction' }
				const { txid, tx } = result
				try {
					await sendEnvelope(ctx.wallet, resolution, {
						senderIdentityKey,
						plaintext: deliveryMime(
							Utils.toArray(txid, 'hex'),
							Beef.fromBinary(tx).toBinary(),
						),
						payment: null,
						messageBox: TRANSACTION_DELIVERY_BOX,
					})
					return { txid, tx, delivered: 'envelope' }
				} catch (error) {
					// The transfer exists as a noSend action: return it so the
					// caller can retry delivery or abortAction it.
					return {
						txid,
						tx,
						error: `delivery-failed: ${error instanceof Error ? error.message : String(error)}`,
					}
				}
			}

			const isSelf = input.counterparty === 'self'
			const recipientAddress = input.counterparty
				? await recipientKey(input.counterparty)
				: (input.address as string)
			const senderIdentityKey =
				input.counterparty && !isSelf
					? (await ctx.wallet.getPublicKey({ identityKey: true })).publicKey
					: undefined
			const delivery = senderIdentityKey
				? buildOrdinalTransferDelivery(
						output,
						input.counterparty,
						senderIdentityKey,
						0,
						OPNS_NAME_PROTOCOL,
					)
				: undefined

			const args: CreateActionArgs = {
				description: (name
					? `Transfer OpNS ${name}`
					: 'Transfer OpNS name'
				).slice(0, 50),
				inputBEEF: beef,
				labels: inputLabels,
				inputs: [nameInput],
				outputs: [
					isSelf
						? {
								lockingScript: new P2PKH().lock(recipientAddress).toHex(),
								satoshis: 1,
								outputDescription: 'OpNS self-transfer',
								basket: OPNS_BASKET,
								tags,
								customInstructions: buildOrdinalCustomInstructions({
									protocolID: OPNS_NAME_PROTOCOL,
									keyID: outpoint,
									counterparty: 'self',
									tags,
									name,
								}),
							}
						: {
								lockingScript: new P2PKH().lock(recipientAddress).toHex(),
								satoshis: 1,
								outputDescription: 'OpNS transfer',
								tags: [],
							},
				],
				options: { randomizeOutputs: false },
			}
			await prepareP1SatArgs(ctx, args)

			const result = await executeTrackedAction(
				ctx.wallet,
				args,
				input.fundingProvider,
				beef,
				undefined,
				trackedOptions,
			)
			return {
				...result,
				...(delivery ? { deliveries: [delivery] } : {}),
			}
		} catch (error) {
			console.error('[sendOpns]', error)
			return {
				error: error instanceof Error ? error.message : 'unknown-error',
			}
		}
	},
}

export const cancelOpnsListing: Action<
	CancelOpnsListingRequest,
	OpnsOperationResponse
> = {
	meta: {
		name: 'cancelOpnsListing',
		description: 'Cancel an OpNS name listing back into the OPNS basket',
		category: 'opns',
		inputSchema: {
			type: 'object',
			properties: {
				id: { type: 'string' },
			},
			required: ['id'],
		},
	},
	async execute(ctx, input) {
		try {
			const loaded = await loadOpnsSpend(ctx, input)
			if ('error' in loaded) return loaded
			const { output: listing, beef: inputBEEF } = loaded
			const outpoint = listing.outpoint
			if (!listing.customInstructions) {
				return { error: 'missing-custom-instructions' }
			}

			const newKeyID = outpoint
			const cancelAddress = await deriveCancelAddressInternal(
				ctx,
				newKeyID,
				OPNS_NAME_PROTOCOL,
			)
			const tags = opnsFileTags(listing)
			const name = nameFromOutput(listing)
			const inputId = readAssetIdTag(listing.tags)

			const args: CreateActionArgs = {
				description: (name
					? `Cancel OpNS listing ${name}`
					: 'Cancel OpNS listing'
				).slice(0, 50),
				inputBEEF,
				labels: [
					...(inputId ? [buildInputAssetLabel(OPNS_BASKET, inputId)] : []),
				],
				inputs: [
					{
						outpoint,
						inputDescription: 'Listed OpNS name',
						unlockingScriptLength: ordLockCancelUnlockLength(
							inputBEEF,
							outpoint,
						),
					},
				],
				outputs: [
					{
						lockingScript: new P2PKH().lock(cancelAddress).toHex(),
						satoshis: 1,
						outputDescription: 'Cancelled OpNS listing',
						basket: OPNS_BASKET,
						tags,
						customInstructions: buildOrdinalCustomInstructions({
							protocolID: OPNS_NAME_PROTOCOL,
							keyID: newKeyID,
							counterparty: 'self',
							tags,
							name,
						}),
					},
				],
				options: { randomizeOutputs: false },
			}
			await prepareP1SatArgs(ctx, args)

			return await executeTrackedAction(
				ctx.wallet,
				args,
				input.fundingProvider,
				inputBEEF,
				undefined,
				{
					spends: inputId ? [{ basket: OPNS_BASKET, id: inputId }] : [],
					usePermissionModule:
						input.usePermissionModule ??
						input.useOneSatModule ??
						input.useModule,
					permissionScheme: 'opns',
				},
			)
		} catch (error) {
			console.error('[cancelOpnsListing]', error)
			return {
				error: error instanceof Error ? error.message : 'unknown-error',
			}
		}
	},
}

export interface BuyOpnsRequest extends ActionOptions {
	outpoint: string
	/** BEEF for the listing tx; else services fetch */
	inputBEEF?: number[]
	name?: string
	origin?: string
	marketplaceAddress?: string
	marketplaceRate?: number
}

/**
 * Buy an OpNS listing and file into the OPNS basket with full tags.
 */
export const buyOpns: Action<BuyOpnsRequest, OpnsOperationResponse> = {
	meta: {
		name: 'buyOpns',
		description: 'Purchase an OpNS name listing into the OPNS basket',
		category: 'opns',
		requiresServices: true,
		inputSchema: {
			type: 'object',
			properties: {
				outpoint: { type: 'string' },
				inputBEEF: { type: 'array', items: { type: 'integer' } },
				name: { type: 'string' },
				origin: { type: 'string' },
				marketplaceAddress: { type: 'string' },
				marketplaceRate: { type: 'number' },
			},
			required: ['outpoint'],
		},
	},
	async execute(ctx, input) {
		// Hints pass straight through — undefined when the caller has none.
		// `resolveOrdinalTags` resolves origin from ORDFS and, for op-ns content,
		// reads the name from the origin's inscription.
		return buyOrdinal.execute(ctx, {
			outpoint: input.outpoint,
			inputBEEF: input.inputBEEF,
			marketplaceAddress: input.marketplaceAddress,
			marketplaceRate: input.marketplaceRate,
			name: input.name?.slice(0, 64),
			origin: input.origin,
			contentType: OPNS_CONTENT_TYPE,
			fundingProvider: input.fundingProvider,
			basket: OPNS_BASKET,
			tags: ['opns'],
			protocolID: OPNS_NAME_PROTOCOL,
		})
	},
}

// ============================================================================
// collectOpnsSales
// ============================================================================

export interface CollectOpnsSalesInput {
	/** Root URL of the OpNS name instance to ask (e.g. `https://1sat.name`) */
	opnsOverlay: string
}

export interface CollectOpnsSalesResult {
	/** Sales taken in: the listing outpoint, the purchase, the payout */
	collected: Array<{
		outpoint: string
		txid: string
		satoshis: number
		name?: string
	}>
	/** Listings spent by a cancel this storage does not hold; nothing changed */
	cancelled: Array<{ outpoint: string; txid: string }>
	/** Listing rows not asked about or not collected, and why */
	skipped: Array<{ outpoint: string; reason: string }>
	/** The overlay query failed; nothing was internalized */
	error?: string
}

function sameProtocol(a: unknown, b: readonly [number, string]): boolean {
	return Array.isArray(a) && a[0] === b[0] && a[1] === b[1]
}

/**
 * Collect sold OpNS listings. Lists this wallet's spendable listing rows
 * (basket `opns`, tag `ordlock2`) whose CI is under `[1,'opns name']` and
 * whose script pays the BRC-29 payout derived from the listed-from outpoint
 * (the CI key ID); listings paid to a `payAddress`, or older listings, are
 * skipped. Asks the name overlay ONCE (`ls_opns` `spender`) which of them
 * were spent. A purchase (OrdLock v2 purchase unlock) is taken in with one
 * `internalizeAction` `wallet payment` of the payout at the spending input's
 * index, sender = this wallet's own identity key; the same call marks the
 * listing row spent. A cancel changes nothing and is reported.
 *
 * Called by the site's page when the user opens it, or by the CLI; not by a
 * poller.
 */
export const collectOpnsSales: Action<
	CollectOpnsSalesInput,
	CollectOpnsSalesResult
> = {
	meta: {
		name: 'collectOpnsSales',
		description:
			'Collect sold OpNS listings: one bulk ls_opns spender query to the name overlay, then each purchase payout is internalized as a BRC-29 wallet payment',
		category: 'opns',
		inputSchema: {
			type: 'object',
			properties: {
				opnsOverlay: {
					type: 'string',
					description:
						'Root URL of the OpNS name instance (e.g. https://1sat.name)',
				},
			},
			required: ['opnsOverlay'],
		},
	},
	async execute(ctx, input) {
		const result: CollectOpnsSalesResult = {
			collected: [],
			cancelled: [],
			skipped: [],
		}

		// 1. Every spendable listing row (listOutputs pages; read them all).
		const rows: WalletOutput[] = []
		for (;;) {
			const page = await ctx.wallet.listOutputs({
				basket: OPNS_BASKET,
				tags: [ORDLOCK_V2_TAG],
				tagQueryMode: 'all',
				include: 'locking scripts',
				includeTags: true,
				includeCustomInstructions: true,
				limit: 1000,
				offset: rows.length,
			})
			rows.push(...page.outputs)
			if (
				page.outputs.length === 0 ||
				rows.length >= Number(page.totalOutputs)
			) {
				break
			}
		}

		// 2. The rows this action can collect: name protocol, derived payout.
		const listings = new Map<string, { listedFrom: string; name?: string }>()
		for (const row of rows) {
			let ci: { protocolID?: unknown; keyID?: unknown; name?: unknown }
			try {
				const plain = await ensurePlaintextCi(
					ctx.wallet,
					row.customInstructions,
				)
				ci = JSON.parse(plain ?? '')
			} catch {
				result.skipped.push({
					outpoint: row.outpoint,
					reason: 'customInstructions cannot be read',
				})
				continue
			}
			if (
				!sameProtocol(ci.protocolID, OPNS_NAME_PROTOCOL) ||
				typeof ci.keyID !== 'string'
			) {
				result.skipped.push({
					outpoint: row.outpoint,
					reason: 'not a listing under the OpNS name protocol',
				})
				continue
			}
			const listedFrom = ci.keyID
			let payout: string | undefined
			try {
				payout = OrdLockV2.payoutOutput(
					LockingScript.fromHex(row.lockingScript ?? ''),
				).lockingScript.toHex()
			} catch {
				payout = undefined
			}
			const expected = new P2PKH()
				.lock(await opnsPayoutAddress(ctx, listedFrom))
				.toHex()
			if (payout !== expected) {
				result.skipped.push({
					outpoint: row.outpoint,
					reason: 'the listing does not pay the derived payout',
				})
				continue
			}
			listings.set(row.outpoint, {
				listedFrom,
				name: typeof ci.name === 'string' ? ci.name : nameFromOutput(row),
			})
		}
		if (listings.size === 0) return result

		// 3. One bulk spender query.
		let spenders: Awaited<ReturnType<NameOverlayClient['spenders']>>['spenders']
		try {
			;({ spenders } = await new NameOverlayClient(input.opnsOverlay).spenders([
				...listings.keys(),
			]))
		} catch (error) {
			return {
				...result,
				error: error instanceof Error ? error.message : String(error),
			}
		}

		// 4. Purchase or cancel, then take the payout in.
		const { publicKey: identityKey } = await ctx.wallet.getPublicKey({
			identityKey: true,
		})
		for (const [outpoint, spender] of spenders) {
			const listing = listings.get(outpoint)
			if (!listing) continue
			try {
				const beef = Beef.fromBinary(spender.beef)
				const tx = beef.txs[beef.txs.length - 1]?.tx
				const unlock = tx?.inputs[spender.outputIndex]?.unlockingScript
				if (!tx || !unlock) {
					result.skipped.push({ outpoint, reason: 'spender has no such input' })
					continue
				}
				if (OrdLockV2.isCancel(unlock)) {
					result.cancelled.push({ outpoint, txid: spender.txid })
					continue
				}
				if (!OrdLockV2.isPurchase(unlock)) {
					result.skipped.push({
						outpoint,
						reason: 'spent by neither a purchase nor a cancel',
					})
					continue
				}
				const { derivationPrefix, derivationSuffix } = opnsPayoutDerivation(
					listing.listedFrom,
				)
				await ctx.wallet.internalizeAction({
					tx: beef.toBinaryAtomic(spender.txid),
					outputs: [
						{
							outputIndex: spender.outputIndex,
							protocol: 'wallet payment',
							paymentRemittance: {
								derivationPrefix,
								derivationSuffix,
								senderIdentityKey: identityKey,
							},
						},
					],
					description: (listing.name
						? `OpNS sale ${listing.name}`
						: 'OpNS sale'
					).slice(0, 50),
				})
				result.collected.push({
					outpoint,
					txid: spender.txid,
					satoshis: tx.outputs[spender.outputIndex]?.satoshis ?? 0,
					...(listing.name && { name: listing.name }),
				})
			} catch (error) {
				result.skipped.push({
					outpoint,
					reason: error instanceof Error ? error.message : String(error),
				})
			}
		}
		return result
	},
}

export const opnsActions = [
	listOpns,
	internalizeOpns,
	registerOpns,
	deregisterOpns,
	sellOpns,
	sendOpns,
	cancelOpnsListing,
	buyOpns,
	collectOpnsSales,
]
