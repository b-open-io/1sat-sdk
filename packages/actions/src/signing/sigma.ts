import { Sigma } from '@1sat/templates'
import {
	BigNumber,
	BSM,
	Hash,
	OP,
	PublicKey,
	Script,
	Signature,
	Utils,
} from '@bsv/sdk'
import { BAP_PROTOCOL_ID } from '../constants.js'
import type { OneSatContext } from '../types.js'
import { resolveCurrentKeyId } from './aip.js'

const { toArray } = Utils

/**
 * Compact BSM signatures are always `[recoveryByte, r(32), s(32)]`.
 */
export const SIGMA_COMPACT_SIG_LEN = 65

/**
 * Placeholder address push (max P2PKH base58 length). Apply rewrites the
 * whole tape with the real address — pushdata opcodes follow the real length.
 */
export const SIGMA_ADDRESS_PLACEHOLDER_LEN = 34

const ZERO_SIG = (): number[] => new Array(SIGMA_COMPACT_SIG_LEN).fill(0)
const ZERO_ADDRESS = (): number[] =>
	new Array(SIGMA_ADDRESS_PLACEHOLDER_LEN).fill(0)

/**
 * The current BAP signing address. Used in apply when sealing, not when
 * building the unsigned placeholder (that would hit WPM protocol access).
 */
export async function resolveSigmaAddress(
	ctx: OneSatContext,
): Promise<{ keyID: string; publicKey: PublicKey; address: string }> {
	const keyID = await resolveCurrentKeyId(ctx)
	const { publicKey } = await ctx.wallet.getPublicKey({
		protocolID: BAP_PROTOCOL_ID,
		keyID,
		forSelf: true,
	})
	const pub = PublicKey.fromString(publicKey)
	return { keyID, publicKey: pub, address: pub.toAddress(ctx.chain) }
}

/**
 * Serialize the SIGMA tape.
 *
 * Built as raw bytes and concatenated rather than appended to
 * `script.chunks`: `Script.fromHex` folds everything after a data-bearing
 * `OP_RETURN` into that one chunk, and re-serializing a chunk copy silently
 * drops anything pushed after it.
 */
function sigmaTapeBytes(
	separator: number[],
	address: string | number[],
	compactSig: number[],
	vin: number,
): number[] {
	const tail = new Script()
	tail.writeBin(toArray('SIGMA'))
	tail.writeBin(toArray('BSM'))
	tail.writeBin(typeof address === 'string' ? toArray(address) : address)
	tail.writeBin(compactSig)
	tail.writeBin(toArray(vin.toString()))
	return [...separator, ...tail.toBinary()]
}

function concatScript(base: Script, suffix: number[]): Script {
	return Script.fromBinary([...base.toBinary(), ...suffix])
}

function placeholderTapes(vin: number): number[][] {
	const addr = ZERO_ADDRESS()
	const sig = ZERO_SIG()
	// Pipe, OP_RETURN, and none (the base ends in a bare OP_RETURN). The
	// OP_RETURN form also matches the none form, and stripping it leaves a base
	// whose separator is OP_RETURN again, so both seal to the same bytes.
	return [
		sigmaTapeBytes([1, 0x7c], addr, sig, vin),
		sigmaTapeBytes([OP.OP_RETURN], addr, sig, vin),
		sigmaTapeBytes([], addr, sig, vin),
	]
}

function findPlaceholderTape(
	scriptBin: number[],
	vin: number,
): number[] | undefined {
	return placeholderTapes(vin).find((t) => {
		const start = scriptBin.length - t.length
		return start >= 0 && t.every((b, i) => scriptBin[start + i] === b)
	})
}

/** True when the script tail is an unsigned SIGMA tape for `vin`. */
export function hasUnsealedSigmaPlaceholder(script: Script, vin = 0): boolean {
	return !!findPlaceholderTape(script.toBinary(), vin)
}

/** First vin in `0..=maxVin` whose unsigned SIGMA tape is on `script`. */
export function findUnsealedSigmaVin(
	script: Script,
	maxVin: number,
): number | undefined {
	const bin = script.toBinary()
	for (let vin = 0; vin <= maxVin; vin++) {
		if (findPlaceholderTape(bin, vin)) return vin
	}
	return undefined
}

/**
 * Append an unsigned SIGMA tape: zero address push + zero signature.
 * No BAP getPublicKey — apply fills both fields and rewrites the tape.
 */
export async function appendSigmaPlaceholder(
	_ctx: OneSatContext,
	lockingScript: Script,
	vin = 0,
): Promise<Script> {
	return concatScript(
		lockingScript,
		sigmaTapeBytes(
			Sigma.separatorFor(lockingScript),
			ZERO_ADDRESS(),
			ZERO_SIG(),
			vin,
		),
	)
}

/**
 * Strip the placeholder tape, sign, append a new tape with real address + sig.
 * Rewrites pushdata for the real address length — does not patch bytes in place.
 */
export async function sealSigma(
	ctx: OneSatContext,
	lockingScript: Script,
	inputOutpoint: { txid: string; vout: number },
	targetVout = 0,
	refVin = 0,
): Promise<Script> {
	const vin = refVin === -1 ? targetVout : refVin
	const bytes = lockingScript.toBinary()
	const tape = findPlaceholderTape(bytes, vin)
	if (!tape) {
		throw new Error('sigma seal: no zeroed placeholder tape on the script')
	}

	const base = Script.fromBinary(bytes.slice(0, bytes.length - tape.length))
	const { keyID, publicKey, address } = await resolveSigmaAddress(ctx)
	const separator = Sigma.separatorFor(base)
	const compactSig = await signSigma(
		ctx,
		base,
		separator,
		inputOutpoint,
		keyID,
		publicKey,
	)
	return concatScript(base, sigmaTapeBytes(separator, address, compactSig, vin))
}

/**
 * Sign against an anchor outpoint, returning the 65-byte compact signature.
 * `scriptPrefix` is the script without this tape; dataHash hashes all its bytes.
 */
async function signSigma(
	ctx: OneSatContext,
	scriptPrefix: Script,
	separator: number[],
	inputOutpoint: { txid: string; vout: number },
	keyID: string,
	publicKey: PublicKey,
): Promise<number[]> {
	const inputHash = Sigma.computeInputHash(
		inputOutpoint.txid,
		0,
		inputOutpoint.vout,
	)
	// The verifier for this (last) instance hashes every byte before its
	// separator, including any earlier SIGMA tapes. With no separator written,
	// the prefix's trailing bare OP_RETURN is the separator and is not signed.
	const prefixBytes = scriptPrefix.toBinary()
	const dataHash = Hash.sha256(
		separator.length === 0 ? prefixBytes.slice(0, -1) : prefixBytes,
	)
	const messageHash = Sigma.computeMessageHash(inputHash, dataHash)
	const bsmHash = BSM.magicHash(messageHash)

	const { signature: der } = await ctx.wallet.createSignature({
		protocolID: BAP_PROTOCOL_ID,
		keyID,
		counterparty: 'self',
		hashToDirectlySign: Array.from(bsmHash),
	})

	const signature = Signature.fromDER(der)
	const recovery = signature.CalculateRecoveryFactor(
		publicKey,
		new BigNumber(bsmHash),
	)
	return signature.toCompact(recovery, true) as number[]
}
