import { describe, expect, it } from 'bun:test'
import {
	LEGACY_ONESAT_PROTOCOL,
	ONESAT_PROTOCOL,
	ONESAT_V0_PROTOCOL,
} from '@1sat/types'
import { SYNC_PROTOCOLS } from './index.js'

describe('address sync protocol coverage', () => {
	it('checks new, previous plain-level-0 and legacy p-protocol derivations', () => {
		expect(SYNC_PROTOCOLS).toEqual([
			ONESAT_PROTOCOL,
			ONESAT_V0_PROTOCOL,
			LEGACY_ONESAT_PROTOCOL,
		])
		expect(ONESAT_PROTOCOL).toEqual([1, 'onesat'])
		expect(ONESAT_V0_PROTOCOL).toEqual([0, 'onesat'])
		expect(LEGACY_ONESAT_PROTOCOL).toEqual([0, 'p 1sat'])
	})
})
