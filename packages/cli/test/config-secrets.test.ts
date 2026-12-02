import { describe, expect, test } from 'bun:test'
import { isSecretConfigKey, maskSecrets } from '../src/commands/config.js'

describe('config secret masking', () => {
	test('recognizes database and Redis URL paths', () => {
		for (const path of [
			'server.storage.dbUrl',
			'server.messagebox.dbUrl',
			'server.sessionStore.redisUrl',
		]) {
			expect(isSecretConfigKey(path)).toBe(true)
		}
		for (const path of [
			'server.storage.provider',
			'server.messagebox.walletStorageUrl',
			'stackUrl',
			'chain',
		]) {
			expect(isSecretConfigKey(path)).toBe(false)
		}
	})

	test('masks secret values and leaves the rest', () => {
		const masked = maskSecrets(
			{
				chain: 'main',
				stackUrl: 'https://api.1sat.app',
				server: {
					storage: { provider: 'pg', dbUrl: 'postgres://u:p@h/db' },
					sessionStore: { redisUrl: 'redis://:p@h:6379', ttlSeconds: 60 },
				},
			},
			'',
		)
		expect(masked).toEqual({
			chain: 'main',
			stackUrl: 'https://api.1sat.app',
			server: {
				storage: { provider: 'pg', dbUrl: '(set, hidden)' },
				sessionStore: { redisUrl: '(set, hidden)', ttlSeconds: 60 },
			},
		})
	})
})
