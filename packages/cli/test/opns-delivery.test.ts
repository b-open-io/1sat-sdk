import { describe, expect, test } from 'bun:test'
import { handleDeliveryReport } from '../src/commands/opns-delivery.js'

describe('a handle send report', () => {
	const AGAIN = `1sat opns deliver --txid ${'ab'.repeat(32)} --to <handle>`
	const steak = { tm_opns: { outputsToAdmit: [0], coinsToRetain: [] } }
	const failed = {
		txid: 'ab'.repeat(32),
		tx: [1, 2, 3],
		overlay: { admitted: [0], steak },
		error: 'delivery-failed: messagebox down',
	}

	test('a failed notice keeps the txid, the overlay answer, the tx and the command that sends it again', () => {
		expect(handleDeliveryReport(failed, false)).toEqual({
			data: {
				error: 'delivery-failed: messagebox down',
				txid: 'ab'.repeat(32),
				overlay: steak,
				tx: '010203',
				again: AGAIN,
			},
			failed: true,
		})
		expect(handleDeliveryReport(failed, true)).toEqual({
			data: { ...failed, again: AGAIN },
			failed: true,
		})
	})

	test('the overlay took nothing, the recipient told: what it said and the tx, not a failure', () => {
		expect(
			handleDeliveryReport(
				{
					txid: 'cd'.repeat(32),
					tx: [1],
					overlay: { admitted: [], error: 'overlay down' },
					delivered: 'envelope',
				},
				false,
			),
		).toEqual({
			data: {
				txid: 'cd'.repeat(32),
				overlay: 'overlay down',
				tx: '01',
				delivered: 'envelope',
			},
			failed: false,
		})
	})

	test('delivered: the txid; nothing built: the error only', () => {
		expect(
			handleDeliveryReport(
				{ txid: 'cd'.repeat(32), tx: [1], delivered: 'envelope' },
				false,
			),
		).toEqual({
			data: { txid: 'cd'.repeat(32), delivered: 'envelope' },
			failed: false,
		})
		expect(handleDeliveryReport({ error: 'services-required' }, false)).toEqual(
			{
				data: { error: 'services-required' },
				failed: true,
			},
		)
	})
})
