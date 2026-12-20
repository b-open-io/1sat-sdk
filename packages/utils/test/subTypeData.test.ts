import { describe, expect, it } from 'bun:test'
import { validateSubTypeData } from '../src/index'

const base = { description: 'Alchema Gear', rarityLabels: [], traits: {} }

describe('validateSubTypeData collection quantity', () => {
	it('accepts a collection without quantity (open-ended)', () => {
		expect(validateSubTypeData('collection', base)).toBeUndefined()
	})

	it('accepts a positive integer quantity', () => {
		expect(
			validateSubTypeData('collection', { ...base, quantity: 10 }),
		).toBeUndefined()
	})

	for (const quantity of [0, -1, 1.5, null]) {
		it(`rejects quantity ${quantity}`, () => {
			expect(
				validateSubTypeData('collection', {
					...base,
					quantity: quantity as number,
				})?.message,
			).toBe('Collection quantity must be a positive integer')
		})
	}
})
