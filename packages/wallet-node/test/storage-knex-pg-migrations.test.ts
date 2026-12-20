/**
 * StorageKnexPg.migrate on a fresh database and on an unconverted 0.0.x StoragePg one.
 * Runs only when WALLET_NODE_PG_URL points at a Postgres server where the test
 * may create and drop databases, e.g. `postgres://postgres@127.0.0.1:55433/postgres`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { PrivateKey } from '@bsv/sdk'
import { KnexMigrations, StorageProvider } from '@bsv/wallet-toolbox'
import knex from 'knex'
import pg from 'pg'
import { StorageKnexPg } from '../src/index.js'

const serverUrl = process.env.WALLET_NODE_PG_URL
const stamp = Date.now()
const freshDb = `wallet_node_migrate_fresh_${stamp}`
const legacyDb = `wallet_node_migrate_legacy_${stamp}`

// Completed in knex_migrations by @1sat/wallet-node 0.0.x StoragePg; the
// toolbox migration source has none of them.
const LEGACY_MIGRATIONS = [
	'2026-04-20-001 add transactions userId index',
	'2026-04-20-002 add outputs userId index',
	'2026-09-30-001 unique sync state per storage identity',
	'2026-09-30-002 re-file legacy p 1sat baskets',
]

function databaseUrl(name: string): string {
	const url = new URL(serverUrl as string)
	url.pathname = `/${name}`
	return url.toString()
}

async function admin(sql: string): Promise<void> {
	const client = new pg.Client({ connectionString: serverUrl })
	await client.connect()
	try {
		await client.query(sql)
	} finally {
		await client.end()
	}
}

describe.skipIf(!serverUrl)('StorageKnexPg.migrate', () => {
	beforeAll(async () => {
		await admin(`CREATE DATABASE ${freshDb}`)
		await admin(`CREATE DATABASE ${legacyDb}`)
	})

	afterAll(async () => {
		await admin(`DROP DATABASE IF EXISTS ${freshDb}`)
		await admin(`DROP DATABASE IF EXISTS ${legacyDb}`)
	})

	test('migrates a fresh database', async () => {
		const storageIdentityKey = PrivateKey.fromRandom().toPublicKey().toString()
		const storage = new StorageKnexPg({
			...StorageProvider.createStorageBaseOptions('test'),
			dbUrl: databaseUrl(freshDb),
		})
		try {
			await storage.migrate('test storage', storageIdentityKey)
			const settings = await storage.makeAvailable()
			expect(settings.dbtype).toBe('Postgres')
			// A second run finds nothing to do.
			await storage.migrate('test storage', storageIdentityKey)
		} finally {
			await storage.destroy()
		}
	})

	test('names the conversion script for an unconverted 0.0.x StoragePg database', async () => {
		const storageIdentityKey = PrivateKey.fromRandom().toPublicKey().toString()

		// Build a schema with the toolbox source, then record the StoragePg-only
		// migrations as done, as an unconverted 0.0.x database has them.
		const db = knex({
			client: 'pg',
			connection: { connectionString: databaseUrl(legacyDb) },
		})
		try {
			await db.migrate.latest({
				migrationSource: new KnexMigrations(
					'test',
					'test storage',
					storageIdentityKey,
					1024,
				),
			})
			const { max } = (await db('knex_migrations')
				.max('batch as max')
				.first()) as {
				max: number
			}
			await db('knex_migrations').insert(
				LEGACY_MIGRATIONS.map((name) => ({
					name,
					batch: max,
					migration_time: new Date(),
				})),
			)
		} finally {
			await db.destroy()
		}

		await expect(
			makeStorageAndClose(legacyDb, storageIdentityKey),
		).rejects.toThrow('2026-10-01-storagepg-to-storageknex.sql')
	})
})

async function makeStorageAndClose(
	database: string,
	storageIdentityKey: string,
): Promise<string> {
	const storage = new StorageKnexPg({
		...StorageProvider.createStorageBaseOptions('test'),
		dbUrl: databaseUrl(database),
	})
	try {
		return await storage.migrate('test storage', storageIdentityKey)
	} finally {
		await storage.destroy()
	}
}
