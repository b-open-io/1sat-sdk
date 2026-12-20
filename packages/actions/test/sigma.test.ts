import { describe, expect, it } from 'bun:test'
import { Sigma } from '@1sat/templates'
import {
	BigNumber,
	BSM,
	ECDSA,
	Hash,
	OP,
	P2PKH,
	PrivateKey,
	Script,
	Signature,
	Utils,
} from '@bsv/sdk'
import {
	appendSigmaPlaceholder,
	SIGMA_COMPACT_SIG_LEN,
	sealSigma,
} from '../src/signing/sigma'
import type { OneSatContext } from '../src/types'

const { toBase64 } = Utils

// Fixed keys, so every run signs the same way. Key 1's address is 34 characters
// long, the most a P2PKH address can be and what the placeholder reserves; key
// 2's is 33.
const testKey = PrivateKey.fromHex('1'.padStart(64, '0'))
const testPubKey = testKey.toPublicKey()
const testAddress = testPubKey.toAddress()
const shortAddressKey = PrivateKey.fromHex('2'.padStart(64, '0'))
const dummyTxid = 'a'.repeat(64)

function createMockContext(key: PrivateKey = testKey): OneSatContext {
	return {
		wallet: {
			createSignature: async (args: { hashToDirectlySign: number[] }) => {
				const hash = new BigNumber(args.hashToDirectlySign)
				return { signature: ECDSA.sign(hash, key, true).toDER() }
			},
			getPublicKey: async () => ({
				publicKey: key.toPublicKey().toString(),
			}),
			listOutputs: async () => ({ outputs: [{ tags: ['type:id', 'seq:1'] }] }),
		} as unknown as OneSatContext['wallet'],
		chain: 'main',
	}
}

function expectValidSigma(
	script: Script,
	inputVout = 0,
	address = testAddress,
	instance = 0,
): void {
	const sigmas = Sigma.decodeFromScript(script)
	expect(sigmas).toHaveLength(instance + 1)
	const sigma = sigmas[instance]
	expect(sigma.data.address).toBe(address)
	const inputHash = Sigma.computeInputHash(dummyTxid, 0, inputVout)
	const dataHash = Sigma.computeDataHash(script, instance)
	// Protocol: BSM over sha256(inputHash || dataHash), checked independently.
	const messageHash = Hash.sha256([...inputHash, ...dataHash])
	const compact = Signature.fromCompact(
		toBase64(sigma.data.signature),
		'base64',
	)
	expect(
		BSM.verify(messageHash, compact, testKeyFor(address).toPublicKey()),
	).toBe(true)
	expect(sigma.verifyWithHashes(inputHash, dataHash)).toBe(true)
}

function testKeyFor(address: string): PrivateKey {
	return [testKey, shortAddressKey].find(
		(k) => k.toPublicKey().toAddress() === address,
	) as PrivateKey
}

describe('SIGMA placeholder and seal', () => {
	it('keeps the output size stable and produces a verifiable signature', async () => {
		const ctx = createMockContext()
		const base = new P2PKH().lock(testAddress)
		const placeholder = await appendSigmaPlaceholder(ctx, base)
		const before = Sigma.decodeFromScript(placeholder)[0]
		expect(before.data.signature).toEqual(
			new Array(SIGMA_COMPACT_SIG_LEN).fill(0),
		)

		const sealed = await sealSigma(
			ctx,
			placeholder,
			{ txid: dummyTxid, vout: 0 },
			0,
			0,
		)
		expect(sealed.toBinary()).toHaveLength(placeholder.toBinary().length)
		expectValidSigma(sealed)
	})

	it('never grows the output: a shorter address seals one byte smaller', async () => {
		// The placeholder reserves the longest address, and sealing rewrites the
		// tape for the real one. The fee is worked out on the sealed script, so a
		// shorter output only matters if it ever came out longer.
		const ctx = createMockContext(shortAddressKey)
		const shortAddress = shortAddressKey.toPublicKey().toAddress()
		expect(shortAddress).toHaveLength(33)
		const placeholder = await appendSigmaPlaceholder(
			ctx,
			new P2PKH().lock(shortAddress),
		)
		const sealed = await sealSigma(
			ctx,
			placeholder,
			{ txid: dummyTxid, vout: 0 },
			0,
			0,
		)
		expect(sealed.toBinary()).toHaveLength(placeholder.toBinary().length - 1)
		expectValidSigma(sealed, 0, shortAddress)
	})

	it('uses a pipe separator when the base already contains OP_RETURN', async () => {
		const ctx = createMockContext()
		const base = new Script().writeOpCode(OP.OP_RETURN).writeBin([1, 2, 3])
		const sealed = await sealSigma(
			ctx,
			await appendSigmaPlaceholder(ctx, base),
			{ txid: dummyTxid, vout: 0 },
		)
		expect(
			sealed.chunks.filter((chunk) => chunk.op === OP.OP_RETURN),
		).toHaveLength(1)
		expectValidSigma(sealed)
	})

	it('uses targetVout as vin when refVin is -1', async () => {
		const ctx = createMockContext()
		const targetVout = 2
		const base = new P2PKH().lock(testAddress)
		const placeholder = await appendSigmaPlaceholder(ctx, base, targetVout)
		const sealed = await sealSigma(
			ctx,
			placeholder,
			{ txid: dummyTxid, vout: 0 },
			targetVout,
			-1,
		)
		expect(Sigma.decodeFromScript(sealed)[0].data.vin).toBe(targetVout)
		expectValidSigma(sealed)
	})
	it('signs every prefix byte when the script already carries a SIGMA', async () => {
		// Second signature on the same output: the verifier for instance 1 hashes
		// all bytes before its separator, including the first SIGMA tape.
		const ctx = createMockContext()
		const once = await sealSigma(
			ctx,
			await appendSigmaPlaceholder(ctx, new P2PKH().lock(testAddress)),
			{ txid: dummyTxid, vout: 0 },
		)
		const placeholder = await appendSigmaPlaceholder(ctx, once)
		const prefix = placeholder.toBinary().slice(0, once.toBinary().length)
		const twice = await sealSigma(ctx, placeholder, {
			txid: dummyTxid,
			vout: 0,
		})
		expect(Sigma.computeDataHash(twice, 1)).toEqual(Hash.sha256(prefix))
		expectValidSigma(twice, 0, testAddress, 1)
	})
	it('treats a trailing bare OP_RETURN as the separator', async () => {
		const ctx = createMockContext()
		const baseBytes = [
			...new P2PKH().lock(testAddress).toBinary(),
			OP.OP_RETURN,
		]
		const base = Script.fromBinary(baseBytes)
		const placeholder = await appendSigmaPlaceholder(ctx, base)
		// SIGMA follows the OP_RETURN directly, with no `|` push in between.
		expect(placeholder.toBinary()[baseBytes.length]).toBe(5)
		const sealed = await sealSigma(ctx, placeholder, {
			txid: dummyTxid,
			vout: 0,
		})
		const bytes = sealed.toBinary()
		expect(bytes.slice(0, baseBytes.length)).toEqual(baseBytes)
		expect(bytes[baseBytes.length]).toBe(5)
		expect(bytes).toHaveLength(placeholder.toBinary().length)
		expect(Sigma.computeDataHash(sealed)).toEqual(
			Hash.sha256(baseBytes.slice(0, -1)),
		)
		expectValidSigma(sealed)
	})
})
