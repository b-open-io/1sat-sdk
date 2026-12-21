import { describe, expect, it } from 'bun:test'
import { oneSatSourceInput } from '../../src/index'

describe('oneSatSourceInput', () => {
	it('a single 1-sat input lands on output 0', () => {
		expect(oneSatSourceInput([1], [1], 0)).toBe(0)
	})

	it('funding before the name input: the name lands where its satoshi falls', () => {
		// inputs: 5 funding, 1 name → the name's satoshi is the 6th; it lands
		// on output 1 when output 0 holds the 5 funding satoshis.
		expect(oneSatSourceInput([5, 1, 100], [5, 1, 90], 1)).toBe(1)
		// Output 0 starts on the funding input, which is not 1 sat.
		expect(oneSatSourceInput([5, 1, 100], [5, 1, 90], 0)).toBeUndefined()
	})

	it('a name after the change output finds no input (burned into a larger output)', () => {
		// The name's satoshi (position 3) lands inside the 3-sat output 1.
		expect(oneSatSourceInput([3, 1], [1, 3], 0)).toBeUndefined()
		expect(oneSatSourceInput([3, 1], [1, 3], 1)).toBeUndefined()
	})

	it('takes bigint satoshis', () => {
		expect(oneSatSourceInput([2n, 1n], [2n, 1n], 1)).toBe(1)
	})
})
