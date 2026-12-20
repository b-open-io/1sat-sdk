import { StorageKnex, type StorageProviderOptions } from '@bsv/wallet-toolbox'
import knex from 'knex'

/** Migrations only StoragePg recorded; the conversion script removes them. */
const STORAGE_PG_ONLY_MIGRATIONS = [
	'2026-04-20-001 add transactions userId index',
	'2026-04-20-002 add outputs userId index',
	'2026-09-30-001 unique sync state per storage identity',
	'2026-09-30-002 re-file legacy p 1sat baskets',
]

export interface StorageKnexPgOptions extends StorageProviderOptions {
	/** Postgres connection URL — e.g. `postgres://user:pass@host/db`. */
	dbUrl: string
	/** Optional pool size override. */
	pool?: { min?: number; max?: number }
}

/**
 * Toolbox `StorageKnex` on a Postgres knex, plus the usage measurement
 * `@1sat/wallet-server` account routes need.
 */
export class StorageKnexPg extends StorageKnex {
	constructor(options: StorageKnexPgOptions) {
		const { dbUrl, pool, ...providerOptions } = options
		super({
			...providerOptions,
			knex: knex({
				client: 'pg',
				connection: { connectionString: dbUrl },
				pool,
			}),
		})
	}

	/**
	 * Refuses a database still in the old `StoragePg` (wallet-node 0.0.x)
	 * layout before knex runs: such a database must be converted with
	 * `scripts/migrations/2026-10-01-storagepg-to-storageknex.sql` first.
	 * Without this check knex fails with an opaque "migration directory is
	 * corrupt" error.
	 */
	override async migrate(
		storageName: string,
		storageIdentityKey: string,
	): Promise<string> {
		if (await this.knex.schema.hasTable('knex_migrations')) {
			const rows = await this.knex('knex_migrations')
				.select('name')
				.whereIn('name', STORAGE_PG_ONLY_MIGRATIONS)
			if (rows.length > 0) {
				throw new Error(
					'This database was created by StoragePg (@1sat/wallet-node 0.0.x) and has not been converted. ' +
						'Run scripts/migrations/2026-10-01-storagepg-to-storageknex.sql from the 1sat-sdk repository on it first. ' +
						`StoragePg migrations found: ${rows.map((r: { name: string }) => r.name).join(', ')}`,
				)
			}
		}
		return super.migrate(storageName, storageIdentityKey)
	}

	/**
	 * Stored bytes for one user, for wallet-server accounts metering. Same
	 * accounting as `StorageBunSqlite.measureUsedBytes`: shared proven_txs and
	 * proven_tx_reqs rows count for every user whose transactions reference them.
	 */
	async measureUsedBytes(userId: number): Promise<number> {
		const result = await this.knex.raw<{ rows: { total: string | number }[] }>(
			`SELECT
				(SELECT COALESCE(SUM(COALESCE(OCTET_LENGTH("rawTx"), 0) + COALESCE(OCTET_LENGTH("inputBEEF"), 0)), 0)
				 FROM transactions WHERE "userId" = :userId)
				+ (SELECT COALESCE(SUM(COALESCE(OCTET_LENGTH(pt."rawTx"), 0) + COALESCE(OCTET_LENGTH(pt."merklePath"), 0)), 0)
				 FROM proven_txs pt
				 INNER JOIN transactions t ON t."provenTxId" = pt."provenTxId"
				 WHERE t."userId" = :userId)
				+ (SELECT COALESCE(SUM(COALESCE(OCTET_LENGTH(ptr."rawTx"), 0) + COALESCE(OCTET_LENGTH(ptr."inputBEEF"), 0)), 0)
				 FROM proven_tx_reqs ptr
				 INNER JOIN transactions t ON t.txid = ptr.txid
				 WHERE t."userId" = :userId)
				+ (SELECT COALESCE(SUM(COALESCE("scriptLength", OCTET_LENGTH("lockingScript"), 0)), 0)
				 FROM outputs WHERE "userId" = :userId)
				AS total`,
			{ userId },
		)
		return Number(result.rows[0]?.total ?? 0)
	}
}
