import {
	BigNumber,
	BSM,
	Hash,
	LockingScript,
	OP,
	type PrivateKey,
	type PublicKey,
	Script,
	type ScriptTemplate,
	Signature,
	SignedMessage,
	Transaction,
	type TransactionOutput,
	type UnlockingScript,
	Utils,
} from '@bsv/sdk'
import BitCom, { type BitComDecoded } from './bitcom.js'

const { magicHash } = BSM
const { toHex, toArray, toUTF8, toBase64 } = Utils

export const SIGMA_PREFIX = 'SIGMA'
export const sigmaHex = '5349474d41'

export enum SigmaAlgorithm {
	BSM = 'BSM',
	BRC77 = 'BRC77',
}

export interface SigmaData {
	bitcomIndex?: number
	algorithm: SigmaAlgorithm
	address: string
	signature: number[]
	vin: number
	targetVout?: number
	valid?: boolean
}

export type Sig = {
	address: string
	signature: string
	algorithm: SigmaAlgorithm
	vin: number
	targetVout: number
}

export interface SignResponse extends Sig {
	sigmaScript: Script
	signedTx: Transaction
}

export interface SigmaOptions {
	algorithm?: SigmaAlgorithm
	vin?: number
	verifier?: PublicKey
	/** Address prefix. Defaults to mainnet. */
	chain?: 'main' | 'test' | 'mainnet' | 'testnet'
}

const EMPTY_OUTPOINT = new Array(32).fill(0)

const hexToBytes = (hex: string): number[] => {
	const bytes: number[] = []
	for (let i = 0; i < hex.length; i += 2) {
		bytes.push(Number.parseInt(hex.substring(i, i + 2), 16))
	}
	return bytes
}

const writeUint32LE = (value: number): number[] => [
	value & 0xff,
	(value >> 8) & 0xff,
	(value >> 16) & 0xff,
	(value >> 24) & 0xff,
]

function deduceRecovery(
	signature: Signature,
	message: number[],
	address: string,
): number {
	for (let recovery = 0; recovery < 4; recovery++) {
		try {
			const pubKey = signature.RecoverPublicKey(
				recovery,
				new BigNumber(magicHash(message)),
			)
			if (
				BSM.verify(message, signature, pubKey) &&
				(pubKey.toAddress('main') === address ||
					pubKey.toAddress('test') === address)
			) {
				return recovery
			}
		} catch {}
	}
	return -1
}

type ScriptToken = {
	op: number
	start: number
	end: number
	/** Present for data pushes (OP_0 through OP_PUSHDATA4), absent for opcodes. */
	data?: number[]
}

/**
 * Splits raw script bytes into opcodes and pushes, one token each. Unlike
 * `Script.fromBinary`, nothing after an OP_RETURN is folded into one chunk.
 * `complete` is false when a push runs past the end of the script.
 */
function tokenize(bytes: number[]): {
	tokens: ScriptToken[]
	complete: boolean
} {
	const tokens: ScriptToken[] = []
	let pos = 0
	while (pos < bytes.length) {
		const start = pos
		const op = bytes[pos++]
		let len = -1
		if (op === OP.OP_0) {
			len = 0
		} else if (op >= 0x01 && op <= 0x4b) {
			len = op
		} else if (op === OP.OP_PUSHDATA1) {
			if (pos + 1 > bytes.length) return { tokens, complete: false }
			len = bytes[pos]
			pos += 1
		} else if (op === OP.OP_PUSHDATA2) {
			if (pos + 2 > bytes.length) return { tokens, complete: false }
			len = bytes[pos] | (bytes[pos + 1] << 8)
			pos += 2
		} else if (op === OP.OP_PUSHDATA4) {
			if (pos + 4 > bytes.length) return { tokens, complete: false }
			len =
				(bytes[pos] |
					(bytes[pos + 1] << 8) |
					(bytes[pos + 2] << 16) |
					(bytes[pos + 3] << 24)) >>>
				0
			pos += 4
		}
		if (len === -1) {
			tokens.push({ op, start, end: pos })
			continue
		}
		if (pos + len > bytes.length) return { tokens, complete: false }
		tokens.push({
			op,
			start,
			end: pos + len,
			data: bytes.slice(pos, pos + len),
		})
		pos += len
	}
	return { tokens, complete: true }
}

/** OP_RETURN, or exactly `01 7c` (a direct one-byte push of `|`). */
function isSeparatorToken(t: ScriptToken): boolean {
	return t.op === OP.OP_RETURN || (t.op === 0x01 && t.data?.[0] === 0x7c)
}

type SigmaSection = {
	/** Where the separator starts; the instance signs every byte before it. */
	separatorStart: number
	/** Where the `SIGMA` push starts. */
	sigmaStart: number
	/** Just past the vin push. */
	end: number
	/** Index of the `SIGMA` push among the script's tokens. */
	sigmaTokenIndex: number
	/**
	 * The protocol index `BitCom.decode` gives this section: 0 for the
	 * protocol right after an OP_RETURN, plus one for each `01 7c` since.
	 */
	bitcomIndex: number
	/** algorithm, address, signature, vin */
	fields: [number[], number[], number[], number[]]
}

/**
 * The one SIGMA scanner. Hashing, counting, parsing, signing and replacing
 * all read instances from here, so index N names the same section for each.
 *
 * A section is a separator (OP_RETURN or `01 7c`), then a push of `SIGMA`,
 * then four data pushes, none of them a separator. Anything else is not an
 * instance, and scanning resumes at the token after the rejected separator.
 */
function scanSigma(bytes: number[]): SigmaSection[] {
	const { tokens } = tokenize(bytes)
	const sections: SigmaSection[] = []
	let protocolIndex = 0
	for (let i = 0; i + 5 < tokens.length; i++) {
		if (tokens[i].op === OP.OP_RETURN) protocolIndex = 0
		else if (isSeparatorToken(tokens[i])) protocolIndex++
		if (!isSeparatorToken(tokens[i])) continue
		const marker = tokens[i + 1]
		if (!marker.data || toUTF8(marker.data) !== SIGMA_PREFIX) continue
		const fields = tokens.slice(i + 2, i + 6)
		if (fields.some((f) => !f.data || isSeparatorToken(f))) continue
		sections.push({
			separatorStart: tokens[i].start,
			sigmaStart: marker.start,
			end: tokens[i + 5].end,
			sigmaTokenIndex: i + 1,
			bitcomIndex: protocolIndex,
			fields: fields.map((f) => f.data as number[]) as SigmaSection['fields'],
		})
		i += 5
	}
	return sections
}

/**
 * Bytes to put between a script and a SIGMA tape appended to it: nothing when
 * the script ends in a bare OP_RETURN (that OP_RETURN is the separator), `|`
 * when it already has an OP_RETURN, otherwise OP_RETURN. Read from the same
 * tokens as `scanSigma`. Throws on a script whose last push is truncated:
 * appended bytes would land inside that push.
 */
function sigmaSeparator(script: Script): number[] {
	const { tokens, complete } = tokenize(script.toBinary())
	if (!complete) {
		throw new Error(
			'SIGMA: the script ends in a truncated push, so a SIGMA cannot be appended to it',
		)
	}
	if (tokens[tokens.length - 1]?.op === OP.OP_RETURN) return []
	return tokens.some((t) => t.op === OP.OP_RETURN) ? [1, 0x7c] : [OP.OP_RETURN]
}

/**
 * SIGMA (Secure Identity for Global Message Authentication)
 *
 * Combines an input hash (SHA256 of an outpoint) with a data hash (SHA256 of
 * script data before the SIGMA marker) to produce a message signed with BSM
 * or BRC-77. Supports multiple signatures per output and both algorithms.
 *
 * Follows the same pattern as AIP: one data shape, static factories for
 * transaction operations, instance methods for ScriptTemplate integration.
 */
export default class Sigma implements ScriptTemplate {
	public data: SigmaData

	constructor(data: SigmaData) {
		this.data = data
	}

	static computeInputHash(
		txidOrTx: string | Transaction,
		voutOrVin: number,
		sourceOutputIndex?: number,
	): number[] {
		if (typeof txidOrTx === 'string') {
			return Hash.sha256([
				...hexToBytes(txidOrTx),
				...writeUint32LE(sourceOutputIndex ?? 0),
			])
		}
		const txIn = txidOrTx.inputs[voutOrVin]
		if (txIn?.sourceTXID) {
			return Hash.sha256([
				...hexToBytes(txIn.sourceTXID),
				...writeUint32LE(txIn.sourceOutputIndex),
			])
		}
		return Hash.sha256(EMPTY_OUTPOINT)
	}

	/**
	 * Hash of the script bytes preceding the SIGMA section.
	 *
	 * Mirrors bitcoinschema/go-sigma: scan raw opcodes for an `OP_RETURN` or a
	 * `|` separator immediately followed by the SIGMA prefix, then hash
	 * everything before that separator — the separator itself is not signed.
	 * Scanning bytes rather than parsed chunks matters, because parsing folds
	 * everything after a data-bearing `OP_RETURN` into one chunk, which hides
	 * a SIGMA section that shares an `OP_RETURN` with MAP or B.
	 */
	static computeDataHash(script: Script, sigmaInstance = 0): number[] {
		const bytes = script.toBinary()
		const section = scanSigma(bytes)[sigmaInstance]
		if (section) return Hash.sha256(bytes.slice(0, section.separatorStart))
		// No such instance yet: hash what the next one appended would sign.
		// After a trailing bare OP_RETURN that is the bytes before it, because
		// the OP_RETURN is its separator.
		const { tokens } = tokenize(bytes)
		const last = tokens[tokens.length - 1]
		if (last?.op === OP.OP_RETURN && last.end === bytes.length) {
			return Hash.sha256(bytes.slice(0, last.start))
		}
		return Hash.sha256(bytes)
	}

	/**
	 * Bytes to put between `script` and a SIGMA tape appended to it: nothing
	 * after a trailing bare OP_RETURN, `|` after an OP_RETURN with data,
	 * otherwise OP_RETURN.
	 */
	static separatorFor(script: Script): number[] {
		return sigmaSeparator(script)
	}

	static computeMessageHash(inputHash: number[], dataHash: number[]): number[] {
		const combined = new Uint8Array(inputHash.length + dataHash.length)
		combined.set(inputHash, 0)
		combined.set(dataHash, inputHash.length)
		return Hash.sha256(Array.from(combined))
	}

	static parseFromScript(script: Script, targetVout = 0): Sig[] {
		return scanSigma(script.toBinary()).map(
			({ fields: [algo, addr, sig, vin] }) => ({
				algorithm: toUTF8(algo) as SigmaAlgorithm,
				address: toUTF8(addr),
				signature: toBase64(sig),
				vin: Number.parseInt(toUTF8(vin), 10),
				targetVout,
			}),
		)
	}

	static countInstances(script: Script): number {
		return scanSigma(script.toBinary()).length
	}

	/**
	 * Index of instance `instanceIndex`'s `SIGMA` push among the script's
	 * opcodes and pushes, read from raw bytes (nothing folded after
	 * OP_RETURN), or -1 when there is no such instance.
	 */
	static findPosition(script: Script, instanceIndex: number): number {
		return scanSigma(script.toBinary())[instanceIndex]?.sigmaTokenIndex ?? -1
	}

	static signTransaction(
		tx: Transaction,
		privateKey: PrivateKey,
		options: {
			targetVout?: number
			sigmaInstance?: number
			refVin?: number
			algorithm?: SigmaAlgorithm
			verifier?: PublicKey
			chain?: 'main' | 'test' | 'mainnet' | 'testnet'
		} = {},
	): SignResponse {
		const targetVout = options.targetVout ?? 0
		const sigmaInstance = options.sigmaInstance ?? 0
		const refVin = options.refVin ?? 0
		const algorithm = options.algorithm ?? SigmaAlgorithm.BSM
		const vin = refVin === -1 ? targetVout : refVin

		const existing = Sigma.countInstances(tx.outputs[targetVout].lockingScript)
		if (sigmaInstance > existing) {
			throw new Error(
				`SIGMA sign: sigmaInstance ${sigmaInstance} is past the end; output ${targetVout} has ${existing} SIGMA instance(s), so the next one is ${existing}`,
			)
		}

		const inputHash = Sigma.computeInputHash(tx, vin)
		const dataHash = Sigma.computeDataHash(
			tx.outputs[targetVout].lockingScript,
			sigmaInstance,
		)
		const messageHash = Sigma.computeMessageHash(inputHash, dataHash)

		let signedAsm: string
		let sig: Sig

		if (algorithm === SigmaAlgorithm.BRC77) {
			const address = privateKey.toAddress(
				options.chain === 'test' || options.chain === 'testnet'
					? 'test'
					: 'main',
			)
			const brc77Sig = SignedMessage.sign(
				messageHash,
				privateKey,
				options.verifier,
			)
			signedAsm = `${sigmaHex} ${toHex(toArray(SigmaAlgorithm.BRC77))} ${toHex(toArray(address))} ${toHex(brc77Sig)} ${toHex(toArray(vin.toString()))}`
			sig = {
				algorithm: SigmaAlgorithm.BRC77,
				address,
				signature: toBase64(brc77Sig),
				vin,
				targetVout,
			}
		} else {
			const signature = BSM.sign(messageHash, privateKey, 'raw') as Signature
			const address = privateKey.toAddress(
				options.chain === 'test' || options.chain === 'testnet'
					? 'test'
					: 'main',
			)
			const recovery = signature.CalculateRecoveryFactor(
				privateKey.toPublicKey(),
				new BigNumber(magicHash(messageHash)),
			)
			signedAsm = `${sigmaHex} ${toHex(toArray(SigmaAlgorithm.BSM))} ${toHex(toArray(address))} ${signature.toCompact(recovery, true, 'hex')} ${toHex(toArray(vin.toString()))}`
			sig = {
				algorithm: SigmaAlgorithm.BSM,
				address,
				signature: signature.toCompact(recovery, true, 'base64') as string,
				vin,
				targetVout,
			}
		}

		return Sigma.applyToTransaction(
			tx,
			targetVout,
			sigmaInstance,
			signedAsm,
			sig,
		)
	}

	static verifyTransaction(
		tx: Transaction,
		targetVout = 0,
		sigmaInstance = 0,
		recipientPrivateKey?: PrivateKey,
	): boolean {
		const output = tx.outputs[targetVout]
		if (!output?.lockingScript) return false

		const instances = Sigma.parseFromScript(output.lockingScript, targetVout)
		const sig = instances[sigmaInstance]
		if (!sig) return false

		const inputHash = Sigma.computeInputHash(tx, sig.vin)
		const dataHash = Sigma.computeDataHash(output.lockingScript, sigmaInstance)
		const messageHash = Sigma.computeMessageHash(inputHash, dataHash)

		if (sig.algorithm === SigmaAlgorithm.BRC77) {
			return SignedMessage.verify(
				messageHash,
				toArray(sig.signature, 'base64'),
				recipientPrivateKey,
			)
		}

		return (
			deduceRecovery(
				Signature.fromCompact(sig.signature, 'base64'),
				messageHash,
				sig.address,
			) !== -1
		)
	}

	/**
	 * Writes a signed SIGMA section into `targetVout`, on raw bytes (an ASM
	 * round trip can re-encode pushes and break the signed data hash).
	 *
	 * - `sigmaInstance` equal to the existing count appends a new section
	 *   after a separator (see `sigmaSeparator`).
	 * - `sigmaInstance` below the count replaces that section's fields in
	 *   place; every byte before its separator is kept.
	 *
	 * Each instance signs only the bytes before its own separator, so adding
	 * a later instance keeps earlier ones valid. Replacing an earlier instance
	 * changes bytes that every later instance signed, so those later
	 * signatures stop verifying and must be signed again.
	 */
	private static applyToTransaction(
		tx: Transaction,
		targetVout: number,
		sigmaInstance: number,
		signedAsm: string,
		sig: Sig,
	): SignResponse {
		const sigmaScript = Script.fromASM(signedAsm)
		const output = tx.outputs[targetVout]
		const bytes = output.lockingScript.toBinary()
		const spans = scanSigma(bytes)

		let lockingScript: Script
		if (sigmaInstance < spans.length) {
			const { sigmaStart, end } = spans[sigmaInstance]
			lockingScript = Script.fromBinary([
				...bytes.slice(0, sigmaStart),
				...sigmaScript.toBinary(),
				...bytes.slice(end),
			])
		} else if (sigmaInstance === spans.length) {
			lockingScript = Script.fromBinary([
				...bytes,
				...sigmaSeparator(output.lockingScript),
				...sigmaScript.toBinary(),
			])
		} else {
			throw new Error(
				`SIGMA sign: sigmaInstance ${sigmaInstance} is past the end; output ${targetVout} has ${spans.length} SIGMA instance(s)`,
			)
		}

		const signedTx = new Transaction(
			tx.version,
			tx.inputs.map((i) => ({ ...i })),
			tx.outputs.map((o) => ({ ...o })),
		)
		signedTx.outputs[targetVout] = {
			satoshis: output.satoshis,
			lockingScript,
		} as TransactionOutput

		return { sigmaScript, signedTx, ...sig }
	}

	static decode(bitcom: BitComDecoded): Sigma[] {
		const sigmas: Sigma[] = []
		if (!bitcom?.protocols?.length) return sigmas

		for (let protoIdx = 0; protoIdx < bitcom.protocols.length; protoIdx++) {
			const protocol = bitcom.protocols[protoIdx]
			if (protocol.protocol === SIGMA_PREFIX) {
				// Same field rule as scanSigma: four data pushes, none a separator.
				const fields = tokenize(protocol.script).tokens.slice(0, 4)
				if (
					fields.length < 4 ||
					fields.some((f) => !f.data || isSeparatorToken(f))
				) {
					continue
				}
				const [algo, addr, sig, vin] = fields.map((f) => f.data as number[])
				sigmas.push(
					new Sigma({
						bitcomIndex: protoIdx,
						algorithm: toUTF8(algo) as SigmaAlgorithm,
						address: toUTF8(addr),
						signature: sig,
						vin: Number.parseInt(toUTF8(vin), 10),
						valid: undefined,
					}),
				)
			}
		}

		return sigmas
	}

	/**
	 * Every SIGMA instance in the script, read by the same scanner as
	 * `parseFromScript` and `verifyTransaction`. `bitcomIndex` is the protocol
	 * index `BitCom.decode` gives the section.
	 */
	static decodeFromScript(script: Script | LockingScript): Sigma[] {
		return scanSigma(script.toBinary()).map(
			({ bitcomIndex, fields: [algo, addr, sig, vin] }) =>
				new Sigma({
					bitcomIndex,
					algorithm: toUTF8(algo) as SigmaAlgorithm,
					address: toUTF8(addr),
					signature: sig,
					vin: Number.parseInt(toUTF8(vin), 10),
					valid: undefined,
				}),
		)
	}

	static createSignature(
		inputHash: number[],
		dataHash: number[],
		privateKey: PrivateKey,
		options: SigmaOptions = {},
	): Sigma {
		const algorithm = options.algorithm ?? SigmaAlgorithm.BSM
		const vin = options.vin ?? 0
		const address = privateKey
			.toAddress(
				options.chain === 'test' || options.chain === 'testnet'
					? 'test'
					: 'main',
			)
			.toString()
		const messageHash = Sigma.computeMessageHash(inputHash, dataHash)

		let signatureArray: number[]

		if (algorithm === SigmaAlgorithm.BRC77) {
			signatureArray = SignedMessage.sign(
				messageHash,
				privateKey,
				options.verifier,
			)
		} else {
			const sig = BSM.sign(messageHash, privateKey, 'raw') as Signature
			const recovery = sig.CalculateRecoveryFactor(
				privateKey.toPublicKey(),
				new BigNumber(BSM.magicHash(messageHash)),
			)
			signatureArray = Array.from(
				toArray(sig.toCompact(recovery, true, 'base64') as string, 'base64'),
			)
		}

		return new Sigma({
			algorithm,
			address,
			signature: signatureArray,
			vin,
			valid: true,
		})
	}

	verify(): boolean {
		return this.data.valid === true
	}

	verifyWithHashes(
		inputHash: number[],
		dataHash: number[],
		recipientPrivateKey?: PrivateKey,
	): boolean {
		try {
			const messageHash = Sigma.computeMessageHash(inputHash, dataHash)

			if (this.data.algorithm === SigmaAlgorithm.BRC77) {
				this.data.valid = SignedMessage.verify(
					messageHash,
					this.data.signature,
					recipientPrivateKey,
				)
				return this.data.valid
			}

			const sig = Signature.fromCompact(toBase64(this.data.signature), 'base64')
			this.data.valid =
				deduceRecovery(sig, messageHash, this.data.address) !== -1
			return this.data.valid
		} catch {
			this.data.valid = false
			return false
		}
	}

	/**
	 * The SIGMA tape as a locking script. With `base`, the tape is appended to
	 * those bytes, separated by `|` when `base` already has an OP_RETURN (a
	 * second OP_RETURN would hide the tape from BitCom readers).
	 */
	lock(base?: Script): LockingScript {
		const script = new Script()
		script.writeBin(toArray(this.data.algorithm, 'utf8'))
		script.writeBin(toArray(this.data.address, 'utf8'))
		script.writeBin(this.data.signature)
		script.writeBin(toArray(this.data.vin.toString(), 'utf8'))
		if (!base) {
			return new BitCom([
				{ protocol: SIGMA_PREFIX, script: script.toBinary(), pos: 0 },
			]).lock()
		}
		const tape = new Script().writeBin(toArray(SIGMA_PREFIX, 'utf8'))
		return new LockingScript(
			Script.fromBinary([
				...base.toBinary(),
				...sigmaSeparator(base),
				...tape.toBinary(),
				...script.toBinary(),
			]).chunks,
		)
	}

	unlock(): {
		sign: (tx: Transaction, inputIndex: number) => Promise<UnlockingScript>
		estimateLength: () => Promise<number>
	} {
		throw new Error('SIGMA signatures cannot be unlocked')
	}
}
