/**
 * The OpNS proof of work, as wasm on this thread (`@1sat/actions/opns-miner`).
 * Apart from the package's main entry: it carries the wasm module.
 */

import { OpNS } from '@1sat/templates'
import { Random, Utils } from '@bsv/sdk'
import { POW_WASM } from './wasm.js'

export interface MineSolution {
	/** The winning nonce (32 bytes) */
	nonce: number[]
	/** sha256d(pow ‖ char ‖ nonce): the `pow` of both new mines */
	hash: number[]
}

/**
 * Does the work for one character: `pow` is the mine's 32-byte seed, `char`
 * the character's byte. Rejects with the signal's reason when aborted.
 */
export type MineWork = (
	pow: number[],
	char: number,
	signal?: AbortSignal,
) => Promise<MineSolution>

interface PowExports {
	memory: WebAssembly.Memory
	/** seed 0..32, char 32, nonce 33..65 */
	ptr(): number
	/** 0 = none in count x 256 tries; otherwise the nonce is in the buffer */
	search(count: number): number
}

const MESSAGE_LENGTH = 65
const NONCE_START = 33

/** First blocks per call of `search`; the signal is seen between two calls. */
const BATCH = 1024

/** One wasm instance on this thread. An engine without wasm SIMD throws. */
export async function createMiner(): Promise<{ work: MineWork }> {
	const { instance } = await WebAssembly.instantiate(
		new Uint8Array(Utils.toArray(POW_WASM, 'base64')),
	)
	const { memory, ptr, search } = instance.exports as unknown as PowExports
	const at = ptr()

	const work: MineWork = async (pow, char, signal) => {
		signal?.throwIfAborted()
		// Two miners on one seed never meet: each starts from its own random bytes.
		const message = new Uint8Array([...pow, char, ...Random(32)])
		if (message.length !== MESSAGE_LENGTH) {
			throw new Error('the seed of a mine is 32 bytes')
		}
		for (;;) {
			// The buffer is filled per batch, so jobs can share the instance.
			const buffer = new Uint8Array(memory.buffer, at, MESSAGE_LENGTH)
			buffer.set(message)
			const found = search(BATCH)
			message.set(buffer)
			if (found !== 0) {
				const nonce = Array.from(message.subarray(NONCE_START))
				const hash = OpNS.testSolution(pow, char, nonce)
				if (!hash) throw new Error('the miner answered a nonce that is wrong')
				return { nonce, hash }
			}
			await new Promise((resolve) => setTimeout(resolve, 0))
			signal?.throwIfAborted()
		}
	}
	return { work }
}
