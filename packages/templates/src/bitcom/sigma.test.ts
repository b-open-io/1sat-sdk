import { describe, expect, it } from 'bun:test'
import {
	BSM,
	Hash,
	OP,
	P2PKH,
	PrivateKey,
	Script,
	Signature,
	Transaction,
	type TransactionInput,
	type TransactionOutput,
	Utils,
} from '@bsv/sdk'
import BitCom from './bitcom.js'
import Sigma, { SigmaAlgorithm } from './sigma.js'

const { toHex, toArray, toBase64 } = Utils

describe('Sigma Protocol', () => {
	const privateKey = PrivateKey.fromWif(
		'KzmFJcMXHufPNHixgHNwXBt3mHpErEUG6WFbmuQdy525DezYAi82',
	)
	const privateKey2 = PrivateKey.fromWif(
		'L1U5FS1PzJwCiFA43hahBUSLytqVoGjSymKSz5WJ92v8YQBBsGZ1',
	)

	const outputScriptAsm = `OP_0 OP_RETURN ${toHex(toArray('pushdata1'))} ${toHex(toArray('pushdata2'))}`
	const script = Script.fromASM(outputScriptAsm)
	const txOut = { satoshis: 0, lockingScript: script } as TransactionOutput

	it('signs and verifies a transaction', () => {
		const tx = new Transaction(1, [], [txOut])
		const { signedTx } = Sigma.signTransaction(tx, privateKey)
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)
	})

	it('mutates the output script', () => {
		const tx = new Transaction(1, [], [txOut])
		const asmBefore = tx.outputs[0].lockingScript.toASM()
		const { signedTx } = Sigma.signTransaction(tx, privateKey)
		expect(signedTx.outputs[0].lockingScript.toASM()).not.toBe(asmBefore)
	})

	it('hashes are stable after signing', () => {
		const tx = new Transaction(1, [], [txOut])
		const inputHash = toHex(Sigma.computeInputHash(tx, 0))
		const dataHash = toHex(Sigma.computeDataHash(tx.outputs[0].lockingScript))

		const { signedTx } = Sigma.signTransaction(tx, privateKey)

		const inputHash2 = toHex(Sigma.computeInputHash(signedTx, 0))
		const dataHash2 = toHex(
			Sigma.computeDataHash(signedTx.outputs[0].lockingScript),
		)

		expect(inputHash2).toBe(inputHash)
		expect(dataHash2).toBe(dataHash)
		expect(Sigma.countInstances(signedTx.outputs[0].lockingScript)).toBe(1)
	})

	it('input hash changes when inputs are added', () => {
		const tx = new Transaction(1, [], [txOut])
		const hashBefore = toHex(Sigma.computeInputHash(tx, 0))

		tx.addInput({
			sourceTXID:
				'810755d937913d4228e1a4d192046d96c0642e2678d6a90e1cb794b0c2aeb78c',
			sourceOutputIndex: 0,
			sequence: 0xffffffff,
		} as TransactionInput)

		const hashAfter = toHex(Sigma.computeInputHash(tx, 0))
		expect(hashAfter).not.toBe(hashBefore)

		const { signedTx } = Sigma.signTransaction(tx, privateKey)
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)
	})

	it('targets a specific input via refVin', () => {
		const tx = new Transaction(1, [], [txOut])
		tx.addInput({
			sourceTXID:
				'810755d937913d4228e1a4d192046d96c0642e2678d6a90e1cb794b0c2aeb78b',
			sourceOutputIndex: 0,
			sequence: 0xffffffff,
		} as TransactionInput)
		tx.addInput({
			sourceTXID:
				'810755d937913d4228e1a4d192046d96c0642e2678d6a90e1cb794b0c2aeb78c',
			sourceOutputIndex: 0,
			sequence: 0xffffffff,
		} as TransactionInput)

		const { signedTx } = Sigma.signTransaction(tx, privateKey, { refVin: 1 })
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)
	})

	it('supports user + platform signatures on the same output', () => {
		const tx = new Transaction(1, [], [txOut])

		const { signedTx } = Sigma.signTransaction(tx, privateKey)
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)

		const { signedTx: signedTx2 } = Sigma.signTransaction(
			signedTx,
			privateKey2,
			{ sigmaInstance: 1 },
		)
		expect(Sigma.countInstances(signedTx2.outputs[0].lockingScript)).toBe(2)

		expect(Sigma.verifyTransaction(signedTx2, 0, 0)).toBe(true)
		expect(Sigma.verifyTransaction(signedTx2, 0, 1)).toBe(true)

		const sigs = Sigma.parseFromScript(signedTx2.outputs[0].lockingScript)
		expect(sigs[0].address).toBe('1ACLHVPVnB8AmLCyD5hPQtPCSCccjiUn7H')
		expect(sigs[1].address).toBe('1Cz3gyTgV7QgMoU6j51pvHdzeeapXfXDtA')
	})

	it('verifies a real transaction from js-1sat-ord', () => {
		const tx = Transaction.fromHex(
			'0100000001d70d11131d80dcee954926de96d793585c6bc0ed69619a6cc761a20cef1b1bd7010000006a4730440220466ca5d42bd7a8bd2b6ea5770970b03a0c39fa29847f31e0d949dd36bf523b910220379d1c2718ae3300e833201b227ed8159c93f85bcc6eaea4028dafed2559fee24121036232d22ae556320f5a6516e6e75eab89b33760ccf7b3eb5b791a23883da6b1f5ffffffff020100000000000000a776a914c8fcb96f2f16175d37d602c438eb2f64e59e217788ac0063036f7264510a746578742f706c61696e000774657374696e67686a055349474d410342534d22314535533931716e6f4743586d36314d5931617842435a436d4d50414d5a3675457a41206798f75d8b2bc6b6f2b536a9702dac3533528574d6f46acd8e2747ba63a0e70e146adba068c93e2979d010baf9aa47a1daf501381620adc59a09e10508aff46e013015e16005000000001976a9148d3164e5ed6f5ae76d7cb3860b31af4f369e775d88ac00000000',
		)
		expect(Sigma.verifyTransaction(tx)).toBe(true)
	})

	it('signs and verifies with BRC-77', () => {
		const tx = new Transaction(1, [], [txOut])
		const { signedTx } = Sigma.signTransaction(tx, privateKey, {
			algorithm: SigmaAlgorithm.BRC77,
		})
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)

		const sigs = Sigma.parseFromScript(signedTx.outputs[0].lockingScript)
		expect(sigs[0].algorithm).toBe(SigmaAlgorithm.BRC77)
	})

	it('BRC-77 survives parse roundtrip', () => {
		const tx = new Transaction(1, [], [txOut])
		const { signedTx } = Sigma.signTransaction(tx, privateKey, {
			algorithm: SigmaAlgorithm.BRC77,
		})

		const sigs = Sigma.parseFromScript(signedTx.outputs[0].lockingScript)
		expect(sigs[0].algorithm).toBe(SigmaAlgorithm.BRC77)
		expect(Sigma.countInstances(signedTx.outputs[0].lockingScript)).toBe(1)
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)
	})

	it('supports mixed BSM + BRC-77 on same output', () => {
		const tx = new Transaction(1, [], [txOut])

		const { signedTx } = Sigma.signTransaction(tx, privateKey, {
			algorithm: SigmaAlgorithm.BSM,
		})
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)

		const { signedTx: signedTx2 } = Sigma.signTransaction(
			signedTx,
			privateKey2,
			{
				sigmaInstance: 1,
				algorithm: SigmaAlgorithm.BRC77,
			},
		)

		expect(Sigma.countInstances(signedTx2.outputs[0].lockingScript)).toBe(2)

		const sigs = Sigma.parseFromScript(signedTx2.outputs[0].lockingScript)
		expect(sigs[0].algorithm).toBe(SigmaAlgorithm.BSM)
		expect(sigs[1].algorithm).toBe(SigmaAlgorithm.BRC77)

		expect(Sigma.verifyTransaction(signedTx2, 0, 0)).toBe(true)
		expect(Sigma.verifyTransaction(signedTx2, 0, 1)).toBe(true)
	})

	it('decodes from script (BitCom integration)', () => {
		const tx = Transaction.fromHex(
			'0100000001d70d11131d80dcee954926de96d793585c6bc0ed69619a6cc761a20cef1b1bd7010000006a4730440220466ca5d42bd7a8bd2b6ea5770970b03a0c39fa29847f31e0d949dd36bf523b910220379d1c2718ae3300e833201b227ed8159c93f85bcc6eaea4028dafed2559fee24121036232d22ae556320f5a6516e6e75eab89b33760ccf7b3eb5b791a23883da6b1f5ffffffff020100000000000000a776a914c8fcb96f2f16175d37d602c438eb2f64e59e217788ac0063036f7264510a746578742f706c61696e000774657374696e67686a055349474d410342534d22314535533931716e6f4743586d36314d5931617842435a436d4d50414d5a3675457a41206798f75d8b2bc6b6f2b536a9702dac3533528574d6f46acd8e2747ba63a0e70e146adba068c93e2979d010baf9aa47a1daf501381620adc59a09e10508aff46e013015e16005000000001976a9148d3164e5ed6f5ae76d7cb3860b31af4f369e775d88ac00000000',
		)
		const sigmas = Sigma.decodeFromScript(tx.outputs[0].lockingScript)
		expect(sigmas.length).toBeGreaterThan(0)
		expect(sigmas[0].data.algorithm).toBe(SigmaAlgorithm.BSM)
		expect(sigmas[0].data.address).toBeTruthy()
	})

	it('data-container mode works', () => {
		const sigma = new Sigma({
			algorithm: SigmaAlgorithm.BSM,
			address: '1ACLHVPVnB8AmLCyD5hPQtPCSCccjiUn7H',
			signature: [1, 2, 3],
			vin: 0,
			valid: true,
		})
		expect(sigma.data.address).toBe('1ACLHVPVnB8AmLCyD5hPQtPCSCccjiUn7H')
		expect(sigma.verify()).toBe(true)
	})
	it('keeps the original script bytes when it signs', () => {
		// OP_PUSHDATA1 for 3 bytes is non-minimal: an ASM round trip rewrites it
		// to a direct push, so the signed bytes would differ from the bytes sent.
		const nonMinimal = Script.fromBinary([
			OP.OP_FALSE,
			OP.OP_RETURN,
			OP.OP_PUSHDATA1,
			3,
			1,
			2,
			3,
		])
		const original = nonMinimal.toBinary()
		const tx = new Transaction(
			1,
			[],
			[{ satoshis: 0, lockingScript: nonMinimal } as TransactionOutput],
		)
		const { signedTx } = Sigma.signTransaction(tx, privateKey)
		const signed = signedTx.outputs[0].lockingScript.toBinary()
		expect(signed.slice(0, original.length)).toEqual(original)
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)
	})

	it('createSignature signs sha256(inputHash || dataHash) as a BSM message', () => {
		const inputHash = Hash.sha256(toArray('input', 'utf8'))
		const dataHash = Hash.sha256(toArray('data', 'utf8'))
		const sigma = Sigma.createSignature(inputHash, dataHash, privateKey)

		const message = Hash.sha256([...inputHash, ...dataHash])
		const sig = Signature.fromCompact(toBase64(sigma.data.signature), 'base64')
		expect(BSM.verify(message, sig, privateKey.toPublicKey())).toBe(true)
		expect(sigma.verifyWithHashes(inputHash, dataHash)).toBe(true)
	})

	it('createSignature + lock(base) verifies like a signed transaction', () => {
		const base = Script.fromASM(`OP_0 OP_RETURN ${toHex(toArray('pushdata1'))}`)
		const txid =
			'810755d937913d4228e1a4d192046d96c0642e2678d6a90e1cb794b0c2aeb78c'
		const tx = new Transaction(
			1,
			[{ sourceTXID: txid, sourceOutputIndex: 0 } as TransactionInput],
			[{ satoshis: 0, lockingScript: base } as TransactionOutput],
		)
		const sigma = Sigma.createSignature(
			Sigma.computeInputHash(tx, 0),
			Sigma.computeDataHash(base),
			privateKey,
		)
		tx.outputs[0].lockingScript = sigma.lock(base)

		const script = tx.outputs[0].lockingScript
		expect(script.toBinary().slice(0, base.toBinary().length)).toEqual(
			base.toBinary(),
		)
		expect(script.chunks.filter((c) => c.op === OP.OP_RETURN)).toHaveLength(1)
		expect(Sigma.decodeFromScript(script)).toHaveLength(1)
		expect(Sigma.verifyTransaction(tx)).toBe(true)
	})
	it('lock(base) uses a trailing bare OP_RETURN as the separator', () => {
		const base = Script.fromASM('OP_0 OP_RETURN')
		const txid =
			'810755d937913d4228e1a4d192046d96c0642e2678d6a90e1cb794b0c2aeb78c'
		const tx = new Transaction(
			1,
			[{ sourceTXID: txid, sourceOutputIndex: 0 } as TransactionInput],
			[{ satoshis: 0, lockingScript: base } as TransactionOutput],
		)
		// Protocol: the data hash covers the bytes before the OP_RETURN.
		const dataHash = Sigma.computeDataHash(base)
		expect(dataHash).toEqual(Hash.sha256([OP.OP_0]))
		const sigma = Sigma.createSignature(
			Sigma.computeInputHash(tx, 0),
			dataHash,
			privateKey,
		)
		tx.outputs[0].lockingScript = sigma.lock(base)

		const bytes = tx.outputs[0].lockingScript.toBinary()
		expect(bytes.slice(0, 3)).toEqual([OP.OP_0, OP.OP_RETURN, 5])
		expect(Sigma.decodeFromScript(tx.outputs[0].lockingScript)).toHaveLength(1)
		expect(Sigma.verifyTransaction(tx)).toBe(true)
	})

	it('signs a P2PKH that ends in a bare OP_RETURN', () => {
		const base = Script.fromBinary([
			...new P2PKH().lock(privateKey.toAddress()).toBinary(),
			OP.OP_RETURN,
		])
		const tx = new Transaction(
			1,
			[],
			[{ satoshis: 1, lockingScript: base } as TransactionOutput],
		)
		const { signedTx } = Sigma.signTransaction(tx, privateKey)
		const script = signedTx.outputs[0].lockingScript
		const baseBytes = base.toBinary()
		const bytes = script.toBinary()
		expect(bytes.slice(0, baseBytes.length)).toEqual(baseBytes)
		// SIGMA follows the OP_RETURN directly, with no `|` push in between.
		expect(bytes[baseBytes.length]).toBe(5)
		expect(Sigma.computeDataHash(script)).toEqual(
			Hash.sha256(baseBytes.slice(0, -1)),
		)
		expect(Sigma.decodeFromScript(script)).toHaveLength(1)
		expect(Sigma.verifyTransaction(signedTx)).toBe(true)
	})
	describe('several instances on one output', () => {
		// Throwaway keys.
		const keys = ['1', '2', '3'].map((k) =>
			PrivateKey.fromHex(k.padStart(64, '0')),
		)
		const anchorTxid =
			'810755d937913d4228e1a4d192046d96c0642e2678d6a90e1cb794b0c2aeb78c'
		const freshTx = () =>
			new Transaction(
				1,
				[
					{
						sourceTXID: anchorTxid,
						sourceOutputIndex: 0,
						unlockingScript: new Script(),
						sequence: 0xffffffff,
					} as TransactionInput,
				],
				[{ satoshis: 1, lockingScript: script } as TransactionOutput],
			)
		const signAll = (n: number) => {
			let tx = freshTx()
			for (let i = 0; i < n; i++) {
				tx = Sigma.signTransaction(tx, keys[i], { sigmaInstance: i }).signedTx
			}
			return tx
		}
		const expectAllValid = (tx: Transaction, n: number) => {
			const lockingScript = tx.outputs[0].lockingScript
			expect(Sigma.countInstances(lockingScript)).toBe(n)
			const sigs = Sigma.parseFromScript(lockingScript)
			for (let i = 0; i < n; i++) {
				expect(sigs[i].address).toBe(keys[i].toAddress())
				expect(Sigma.verifyTransaction(tx, 0, i)).toBe(true)
			}
		}

		for (const n of [2, 3]) {
			it(`signs and verifies ${n} instances, also after a hex round trip`, () => {
				const tx = signAll(n)
				expectAllValid(tx, n)
				expectAllValid(Transaction.fromHex(tx.toHex()), n)
			})
		}

		it('adding an instance leaves the bytes of earlier ones untouched', () => {
			const two = signAll(2).outputs[0].lockingScript.toBinary()
			const three = signAll(3).outputs[0].lockingScript.toBinary()
			expect(three.slice(0, two.length)).toEqual(two)
		})

		it('replaces instance 0 in place; instance 1 then no longer verifies', () => {
			const tx = signAll(2)
			const before = tx.outputs[0].lockingScript.toBinary()
			// Instance 0 is appended straight after the base, behind a `|` push
			// (the base already has an OP_RETURN).
			const sepEnd = script.toBinary().length + 2
			expect(before.slice(sepEnd - 2, sepEnd)).toEqual([1, 0x7c])
			const { signedTx } = Sigma.signTransaction(tx, keys[2], {
				sigmaInstance: 0,
			})
			const lockingScript = signedTx.outputs[0].lockingScript
			const after = lockingScript.toBinary()
			// Everything before instance 0's separator is unchanged.
			expect(after.slice(0, sepEnd)).toEqual(before.slice(0, sepEnd))
			expect(Sigma.countInstances(lockingScript)).toBe(2)
			const sigs = Sigma.parseFromScript(lockingScript)
			expect(sigs[0].address).toBe(keys[2].toAddress())
			expect(sigs[1].address).toBe(keys[1].toAddress())
			expect(Sigma.verifyTransaction(signedTx, 0, 0)).toBe(true)
			// Instance 1 signed the old instance 0 bytes: it must be signed again.
			expect(Sigma.verifyTransaction(signedTx, 0, 1)).toBe(false)
			const { signedTx: resigned } = Sigma.signTransaction(signedTx, keys[1], {
				sigmaInstance: 1,
			})
			expect(Sigma.verifyTransaction(resigned, 0, 0)).toBe(true)
			expect(Sigma.verifyTransaction(resigned, 0, 1)).toBe(true)
		})

		it('refuses an instance past the end', () => {
			expect(() =>
				Sigma.signTransaction(signAll(1), keys[1], { sigmaInstance: 2 }),
			).toThrow(/sigmaInstance 2 is past the end/)
		})
	})
	describe('malformed SIGMA sections are not instances', () => {
		const push = (text: string) => [text.length, ...toArray(text, 'utf8')]
		// OP_0 OP_RETURN "SIGMA" "BSM" <bad field>: a SIGMA header whose
		// address slot is a separator, or an opcode rather than a push.
		const cases = [
			{ name: 'a `|` separator in a field slot', badField: [1, 0x7c] },
			{ name: 'a non-push opcode in a field slot', badField: [OP.OP_DUP] },
		]
		for (const { name, badField } of cases) {
			it(`skips a section with ${name}; every reader agrees`, () => {
				const base = Script.fromBinary([
					OP.OP_0,
					OP.OP_RETURN,
					...push('SIGMA'),
					...push('BSM'),
					...badField,
				])
				const baseBytes = base.toBinary()
				const tx = new Transaction(
					1,
					[],
					[{ satoshis: 0, lockingScript: base } as TransactionOutput],
				)
				expect(Sigma.countInstances(base)).toBe(0)

				const { signedTx } = Sigma.signTransaction(tx, privateKey)
				const script = signedTx.outputs[0].lockingScript
				const bytes = script.toBinary()
				// Appended after a `|` (the base already has an OP_RETURN).
				expect(bytes.slice(0, baseBytes.length + 2)).toEqual([
					...baseBytes,
					1,
					0x7c,
				])

				// Parse, count, decode, hash and verify all see one instance:
				// the appended one.
				expect(Sigma.countInstances(script)).toBe(1)
				expect(Sigma.decodeFromScript(script)).toHaveLength(1)
				const sigs = Sigma.parseFromScript(script)
				expect(sigs).toHaveLength(1)
				expect(sigs[0].address).toBe(privateKey.toAddress())
				// Tokens: OP_0 OP_RETURN SIGMA BSM <bad> | SIGMA ...
				expect(Sigma.findPosition(script, 0)).toBe(6)
				expect(Sigma.computeDataHash(script, 0)).toEqual(Hash.sha256(baseBytes))
				expect(Sigma.computeDataHash(script, 1)).toEqual(Hash.sha256(bytes))
				expect(Sigma.verifyTransaction(signedTx, 0, 0)).toBe(true)

				// Signing agrees on the count: 1 appends, 2 is past the end.
				expect(() =>
					Sigma.signTransaction(signedTx, privateKey2, { sigmaInstance: 2 }),
				).toThrow(/past the end/)
				const { signedTx: two } = Sigma.signTransaction(signedTx, privateKey2, {
					sigmaInstance: 1,
				})
				expect(Sigma.verifyTransaction(two, 0, 0)).toBe(true)
				expect(Sigma.verifyTransaction(two, 0, 1)).toBe(true)

				// Replacing instance 0 rewrites the section the verifier reads,
				// not the malformed header before it.
				const { signedTx: replaced } = Sigma.signTransaction(
					signedTx,
					privateKey2,
					{ sigmaInstance: 0 },
				)
				const after = replaced.outputs[0].lockingScript
				expect(after.toBinary().slice(0, baseBytes.length + 2)).toEqual(
					bytes.slice(0, baseBytes.length + 2),
				)
				expect(Sigma.countInstances(after)).toBe(1)
				expect(Sigma.parseFromScript(after)[0].address).toBe(
					privateKey2.toAddress(),
				)
				expect(Sigma.verifyTransaction(replaced, 0, 0)).toBe(true)
			})
		}
	})
	it('decodeFromScript keeps the BitCom protocol index', () => {
		// OP_0 OP_RETURN MAP SET app x, then `|` SIGMA ...: SIGMA is protocol 1.
		const base = Script.fromASM(
			`OP_0 OP_RETURN ${['1PuQa7K62MiKCtssSLKy1kh56WWU7MtUR5', 'SET', 'app', 'x'].map((t) => toHex(toArray(t))).join(' ')}`,
		)
		const tx = new Transaction(
			1,
			[],
			[{ satoshis: 0, lockingScript: base } as TransactionOutput],
		)
		const script = Sigma.signTransaction(tx, privateKey).signedTx.outputs[0]
			.lockingScript
		const fromBitCom = Sigma.decode(BitCom.decode(script)!)
		const fromScript = Sigma.decodeFromScript(script)
		expect(fromBitCom).toHaveLength(1)
		expect(fromScript).toHaveLength(1)
		expect(fromBitCom[0].data.bitcomIndex).toBe(1)
		expect(fromScript[0].data.bitcomIndex).toBe(fromBitCom[0].data.bitcomIndex)
	})
})
