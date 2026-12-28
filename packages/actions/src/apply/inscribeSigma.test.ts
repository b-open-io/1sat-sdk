import { describe, expect, it } from 'bun:test'
import { BAP_BASKET, ORDINALS_BASKET } from '@1sat/types'
import {
	type CreateActionArgs,
	type CreateActionResult,
	type ListOutputsArgs,
	type ListOutputsResult,
	type LockingScript,
	P2PKH,
	PrivateKey,
	ProtoWallet,
	Script,
	Transaction,
	type WalletInterface,
} from '@bsv/sdk'
import { embellishCreateActionArgs } from '../pipeline/runPipeline.js'
import { appendSigmaPlaceholder } from '../signing/sigma.js'

class StubWallet extends ProtoWallet {
	created: CreateActionArgs[] = []

	constructor(private readonly fundingKey: PrivateKey) {
		super(new PrivateKey(9003))
	}

	async listOutputs(args: ListOutputsArgs): Promise<ListOutputsResult> {
		if (args.basket === BAP_BASKET) {
			return {
				totalOutputs: 1,
				outputs: [
					{
						outpoint: `${'aa'.repeat(32)}.0`,
						satoshis: 1,
						spendable: true,
						tags: ['type:id', 'seq:1'],
					},
				],
			}
		}
		return { totalOutputs: 0, outputs: [] }
	}

	async createAction(args: CreateActionArgs): Promise<CreateActionResult> {
		this.created.push(args)
		const tx = new Transaction()
		const fund = new Transaction()
		fund.addOutput({
			satoshis: 1_000_000,
			lockingScript: new P2PKH().lock(this.fundingKey.toAddress()),
		})
		tx.addInput({
			sourceTransaction: fund,
			sourceOutputIndex: 0,
			unlockingScriptTemplate: new P2PKH().unlock(this.fundingKey),
		})
		for (const output of args.outputs ?? []) {
			tx.addOutput({
				satoshis: output.satoshis,
				lockingScript: Script.fromHex(output.lockingScript) as LockingScript,
			})
		}
		await tx.sign()
		return { txid: tx.id('hex'), tx: tx.toAtomicBEEF() }
	}
}

const asWallet = (wallet: StubWallet) => wallet as unknown as WalletInterface

describe('Sigma preparation records', () => {
	it('ignores a caller-supplied legacy spend property', async () => {
		const wallet = new StubWallet(new PrivateKey(9002))
		const walletInterface = asWallet(wallet)
		const placeholder = await appendSigmaPlaceholder(
			{ wallet: walletInterface, chain: 'main', isBaseWallet: true },
			new P2PKH().lock(new PrivateKey(9004).toAddress()),
		)
		const args = {
			description: 'Sigma inscription',
			inputs: [],
			outputs: [
				{
					lockingScript: placeholder.toHex(),
					satoshis: 1,
					outputDescription: 'Inscription',
					basket: ORDINALS_BASKET,
					tags: [],
				},
			],
			labels: [],
			__pendingResolvedSpends: [
				{
					outpoint: `${'ff'.repeat(32)}.0`,
					customInstructions: '{"keyID":"caller-supplied"}',
				},
			],
		} as unknown as CreateActionArgs

		const result = await embellishCreateActionArgs(walletInterface, args, [])

		expect(result.resolvedSpends).toHaveLength(1)
		const [record] = result.resolvedSpends
		expect(record.outpoint).toBe(result.args.inputs?.[0].outpoint)
		expect(JSON.parse(record.customInstructions ?? '{}').keyID).toMatch(
			/^anchor-/,
		)
		expect(result.args.inputs).toHaveLength(1)
		expect(result.args.outputs?.[0].lockingScript).not.toBe(placeholder.toHex())
	})
})
