/**
 * The CLI's detached monitor child and the next CLI command have the same
 * wallet file open. A command that starts while the child writes must wait for
 * the lock, not die with `database is locked`.
 */
import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StorageProvider } from '@bsv/wallet-toolbox'
import { StorageBunSqlite } from '../src/storage-bun-sqlite.js'

// Separate process: waiting on a lock blocks this one's event loop, so it
// could never release a lock it held itself.
const HOLDER = `
	import { Database } from 'bun:sqlite'
	const db = new Database(process.env.DB_FILE)
	db.run('PRAGMA journal_mode = WAL')
	db.run('CREATE TABLE held (id INTEGER)')
	db.run('BEGIN IMMEDIATE')
	db.run('INSERT INTO held VALUES (1)')
	console.log('locked')
	setTimeout(() => { db.run('COMMIT'); db.close() }, 500)
`

test('opening a database another process is writing waits for the lock', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'storage-busy-'))
	const filename = join(dir, 'wallet.db')
	const holder = spawn(process.execPath, ['-e', HOLDER], {
		env: { ...process.env, DB_FILE: filename },
		stdio: ['ignore', 'pipe', 'inherit'],
	})
	const exited = once(holder, 'exit')
	try {
		await once(holder.stdout, 'data')
		const storage = new StorageBunSqlite({
			...StorageProvider.createStorageBaseOptions('main'),
			filename,
		})
		try {
			await storage.migrate('busy-wait', '02'.padEnd(66, 'a'))
			expect((await storage.readSettings()).storageName).toBe('busy-wait')
			// The holder's transaction was committed, not bypassed.
			expect(storage.db.query('SELECT id FROM held').all()).toEqual([{ id: 1 }])
		} finally {
			await storage.destroy()
		}
	} finally {
		await exited
		rmSync(dir, { recursive: true, force: true })
	}
})
