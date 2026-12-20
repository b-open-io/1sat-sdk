import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { MAP } from '@1sat/templates'
import { validateSubTypeData } from '@1sat/utils'
import { PrivateKey, ProtoWallet, Utils, type WalletInterface } from '@bsv/sdk'
import {
	type MintCollectionInput,
	mintCollection,
} from '../src/collections/index'
import type { OneSatContext } from '../src/types'

// No network: read the MAP record the action builds. The stub wallet has no
// createAction, so the run stops after the locking script is built.

const base64Content = Utils.toBase64(Array.from(new TextEncoder().encode('x')))

function makeCtx(): OneSatContext {
	return {
		wallet: new ProtoWallet(
			PrivateKey.fromRandom(),
		) as unknown as WalletInterface,
		chain: 'main',
		isBaseWallet: true,
	}
}

const mapSet = spyOn(MAP, 'set')
// The action logs the expected createAction failure; keep test output clean.
spyOn(console, 'error').mockImplementation(() => {})
afterEach(() => mapSet.mockClear())

async function mintAndReadSubTypeData(
	input: Omit<MintCollectionInput, 'base64Content' | 'contentType'>,
): Promise<Record<string, unknown>> {
	await mintCollection.execute(makeCtx(), {
		base64Content,
		contentType: 'text/plain',
		...input,
	})
	const map = mapSet.mock.calls[0]?.[0] as Record<string, string> | undefined
	expect(map?.subType).toBe('collection')
	return JSON.parse(map?.subTypeData ?? '{}')
}

describe('mintCollection quantity', () => {
	it('omits the quantity key for an open-ended collection', async () => {
		const subTypeData = await mintAndReadSubTypeData({
			name: 'Gear',
			description: 'Open-ended category',
		})
		expect('quantity' in subTypeData).toBe(false)
		expect(validateSubTypeData('collection', subTypeData as never)).toBe(
			undefined,
		)
	})

	it('writes quantity when given', async () => {
		const subTypeData = await mintAndReadSubTypeData({
			name: 'Heroes',
			description: 'Fixed size',
			quantity: 100,
		})
		expect(subTypeData.quantity).toBe(100)
	})

	for (const quantity of [0, -1, 1.5]) {
		it(`rejects quantity ${quantity}`, async () => {
			const result = await mintCollection.execute(makeCtx(), {
				base64Content,
				contentType: 'text/plain',
				name: 'Bad',
				description: 'Bad',
				quantity,
			})
			expect(result.error).toBe('quantity-must-be-positive')
		})
	}

	it('does not list quantity as required in the input schema', () => {
		const schema = mintCollection.meta.inputSchema as { required: string[] }
		expect(schema.required).not.toContain('quantity')
		const props = (mintCollection.meta.inputSchema as {
			properties: Record<string, { minimum?: number }>
		}).properties
		expect(props.quantity.minimum).toBe(1)
	})
})
