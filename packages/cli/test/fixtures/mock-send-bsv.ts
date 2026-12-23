/**
 * Preload for a CLI run: no network, and `sendBsv` answers MOCK_SEND_RESULT
 * and prints the input it was given on stderr.
 */
import { sendBsv } from '@1sat/actions'

globalThis.fetch = (async () => {
	throw new Error('offline')
}) as unknown as typeof fetch

sendBsv.execute = async (_ctx, input) => {
	console.error(`sendBsv ${JSON.stringify(input)}`)
	return JSON.parse(process.env.MOCK_SEND_RESULT ?? '{}')
}
