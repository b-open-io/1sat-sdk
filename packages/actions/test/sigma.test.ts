import { describe, expect, it } from 'bun:test'
import { Sigma } from '@1sat/templates'
import { BigNumber, ECDSA, OP, P2PKH, PrivateKey, Script } from '@bsv/sdk'
import {
	SIGMA_COMPACT_SIG_LEN,
	appendSigmaPlaceholder,
	sealSigma,
} from '../src/signing/sigma'
import type { OneSatContext } from '../src/types'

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
): void {
	const sigmas = Sigma.decodeFromScript(script)
	expect(sigmas).toHaveLength(1)
	expect(sigmas[0].data.address).toBe(address)
	const inputHash = Sigma.computeInputHash(dummyTxid, 0, inputVout)
	const dataHash = Sigma.computeDataHash(script, 0)
	const messageHash = Sigma.computeMessageHash(inputHash, dataHash)
	expect(sigmas[0].verifyWithHashes(messageHash, [])).toBe(true)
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
})
