import { describe, expect, test } from 'bun:test'
import { Hash, ProtoWallet, Utils } from '@bsv/sdk'
import { getAuthToken } from '../src/signing/authToken'
import { createLocalContext } from './localContext'

describe('getAuthToken', () => {
	test('produces valid BRC-77 auth token', async () => {
		const ctx = createLocalContext()
		const result = await getAuthToken.execute(ctx, {
			requestPath: '/api/v1/test',
			body: '{"hello":"world"}',
		})
		expect(result.error).toBeUndefined()
		expect(result.authToken).toBeDefined()
		const parts = result.authToken!.split('|')
		expect(parts).toHaveLength(5)
		expect(parts[1]).toBe('brc77')
		expect(parts[3]).toBe('/api/v1/test')
	})

	test('signs a token that verifies against the sender key', async () => {
		const ctx = createLocalContext()
		const result = await getAuthToken.execute(ctx, {
			requestPath: '/api/v1/test',
			body: '{"hello":"world"}',
			timestamp: '2026-01-01T00:00:00.000Z',
		})
		expect(result.error).toBeUndefined()
		const [senderPubKey, , timestamp, requestPath, signatureBase64] =
			result.authToken!.split('|')
		const envelope = Utils.toArray(signatureBase64, 'base64')
		expect(Utils.toHex(envelope.slice(4, 37))).toBe(senderPubKey)
		const keyID = Utils.toBase64(envelope.slice(38, 70))
		const bodyHash = Utils.toHex(
			Hash.sha256(Utils.toArray('{"hello":"world"}', 'utf8')),
		)
		const { valid } = await new ProtoWallet('anyone').verifySignature({
			protocolID: [2, 'message signing'],
			keyID,
			counterparty: senderPubKey,
			data: Utils.toArray(`${requestPath}|${timestamp}|${bodyHash}`, 'utf8'),
			signature: envelope.slice(70),
		})
		expect(valid).toBe(true)
	})

	test('works without body', async () => {
		const ctx = createLocalContext()
		const result = await getAuthToken.execute(ctx, {
			requestPath: '/api/v1/test',
		})
		expect(result.error).toBeUndefined()
		expect(result.authToken).toBeDefined()
	})
})
