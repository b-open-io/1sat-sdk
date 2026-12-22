import { describe, expect, test } from 'bun:test'
import { handleDeliveryReport } from '../src/commands/opns-delivery.js'

describe('a handle send report', () => {
	const failed = {
		txid: 'ab'.repeat(32),
		tx: [1, 2, 3],
		error: 'delivery-failed: messagebox down',
	}

	test('a failed delivery keeps the txid, the tx and the command that delivers again', () => {
		expect(handleDeliveryReport(failed, false)).toEqual({
			data: {
				error: 'delivery-failed: messagebox down',
				txid: 'ab'.repeat(32),
				tx: '010203',
				again: `1sat opns deliver --txid ${'ab'.repeat(32)}`,
			},
			failed: true,
		})
		expect(handleDeliveryReport(failed, true)).toEqual({
			data: { ...failed, again: `1sat opns deliver --txid ${'ab'.repeat(32)}` },
			failed: true,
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
		expect(handleDeliveryReport({ error: 'handle-required' }, false)).toEqual({
			data: { error: 'handle-required' },
			failed: true,
		})
	})
})
