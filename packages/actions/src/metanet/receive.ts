/**
 * Collect the wallet's `transaction-delivery` box: BRC-232 transaction
 * deliveries (1Color tokens, BRC-29 outputs) and BRC-169 payments to a
 * handle.
 *
 * For each message listed (BRC-231 over BRC-104) the shared inbox steps
 * decode the §7.3 DAG-CBOR envelope, verify its §7.2 signature against
 * `sender.identityKey`, decrypt the BRC-78 `content`, check `contentHash`
 * and parse the MIME entity (see `processInbox`). Then:
 *
 * - `payment` set (BRC-169 §6.1): internalize its Atomic BEEF as a BRC-29
 *   `wallet payment` of output 0, remittance `{ derivationPrefix,
 *   derivationSuffix, senderIdentityKey: sender.identityKey }`, label
 *   `metanet payment`, the memo in the description when `content` is
 *   `text/plain`;
 * - `payment` null and `content` a BRC-232 delivery (`contentHash`
 *   required): decode the body strictly. `wallet payment` entries map to
 *   BRC-100 `paymentRemittance`. A `basket insertion` entry must name a
 *   `p color` basket with BRC-207 receipt instructions; its transaction is
 *   first submitted to the asset's topic `tm_color_<assetId>` at the
 *   asset's overlay (`overlayFor(assetId)`, else `overlay`) (BRC-22), and
 *   the STEAK must admit the received output. A `basket insertion` into
 *   `opns` is an OpNS name, taken in from the name overlay `opnsOverlay`
 *   (an instance root): the input the name's satoshi comes from is found
 *   (BRC-159), the overlay's outpoint route (`GET <root>/opns/output/
 *   <outpoint>`) must name it, the output must hold 1 satoshi and pay this
 *   wallet's key `[1,'opns name']` (key ID = that outpoint, counterparty =
 *   the sender), and `tm_opns` (`<root>/overlay/submit`) must admit it (a
 *   transaction the overlay already holds, as a sender leaves it, is
 *   answered the same). One `ls_opns` `spender` lookup then asks for the
 *   transaction's proof: with it, the overlay's proven BEEF is what is
 *   internalized; without it, the delivered one. The name is filed with the
 *   name and origin the overlay answered; the entry's own
 *   customInstructions and tags are not read. Then one `internalizeAction`
 *   with every other entry copied verbatim.
 *
 * A message is internalized whole or not at all, and acknowledged only after
 * its internalize succeeds. Anything else (a JSON envelope, a bad signature
 * or hash, an unsupported entry or basket, an output the overlay does not
 * admit, a message with nothing to internalize) is left unacknowledged and
 * reported.
 */

import { NameOverlayClient, OverlayClient } from '@1sat/client'
import {
	BRC29_PROTOCOL_ID,
	OPNS_BASKET,
	OPNS_NAME_PROTOCOL,
	TRANSACTION_DELIVERY_BOX,
	formatOrdinalOutpoint,
} from '@1sat/types'
import { TRANSACTION_CBOR_CONTENT_TYPE, mediaType } from '@1sat/utils'
import { oneSatSourceInput } from '@1sat/wallet'
import { colorTopic } from '@bsv/color-permission-module'
import {
	Beef,
	type InternalizeOutput,
	P2PKH,
	PublicKey,
	type Transaction,
	Utils,
	type WalletInterface,
} from '@bsv/sdk'
import { checkColorReceipt } from '../1color/receipt.js'
import { OPNS_TOPIC, submitName } from '../opns/submit.js'
import type { Action } from '../types.js'
import { randomActionId } from '../utils/createTrackedAction.js'
import { buildOrdinalCustomInstructions } from '../utils/ordinalRemittance.js'
import {
	decodeTransactionDelivery,
	transactionDeliveryBody,
} from './delivery.js'
import type { EnvelopePayment } from './envelope.js'
import { type InboxSkip, InboxSkipError, processInbox } from './inbox.js'

/** Label on internalized handle payments */
export const METANET_PAYMENT_LABEL = 'metanet payment'

export interface SyncTransactionInboxInput {
	/** MessageBox server URL (default: "https://messagebox.1sat.app") */
	messageboxUrl?: string
	/**
	 * Base URL of the BRC-22 overlay that 1Color receipts are submitted to
	 * (`<overlay>/submit`, topic `tm_color_<assetId>`) before they are
	 * internalized, for every asset. No default: without it (and without
	 * `overlayFor`), a message with a `p color` entry is left unacknowledged
	 * with reason `overlay-required`; everything else is processed.
	 */
	overlay?: string
	/**
	 * The overlay base URL for one asset (`<txid>_<vout>`), resolved per
	 * asset received. Wins over `overlay` when both are given. Resolving to
	 * undefined leaves the message unacknowledged with reason
	 * `overlay-required`; a thrown error leaves it with the error's message.
	 */
	overlayFor?: OverlayFor
	/**
	 * Root URL of the OpNS name instance (e.g. `https://1sat.name`) that
	 * received names are checked with (`/opns/output/<outpoint>`) and
	 * submitted to (`/overlay/submit`, topic `tm_opns`) before they are
	 * internalized. No default: without it, a message with an `opns` entry
	 * is left unacknowledged with reason `overlay-required`.
	 */
	opnsOverlay?: string
}

/** Resolves the BRC-22 overlay base URL for a 1Color asset id. */
export type OverlayFor = (assetId: string) => Promise<string | undefined>

/** A message internalized and acknowledged. */
export interface TransactionInboxReceipt {
	messageId: string
	txid: string
	/** Sender identity key, hex */
	sender: string
	/** `payment.satoshis` as the envelope states it (handle payments only) */
	satoshis?: number
	/** The `text/plain` content (handle payments only) */
	memo?: string
	/** 1Color assets received (`<txid>_<vout>`), BRC-232 deliveries only */
	assetIds: string[]
	/** OpNS names received, as the name overlay named them */
	names?: string[]
	/**
	 * The delivery's names were already taken in (held in `opns` at these
	 * outpoints): nothing was filed again; the copy is acknowledged.
	 */
	alreadyHeld?: true
}

export interface SyncTransactionInboxResult {
	received: TransactionInboxReceipt[]
	/** Messages left unacknowledged */
	skipped: InboxSkip[]
	error?: string
}

const BRC29_PROTOCOL = BRC29_PROTOCOL_ID[1]
const COMPRESSED_KEY = /^0[23][0-9a-f]{64}$/
const OPNS_CONTENT_TYPE = 'application/op-ns'

/** Where a received name entry is filed, once the overlay has named it. */
interface NameReceipt {
	outputIndex: number
	spent: string
	name: string
	origin: string
}

/**
 * The outpoint a name output's satoshi comes from (BRC-159), with the input
 * values read from the source transactions in the BEEF.
 */
export function nameSourceOutpoint(
	beef: Beef,
	subject: Transaction,
	outputIndex: number,
): string {
	const inputSatoshis = subject.inputs.map((input, i) => {
		const sourceTxid = input.sourceTXID ?? input.sourceTransaction?.id('hex')
		const source =
			input.sourceTransaction ??
			(sourceTxid ? beef.findTxid(sourceTxid)?.tx : undefined)
		const out = source?.outputs[input.sourceOutputIndex]
		if (!out)
			throw new InboxSkipError(`source of input ${i} is not in the beef`)
		return out.satoshis ?? 0
	})
	const vin = oneSatSourceInput(
		inputSatoshis,
		subject.outputs.map((o) => o.satoshis ?? 0),
		outputIndex,
	)
	if (vin === undefined) {
		throw new InboxSkipError(`output ${outputIndex}: no name input`)
	}
	const input = subject.inputs[vin]
	const sourceTxid = input.sourceTXID ?? input.sourceTransaction?.id('hex')
	return `${sourceTxid}.${input.sourceOutputIndex}`
}

/**
 * Check one received name entry, in order: the input the name comes from,
 * the overlay's outpoint route, 1 satoshi, and the derived key.
 */
async function checkNameEntry(
	wallet: Pick<WalletInterface, 'getPublicKey'>,
	names: NameOverlayClient,
	beef: Beef,
	subject: Transaction,
	outputIndex: number,
	sender: string,
): Promise<NameReceipt> {
	const spent = nameSourceOutpoint(beef, subject, outputIndex)
	const at = await names.nameAt(spent)
	if (!at) throw new InboxSkipError(`not a name at ${spent}`)
	const output = subject.outputs[outputIndex]
	if (output.satoshis !== 1) {
		throw new InboxSkipError(`output ${outputIndex} is not 1 satoshi`)
	}
	const { publicKey } = await wallet.getPublicKey({
		protocolID: OPNS_NAME_PROTOCOL,
		keyID: spent,
		counterparty: sender,
		forSelf: true,
	})
	const expected = new P2PKH().lock(PublicKey.fromString(publicKey).toHash())
	if (output.lockingScript.toHex() !== expected.toHex()) {
		throw new InboxSkipError(
			`output ${outputIndex} does not pay this wallet's name key`,
		)
	}
	return { outputIndex, spent, name: at.name, origin: at.origin }
}

/**
 * The delivered transaction with its proof, when the name overlay holds one:
 * one `ls_opns` `spender` lookup of the outpoint the name was spent from. The
 * wallet then stores it as proven and broadcasts nothing. Undefined when the
 * answer proves nothing, or the lookup fails: the delivered BEEF is taken.
 */
async function provenTransfer(
	names: NameOverlayClient,
	spent: string,
	txid: string,
): Promise<Beef | undefined> {
	try {
		const { spenders } = await names.spenders([spent])
		const spender = spenders.get(spent)
		if (spender?.txid !== txid) return undefined
		const held = Beef.fromBinary(spender.beef)
		return held.findBump(txid) ? held : undefined
	} catch {
		return undefined
	}
}

/** Internalize a §7.3 `payment` as a BRC-29 wallet payment of output 0. */
async function internalizeEnvelopePayment(
	wallet: Pick<WalletInterface, 'internalizeAction'>,
	payment: EnvelopePayment,
	sender: string,
	memo: string | undefined,
): Promise<string> {
	if (
		!(payment.protocol instanceof Uint8Array) ||
		Utils.toUTF8(Array.from(payment.protocol)) !== BRC29_PROTOCOL
	) {
		throw new InboxSkipError('payment protocol is not BRC-29')
	}
	if (
		!(payment.derivationPrefix instanceof Uint8Array) ||
		!(payment.derivationSuffix instanceof Uint8Array) ||
		!(payment.beef instanceof Uint8Array)
	) {
		throw new InboxSkipError('malformed payment')
	}
	const beef = Beef.fromBinary(Array.from(payment.beef))
	const txid = beef.atomicTxid ?? beef.txs[beef.txs.length - 1]?.tx?.id('hex')
	if (!txid) throw new InboxSkipError('payment beef has no transaction')
	await wallet.internalizeAction({
		tx: beef.toBinaryAtomic(txid),
		outputs: [
			{
				outputIndex: 0,
				protocol: 'wallet payment',
				paymentRemittance: {
					derivationPrefix: Utils.toBase64(
						Array.from(payment.derivationPrefix),
					),
					derivationSuffix: Utils.toBase64(
						Array.from(payment.derivationSuffix),
					),
					senderIdentityKey: sender,
				},
			},
		],
		labels: [METANET_PAYMENT_LABEL],
		description: (memo ? `Metanet payment: ${memo}` : 'Metanet payment').slice(
			0,
			50,
		),
	})
	return txid
}

/**
 * Whether every received name output (`<txid>.<outputIndex>`) is already
 * held in `opns`, read by its `name:` tag.
 */
async function namesHeld(
	wallet: Pick<WalletInterface, 'listOutputs'>,
	txid: string,
	names: NameReceipt[],
): Promise<boolean> {
	for (const { name, outputIndex } of names) {
		const outpoint = `${txid}.${outputIndex}`
		let held = false
		for (let offset = 0; !held; ) {
			const page = await wallet.listOutputs({
				basket: OPNS_BASKET,
				tags: [`name:${name}`],
				tagQueryMode: 'all',
				limit: 1000,
				offset,
			})
			held = page.outputs.some((o) => o.outpoint === outpoint)
			offset += page.outputs.length
			if (page.outputs.length === 0 || offset >= page.totalOutputs) break
		}
		if (!held) return false
	}
	return true
}

/**
 * Internalize one BRC-232 delivery body, whole or not at all: map its
 * entries, submit each 1Color asset's transaction to `tm_color_<assetId>` at
 * that asset's overlay and require admission of the received outputs, check
 * and submit each OpNS name to `tm_opns` at the name instance
 * (`opns.overlay`) and ask it for the transaction's proof, then one
 * `internalizeAction`. `overlay` is one base URL for every asset, or a
 * resolver called once per asset. `opns.sender` is the envelope's sender, the
 * counterparty of a received name's key.
 *
 * @throws when the body is malformed, names an unsupported entry or basket,
 * an overlay does not admit or name a received output, or the wallet
 * refuses it
 */
export async function internalizeTransactionDelivery(
	wallet: Pick<
		WalletInterface,
		'internalizeAction' | 'getPublicKey' | 'listOutputs'
	>,
	overlay: string | OverlayFor | undefined,
	body: Uint8Array,
	opns?: { sender: string; overlay?: string },
): Promise<{
	txid: string
	assetIds: string[]
	names?: string[]
	alreadyHeld?: true
}> {
	const delivery = decodeTransactionDelivery(body)
	const txid = Utils.toHex(Array.from(delivery.txid))
	const beef = Beef.fromBinary(Array.from(delivery.beef))
	const subject = beef.findTxid(txid)?.tx
	if (!subject || subject.id('hex') !== txid) {
		throw new InboxSkipError(`beef does not contain ${txid}`)
	}

	const outputs: InternalizeOutput[] = []
	const received = new Map<string, number[]>()
	const names: NameReceipt[] = []
	const opnsRoot = opns?.overlay?.replace(/\/+$/, '')
	const overlayNames = opnsRoot ? new NameOverlayClient(opnsRoot) : undefined
	for (const entry of delivery.outputs) {
		const { outputIndex } = entry
		if (!subject.outputs[outputIndex]) {
			throw new InboxSkipError(`output ${outputIndex} is not in ${txid}`)
		}
		if (entry.protocol === 'wallet payment') {
			const r = entry.paymentRemittance
			const senderIdentityKey = Utils.toHex(Array.from(r.senderIdentityKey))
			if (!COMPRESSED_KEY.test(senderIdentityKey)) {
				throw new InboxSkipError(
					`output ${outputIndex}: senderIdentityKey is not a compressed key`,
				)
			}
			outputs.push({
				outputIndex,
				protocol: 'wallet payment',
				paymentRemittance: {
					derivationPrefix: r.derivationPrefix,
					derivationSuffix: r.derivationSuffix,
					senderIdentityKey,
				},
			})
			continue
		}
		const { basket, customInstructions, tags } = entry.insertionRemittance
		if (basket === OPNS_BASKET) {
			// The entry's own customInstructions and tags are not read: what is
			// filed comes from the name overlay.
			if (!opns || !overlayNames) throw new InboxSkipError('overlay-required')
			names.push(
				await checkNameEntry(
					wallet,
					overlayNames,
					beef,
					subject,
					outputIndex,
					opns.sender,
				),
			)
			continue
		}
		if (!basket.startsWith('p color ')) {
			throw new InboxSkipError(
				`output ${outputIndex}: unsupported basket ${basket}`,
			)
		}
		const { assetId } = checkColorReceipt(
			subject,
			outputIndex,
			basket,
			customInstructions,
		)
		received.set(assetId, [...(received.get(assetId) ?? []), outputIndex])
		outputs.push({
			outputIndex,
			protocol: 'basket insertion',
			insertionRemittance: {
				basket,
				customInstructions,
				...(tags !== undefined && { tags }),
			},
		})
	}

	// BRC-207: the received output must be admitted before the wallet accepts
	// it, and internalizeAction never submits.
	if (received.size > 0) {
		// 1Color receipts are submitted to the asset's overlay before
		// internalizing; every asset's overlay is resolved before any submit.
		const origins = new Map<string, string>()
		for (const assetId of received.keys()) {
			let origin: string | undefined
			try {
				origin =
					typeof overlay === 'function' ? await overlay(assetId) : overlay
			} catch (e) {
				throw new InboxSkipError(e instanceof Error ? e.message : String(e))
			}
			if (!origin) throw new InboxSkipError('overlay-required')
			origins.set(assetId, origin.replace(/\/+$/, ''))
		}
		const clients = new Map<string, OverlayClient>()
		for (const [assetId, indexes] of received) {
			const origin = origins.get(assetId) as string
			let client = clients.get(origin)
			if (!client) {
				client = new OverlayClient(origin)
				clients.set(origin, client)
			}
			const topic = colorTopic(assetId)
			const steak = await client.submitBrc22(Array.from(delivery.beef), [topic])
			const admitted = steak?.[topic]?.outputsToAdmit ?? []
			for (const i of indexes) {
				if (!admitted.includes(i)) {
					throw new InboxSkipError(`${topic} did not admit ${txid}.${i}`)
				}
			}
		}
	}

	// A copy of a name delivery this wallet already took in (the same name
	// outputs held in `opns`) is acknowledged, not submitted or filed again.
	if (
		names.length > 0 &&
		outputs.length === 0 &&
		(await namesHeld(wallet, txid, names))
	) {
		return {
			txid,
			assetIds: [],
			names: names.map((n) => n.name),
			alreadyHeld: true,
		}
	}

	// OpNS names: tm_opns at the name instance must admit each received name.
	let provenBeef: Beef | undefined
	if (overlayNames && names.length > 0) {
		const steak = await submitName(
			opnsRoot as string,
			Array.from(delivery.beef),
		)
		const admitted = steak?.[OPNS_TOPIC]?.outputsToAdmit ?? []
		for (const { outputIndex } of names) {
			if (!admitted.includes(outputIndex)) {
				throw new InboxSkipError(
					`${OPNS_TOPIC} did not admit ${txid}.${outputIndex}`,
				)
			}
		}
		provenBeef = await provenTransfer(overlayNames, names[0].spent, txid)
		const actionId = randomActionId()
		for (const { outputIndex, spent, name, origin } of names) {
			const originTag = `origin:${formatOrdinalOutpoint(origin)}`
			outputs.push({
				outputIndex,
				protocol: 'basket insertion',
				insertionRemittance: {
					basket: OPNS_BASKET,
					tags: [
						'opns',
						`type:${OPNS_CONTENT_TYPE}`,
						originTag,
						`name:${name}`,
						`id:${actionId}_${outputIndex}`,
					],
					customInstructions: buildOrdinalCustomInstructions({
						protocolID: OPNS_NAME_PROTOCOL,
						keyID: spent,
						counterparty: opns?.sender,
						tags: [originTag],
						name,
					}),
				},
			})
		}
		outputs.sort((a, b) => a.outputIndex - b.outputIndex)
	}

	await wallet.internalizeAction({
		tx: (provenBeef ?? beef).toBinaryAtomic(txid),
		outputs,
		description:
			received.size > 0
				? 'Receive 1Color tokens'
				: names.length > 0
					? 'Receive OpNS name'
					: 'Receive delivered outputs',
	})
	return {
		txid,
		assetIds: [...received.keys()],
		...(names.length > 0 && { names: names.map((n) => n.name) }),
	}
}

export const syncTransactionInbox: Action<
	SyncTransactionInboxInput,
	SyncTransactionInboxResult
> = {
	meta: {
		name: 'syncTransactionInbox',
		description:
			'Collect the transaction-delivery message box: BRC-232 deliveries (1Color tokens, submitted to their overlay topic first; OpNS names, checked with and submitted to the name overlay first; BRC-29 outputs) and BRC-169 handle payments, internalized into the wallet',
		category: 'sync',
		inputSchema: {
			type: 'object',
			properties: {
				messageboxUrl: {
					type: 'string',
					description:
						'MessageBox server URL (default: "https://messagebox.1sat.app")',
				},
				overlay: {
					type: 'string',
					description:
						'Base URL of the BRC-22 overlay that 1Color receipts are submitted to before internalizing, for every asset; without it (or overlayFor, the per-asset resolver programmatic callers may pass, which wins), messages with 1Color receipts stay in the box (overlay-required)',
				},
				opnsOverlay: {
					type: 'string',
					description:
						'Root URL of the OpNS name instance received names are checked with (/opns/output/<outpoint>) and submitted to (tm_opns at /overlay/submit) before internalizing; without it, messages with names stay in the box (overlay-required)',
				},
			},
		},
		requiresServices: false,
	},

	async execute(ctx, input) {
		return processInbox(
			ctx.wallet,
			input.messageboxUrl,
			TRANSACTION_DELIVERY_BOX,
			async ({ env, sender, entity, plaintext }, msg) => {
				const type = mediaType(entity.contentType)
				if (env.payment) {
					if (type === TRANSACTION_CBOR_CONTENT_TYPE) {
						throw new InboxSkipError(
							'a payment with transaction-delivery content is not supported',
						)
					}
					const memo =
						type === 'text/plain'
							? Utils.toUTF8(Array.from(entity.body))
							: undefined
					const txid = await internalizeEnvelopePayment(
						ctx.wallet,
						env.payment,
						sender,
						memo,
					)
					return {
						messageId: msg.messageId,
						txid,
						sender,
						satoshis: env.payment.satoshis,
						memo,
						assetIds: [],
					}
				}
				if (type === TRANSACTION_CBOR_CONTENT_TYPE) {
					if (env.contentHash === undefined) {
						throw new InboxSkipError(
							'a BRC-232 delivery requires the envelope contentHash',
						)
					}
					const { txid, assetIds, names, alreadyHeld } =
						await internalizeTransactionDelivery(
							ctx.wallet,
							input.overlayFor ?? input.overlay,
							transactionDeliveryBody(plaintext),
							{ sender, overlay: input.opnsOverlay },
						)
					return {
						messageId: msg.messageId,
						txid,
						sender,
						assetIds,
						...(names && { names }),
						...(alreadyHeld && { alreadyHeld }),
					}
				}
				throw new InboxSkipError(
					`nothing to internalize: no payment, content type ${entity.contentType}`,
				)
			},
		)
	},
}
