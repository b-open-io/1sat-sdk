/**
 * `mineOpns` with the real proof of work over a real toolbox wallet: SQLite
 * storage, and the permission manager an app talks to. The network, the
 * headers and the name overlay are stand-ins; the first mainnet mint
 * (root → 's') is taken as proven, and names are mined from its mine 's'.
 *
 * With `OPNS_FIXTURES=<folder>` the first test writes, as hex, its
 * preparation and first two mints, and somebody else's mint of the first name
 * with its funding (skein-opns `src/fixtures/selfmined/`).
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
	createContext,
	listOpns,
	type MineOpnsRequest,
	type MineProgress,
	mineOpns,
	OPNS_MINE_FUNDING_TAG,
	submitName,
	sweepDeposit,
} from '@1sat/actions'
import { createMiner } from '@1sat/actions/opns-miner'
import { isDepositHeld } from '@1sat/types'
import { StorageBunSqlite } from '@1sat/wallet-node'
import {
	type Beef,
	CachedKeyDeriver,
	MerklePath,
	P2PKH,
	PrivateKey,
	Script,
	Transaction,
	Utils,
	type WalletInterface,
} from '@bsv/sdk'
import {
	StorageProvider,
	Wallet,
	WalletPermissionsManager,
	WalletStorageManager,
} from '@bsv/wallet-toolbox'
import { OpNS } from '../../templates/src/index.js'

const OVERLAY = 'https://names.example'
/** Of any other origin the manager reads the manifest over its own connection. */
const APP = 'localhost'
const ADMIN = 'admin.test'
const MINT = '935e2a477bda8709874c548fda2d504d490891ccfa5f8443705a8b6a3f403fda'
/** Throwaway keys: nothing on the chain was ever locked to them. */
const WALLET_KEY = new PrivateKey(777001)
const SENDER_KEY = new PrivateKey(777002)
const RIVAL_KEY = new PrivateKey(777003)

/** What the name site's manifest asks for, as far as mining uses it. */
const MANIFEST = {
	metanet: {
		groupPermissions: {
			description: 'Mine and keep names',
			protocolPermissions: [
				{
					protocolID: [1, 'opns name'],
					counterparty: 'anyone',
					description: 'Hold your names',
				},
			],
			basketAccess: [
				{
					basket: 'opns',
					description: 'Your names',
					operations: ['list', 'insert', 'remove'],
				},
				{
					basket: '1sat-deposit',
					description: 'Fees set aside',
					operations: ['list', 'insert'],
				},
			],
		},
	},
}

const { work } = await createMiner()
const realFetch = globalThis.fetch
afterEach(() => {
	globalThis.fetch = realFetch
})

type Verdict = 'success' | 'invalidTx' | 'doubleSpend' | 'serviceError'

/** Blocks of the stand-in chain, one transaction each. */
class Chain {
	height = 800000
	readonly roots = new Map<number, string>()
	/** Transactions broadcast, in order. */
	readonly posts: string[] = []
	/** What the next broadcast of a mint answers. */
	verdict: Verdict = 'success'
	/** Called when a mint is broadcast, before it is answered. */
	onMint?: (tx: Transaction) => void
	private readonly bad = new Set<string>()

	prove(tx: Transaction): Transaction {
		this.height++
		tx.merklePath = new MerklePath(this.height, [
			[
				{ offset: 0, hash: tx.id('hex'), txid: true },
				{ offset: 1, duplicate: true },
			],
		])
		this.roots.set(this.height, tx.merklePath.computeRoot(tx.id('hex')))
		return tx
	}

	services(): Record<string, unknown> {
		const tracker = {
			isValidRootForHeight: async () => true,
			currentHeight: async () => 900000,
		}
		return {
			chain: 'main',
			getChainTracker: async () => tracker,
			getHeight: async () => 900000,
			nLockTimeIsFinal: async () => true,
			hashOutputScript: (s: string) => s,
			getHeaderForHeight: async (height: number) => {
				const w = new Utils.Writer()
				w.writeInt32LE(1)
				w.write(new Array(32).fill(0))
				w.write(
					Utils.toArray(
						this.roots.get(height) ?? '00'.repeat(32),
						'hex',
					).reverse(),
				)
				w.writeUInt32LE(1)
				w.writeUInt32LE(0x1d00ffff)
				w.writeUInt32LE(1)
				return w.toArray()
			},
			postBeef: async (beef: Beef, txids: string[]) => {
				const tx = beef.findTxid(txids[txids.length - 1])?.tx
				const isMint = !!tx && !!OpNS.decode(tx.outputs[0].lockingScript)
				if (isMint) this.onMint?.(tx)
				const verdict = isMint ? this.verdict : 'success'
				if (isMint) this.verdict = 'success'
				const refused = verdict !== 'success'
				for (const txid of txids) {
					this.posts.push(txid)
					if (refused) this.bad.add(txid)
				}
				return [
					{
						name: 'fake',
						status: refused ? 'error' : 'success',
						txidResults: txids.map((txid) => ({
							txid,
							status: refused ? 'error' : 'success',
							doubleSpend: verdict === 'doubleSpend',
							serviceError: verdict === 'serviceError',
						})),
					},
				]
			},
			getStatusForTxids: async (txids: string[]) => ({
				name: 'fake',
				status: 'success',
				results: txids.map((txid) => ({
					txid,
					status: this.bad.has(txid) ? 'unknown' : 'known',
					depth: 0,
				})),
			}),
			getMerklePath: async () => ({}),
			getRawTx: async (txid: string) => ({ txid }),
			getValidatedMerklePath: async () => ({}),
		}
	}
}

/** The name overlay: each prefix's mine, the names, and who spent what. */
class Overlay {
	readonly mines = new Map<string, { tx: Transaction; vout: number }>()
	readonly names = new Map<string, { tx: Transaction; vout: number }>()
	readonly spent = new Map<string, string>()
	readonly submitted: string[] = []
	/** Answers the next submit in place of the overlay. */
	next?: () => Response

	private outpointOf(at: { tx: Transaction; vout: number }): string {
		return `${at.tx.id('hex')}.${at.vout}`
	}

	/** Takes a mint; answers the BRC-22 result. */
	take(tx: Transaction): Response {
		const [input] = tx.inputs
		const source = `${input.sourceTXID ?? input.sourceTransaction?.id('hex')}.${input.sourceOutputIndex}`
		const again = OpNS.decode(tx.outputs[0].lockingScript)
		const child = OpNS.decode(tx.outputs[1].lockingScript)
		if (!again || !child) throw new Error('not a mint')
		const by = this.spent.get(source)
		if (by && by !== tx.id('hex')) {
			// The refusal as an instance writes it (skein's standard error body).
			return Response.json(
				{
					status: 'error',
					code: 'ERR_SPENT',
					description: `InputSpent: input ${source} is already spent by ${by}`,
				},
				{ status: 409 },
			)
		}
		const mine = this.mines.get(again.domain)
		const held = by || (mine && this.outpointOf(mine) === source)
		if (held && !by) {
			this.spent.set(source, tx.id('hex'))
			this.mines.set(again.domain, { tx, vout: 0 })
			this.mines.set(child.domain, { tx, vout: 1 })
			this.names.set(child.domain, { tx, vout: 2 })
		}
		return Response.json({
			tm_opns: {
				outputsToAdmit: held ? [0, 1, 2] : [],
				coinsToRetain: held ? [0] : [],
				coinsRemoved: [],
			},
		})
	}

	private mineOf(name: string): Record<string, unknown> | undefined {
		const taken = this.names.get(name)
		if (taken) return { beef: taken.tx.toBEEF(), outputIndex: taken.vout }
		for (let n = name.length; n >= 0; n--) {
			const mine = this.mines.get(name.slice(0, n))
			if (!mine) continue
			return {
				beef: mine.tx.toBEEF(),
				outputIndex: mine.vout,
				context: Utils.toArray(name.slice(0, n), 'utf8'),
			}
		}
	}

	readonly fetch = (async (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const url = String(input instanceof Request ? input.url : input)
		if (url.endsWith('/manifest.json')) return Response.json(MANIFEST)
		if (url === `${OVERLAY}/overlay/lookup`) {
			const { query } = JSON.parse(String(init?.body))
			const found = this.mineOf(query.name)
			return Response.json({
				type: 'output-list',
				outputs: found ? [found] : [],
			})
		}
		if (url === `${OVERLAY}/overlay/submit`) {
			const body = new Uint8Array(await new Response(init?.body).arrayBuffer())
			const tx = Transaction.fromAtomicBEEF(Array.from(body))
			this.submitted.push(tx.id('hex'))
			const { next } = this
			this.next = undefined
			return next ? next() : this.take(tx)
		}
		throw new Error(`no network: ${url}`)
	}) as typeof fetch
}

/** Somebody else's mint of `char` from the overlay's mine of `prefix`. */
async function rivalMint(
	chain: Chain,
	overlay: Overlay,
	prefix: string,
	char: string,
): Promise<Transaction> {
	const at = overlay.mines.get(prefix)
	const mine = at && OpNS.decode(at.tx.outputs[at.vout].lockingScript)
	if (!at || !mine) throw new Error(`no mine ${prefix}`)
	const code = char.charCodeAt(0)
	const { nonce, hash } = await work(mine.pow, code)
	const lock = new P2PKH().lock(RIVAL_KEY.toAddress())
	const funding = new Transaction()
	funding.addOutput({ satoshis: 5000, lockingScript: lock })
	const tx = new Transaction()
	tx.addInput({
		sourceTransaction: at.tx,
		sourceOutputIndex: at.vout,
		unlockingScriptTemplate: OpNS.unlock(code, nonce, lock),
	})
	tx.addInput({
		sourceTransaction: chain.prove(funding),
		sourceOutputIndex: 0,
		unlockingScriptTemplate: new P2PKH().unlock(RIVAL_KEY),
	})
	for (const lockingScript of [
		OpNS.lock(OpNS.claimBit(mine.claimed, code), prefix, hash),
		OpNS.lock([0], prefix + char, hash),
		OpNS.buildInscription(prefix + char, lock),
	]) {
		tx.addOutput({ satoshis: 1, lockingScript })
	}
	await tx.sign()
	return tx
}

async function setUp({ rate = 100, deny = false } = {}) {
	const chain = new Chain()
	const overlay = new Overlay()
	globalThis.fetch = overlay.fetch
	const parent = chain.prove(
		Transaction.fromHex(
			readFileSync(
				join(import.meta.dir, `../../templates/src/opns/testdata/${MINT}.hex`),
				'utf8',
			).trim(),
		),
	)
	overlay.mines.set('', { tx: parent, vout: 0 })
	overlay.mines.set('s', { tx: parent, vout: 1 })
	overlay.names.set('s', { tx: parent, vout: 2 })

	const services = chain.services() as never
	const keyDeriver = new CachedKeyDeriver(WALLET_KEY)
	const options = StorageProvider.createStorageBaseOptions('main')
	options.feeModel = { model: 'sat/kb', value: rate }
	const storage = new StorageBunSqlite({ ...options, filename: ':memory:' })
	await storage.migrate('opns-mine', keyDeriver.identityKey)
	await storage.makeAvailable()
	const manager = new WalletStorageManager(
		keyDeriver.identityKey,
		storage as never,
	)
	await manager.makeAvailable()
	manager.setServices(services)
	const wallet = new Wallet({
		chain: 'main',
		keyDeriver,
		storage: manager,
		services,
	})

	// Six coins of 50,000 sats.
	const prefix = Utils.toBase64([1, 2, 3])
	const funds = new Transaction()
	funds.addInput({
		sourceTXID: '11'.repeat(32),
		sourceOutputIndex: 0,
		unlockingScript: Script.fromHex('51'),
		sequence: 0xffffffff,
	})
	const outputs = []
	for (let i = 0; i < 6; i++) {
		const suffix = Utils.toBase64([9, i])
		const key = new CachedKeyDeriver(SENDER_KEY).derivePublicKey(
			[2, '3241645161d8'],
			`${prefix} ${suffix}`,
			keyDeriver.identityKey,
			false,
		)
		funds.addOutput({
			satoshis: 50000,
			lockingScript: new P2PKH().lock(key.toAddress()),
		})
		outputs.push({
			outputIndex: i,
			protocol: 'wallet payment' as const,
			paymentRemittance: {
				derivationPrefix: prefix,
				derivationSuffix: suffix,
				senderIdentityKey: SENDER_KEY.toPublicKey().toString(),
			},
		})
	}
	chain.prove(funds)
	await wallet.internalizeAction({
		tx: funds.toAtomicBEEF(),
		outputs,
		description: 'fund the test wallet',
	})

	// The app's side of the permission manager; every prompt is counted.
	const spends: number[] = []
	const otherPrompts: string[] = []
	const permissions = new WalletPermissionsManager(wallet, ADMIN, {})
	permissions.bindCallback('onGroupedPermissionRequested', async (r) => {
		await permissions.grantGroupedPermission({
			requestID: r.requestID,
			granted: r.permissions,
			expiry: 0,
		})
	})
	permissions.bindCallback('onSpendingAuthorizationRequested', async (r) => {
		spends.push(r.spending?.satoshis ?? 0)
		if (deny) await permissions.denyPermission(r.requestID)
		else {
			await permissions.grantPermission({
				requestID: r.requestID,
				ephemeral: true,
			})
		}
	})
	for (const event of [
		'onProtocolPermissionRequested',
		'onBasketAccessRequested',
		'onCertificateAccessRequested',
	] as const) {
		permissions.bindCallback(event, async (r) => {
			otherPrompts.push(`${event} ${r.protocolID ?? r.basket}`)
			await permissions.grantPermission({ requestID: r.requestID })
		})
	}
	const as = (originator: string) =>
		new Proxy(
			{},
			{
				get: (_, method: string) => (args: unknown) =>
					(
						permissions as unknown as Record<
							string,
							(args: unknown, originator: string) => unknown
						>
					)[method](args, originator),
			},
		) as WalletInterface
	const app = as(APP)
	await app.waitForAuthentication({})

	const ctx = createContext(app, { chain: 'main' })
	const mine = (name: string, more: Partial<MineOpnsRequest> = {}) =>
		mineOpns.execute(ctx, { name, opnsOverlay: OVERLAY, work, ...more })
	const parked = async () =>
		(
			await wallet.listOutputs({ basket: '1sat-deposit', includeTags: true })
		).outputs.filter((o) => o.spendable)
	return {
		chain,
		overlay,
		ctx,
		wallet,
		admin: createContext(as(ADMIN), { chain: 'main' }),
		mine,
		parked,
		spends,
		otherPrompts,
	}
}

const txOf = (tx: number[]) => Transaction.fromAtomicBEEF(tx)
const namesOf = (r: { minted: Array<{ name: string }> }) =>
	r.minted.map((m) => m.name)

describe('mineOpns', () => {
	test('three characters: one spend prompt, three mints, three rows', async () => {
		const t = await setUp()
		const folder = process.env.OPNS_FIXTURES
		const rival = folder && (await rivalMint(t.chain, t.overlay, 's', 'q'))
		const progress: MineProgress[] = []
		const result = await t.mine('sqzx', { onProgress: (p) => progress.push(p) })

		expect(result.error).toBeUndefined()
		expect(namesOf(result)).toEqual(['sq', 'sqz', 'sqzx'])
		const last = result.minted[2]
		expect(result.txid).toBe(last.txid)
		expect(result.tx).toEqual(last.tx)
		expect(result.overlay?.admitted).toEqual([0, 1, 2])

		// The preparation asks once for the whole cost; no mint asks.
		expect(t.spends).toEqual([5701])
		expect(t.otherPrompts).toEqual([])
		expect(progress.map((p) => `${p.mined} ${p.doing}`)).toEqual([
			'0 asking',
			'1 funding',
			'1 working',
			'1 minting',
			'2 working',
			'2 minting',
			'3 working',
			'3 minting',
		])

		// Broadcast by the wallet, in order, each submitted to the overlay.
		const txids = result.minted.map((m) => m.txid)
		expect(t.chain.posts).toHaveLength(4)
		expect(t.chain.posts.slice(1)).toEqual(txids)
		expect(t.overlay.submitted).toEqual(txids)

		// Each mint spends the mine and its coin whole: no change.
		const prep = txOf(last.tx).inputs[1].sourceTransaction as Transaction
		for (const [i, { tx }] of result.minted.entries()) {
			const minted = txOf(tx)
			expect(minted.inputs).toHaveLength(2)
			expect(minted.inputs[1].sourceTXID ?? '').toBe(prep.id('hex'))
			expect(minted.inputs[1].sourceOutputIndex).toBe(i)
			expect(minted.outputs.map((o) => o.satoshis)).toEqual([1, 1, 1])
			expect(await minted.verify('scripts only')).toBe(true)
		}
		expect(await t.parked()).toEqual([])

		const { outputs } = await listOpns.execute(t.ctx, {})
		expect(
			outputs
				.map((o) => ({
					outpoint: o.outpoint,
					tags: o.tags?.filter((tag) => !tag.startsWith('id:')).sort(),
					id: o.tags?.filter((tag) => tag.startsWith('id:')).length,
					instructions: JSON.parse(o.customInstructions ?? ''),
				}))
				.sort(
					(a, b) => a.instructions.name.length - b.instructions.name.length,
				),
		).toEqual(
			result.minted.map(({ name, txid }) => ({
				outpoint: `${txid}.2`,
				tags: [`name:${name}`, 'opns', 'origin', 'type:application/op-ns'],
				id: 1,
				instructions: {
					protocolID: [1, 'opns name'],
					keyID: name,
					counterparty: 'self',
					name,
				},
			})),
		)

		if (folder && rival) {
			mkdirSync(folder, { recursive: true })
			for (const [name, tx] of Object.entries({
				prep,
				sq: txOf(result.minted[0].tx),
				sqz: txOf(result.minted[1].tx),
				rival,
				'rival-prep': rival.inputs[1].sourceTransaction as Transaction,
			})) {
				writeFileSync(join(folder, `${name}.hex`), `${tx.toHex()}\n`)
			}
		}
	}, 120_000)

	test('a wallet at 10 sat/kB: the surplus comes back as change, no more prompts', async () => {
		const t = await setUp({ rate: 10 })
		const result = await t.mine('sqz')
		expect(result.error).toBeUndefined()
		expect(namesOf(result)).toEqual(['sq', 'sqz'])
		expect(t.spends).toHaveLength(1)
		for (const { tx } of result.minted) {
			expect(txOf(tx).outputs.length).toBeGreaterThan(3)
		}
	}, 120_000)

	test('a wallet at 200 sat/kB: it adds its own coin and asks once more a mint', async () => {
		const t = await setUp({ rate: 200 })
		const result = await t.mine('sqz')
		expect(result.error).toBeUndefined()
		expect(namesOf(result)).toEqual(['sq', 'sqz'])
		expect(t.spends).toHaveLength(3)
	}, 120_000)

	test("the user refuses the spend: the wallet's error, nothing minted", async () => {
		const t = await setUp({ deny: true })
		const result = await t.mine('sq')
		expect(result.error).toBeTruthy()
		expect(result.minted).toEqual([])
		expect(t.chain.posts).toEqual([])
	}, 120_000)

	test('refused before anything is asked', async () => {
		const t = await setUp()
		expect(
			await mineOpns.execute(t.ctx, {
				name: 'sq',
				opnsOverlay: OVERLAY,
			} as MineOpnsRequest),
		).toEqual({ error: 'work-required', minted: [] })
		for (const name of ['', 'Sq', 'a.b', 'é']) {
			expect(await t.mine(name)).toEqual({
				error: 'name-not-mintable',
				minted: [],
			})
		}
		expect(await t.mine('s')).toEqual({ error: 'name-taken', minted: [] })
		t.overlay.mines.clear()
		expect(await t.mine('sq')).toEqual({ error: 'mine-not-found', minted: [] })
		expect(t.spends).toEqual([])
	}, 120_000)

	test('stopped after one mint: what was minted, the other coins stay parked and are swept', async () => {
		const t = await setUp()
		const stop = new AbortController()
		const result = await t.mine('sqzx', {
			signal: stop.signal,
			onProgress: (p) => {
				if (p.mined === 1 && p.doing === 'minting') stop.abort()
			},
		})
		expect(result.error).toBe('stopped')
		expect(result.txid).toBeUndefined()
		expect(namesOf(result)).toEqual(['sq'])
		expect(t.overlay.submitted).toEqual([result.minted[0].txid])

		const parked = await t.parked()
		expect(parked).toHaveLength(2)
		for (const { tags } of parked) {
			expect(tags).toContain(OPNS_MINE_FUNDING_TAG)
			expect(tags).not.toContain('ordlock-funding')
			expect(isDepositHeld(tags, Date.now())).toBe(true)
		}
		expect((await sweepDeposit.execute(t.admin, {})).swept).toBe(0)
		const now = Date.now
		Date.now = () => now() + 6 * 60_000
		try {
			expect((await sweepDeposit.execute(t.admin, {})).swept).toBe(2)
		} finally {
			Date.now = now
		}
		expect(await t.parked()).toEqual([])
	}, 120_000)
})

describe('mineOpns when another miner is in the way', () => {
	test('case 2: the broadcast is refused; the mine is asked again and the coin used again', async () => {
		const t = await setUp()
		const rival = await rivalMint(t.chain, t.overlay, 's', 'a')
		t.chain.verdict = 'invalidTx'
		t.chain.onMint = () => {
			t.chain.onMint = undefined
			t.overlay.take(rival)
		}
		const result = await t.mine('sqz')
		expect(result.error).toBeUndefined()
		expect(namesOf(result)).toEqual(['sq', 'sqz'])
		const [first] = result.minted
		const redone = txOf(first.tx)
		expect(redone.inputs[0].sourceTXID).toBe(rival.id('hex'))
		expect(redone.inputs[1].sourceOutputIndex).toBe(0)
		// One preparation, the refused mint, two mints.
		expect(t.chain.posts).toHaveLength(4)
		expect(await t.parked()).toEqual([])
		// The rival's character makes the mine, and so the redone mint, some
		// bytes larger than its coin was sized for: the wallet adds an input of
		// its own, which it asks for.
		expect(t.spends).toHaveLength(2)
		expect(t.spends[1]).toBeLessThan(100)
	}, 120_000)

	test('case 3: a double spend the wallet cannot confirm stops the run', async () => {
		const t = await setUp()
		t.chain.verdict = 'doubleSpend'
		const result = await t.mine('sqz')
		expect(result.error).toStartWith('broadcast-unknown: the mint of sq ')
		expect(result.error).toContain('serviceError')
		expect(result.minted).toEqual([])
		expect(t.overlay.submitted).toEqual([])
		// The wallet holds the mint's coin; the other one stays parked.
		expect(await t.parked()).toHaveLength(1)
	}, 120_000)

	test("case 4 as an instance answers it: the client drops the 409's text, so the run stops", async () => {
		const t = await setUp()
		const rival = await rivalMint(t.chain, t.overlay, 's', 'a')
		// The rival is taken after our question, before our submit.
		t.chain.onMint = () => {
			t.overlay.take(rival)
		}
		const result = await t.mine('sqz')
		// BaseClient reads `message`, `error` and `detail`; the refusal's text is
		// in `description`.
		expect(result.minted[0].overlay?.error).not.toContain('InputSpent')
		expect(result.error).toStartWith('overlay-unanswered: sq is minted')
		expect(namesOf(result)).toEqual(['sq'])
	}, 120_000)

	test('case 4: the overlay holds a rival and its text is read: done again, one more preparation', async () => {
		const t = await setUp()
		const rival = await rivalMint(t.chain, t.overlay, 's', 'a')
		t.overlay.next = () => {
			t.overlay.take(rival)
			return Response.json(
				{
					status: 'error',
					message: `InputSpent: input ${MINT}.1 is already spent by ${rival.id('hex')}`,
				},
				{ status: 409 },
			)
		}
		const result = await t.mine('sqz')
		expect(result.error).toBeUndefined()
		expect(namesOf(result)).toEqual(['sq', 'sq', 'sqz'])
		expect(result.minted[0].overlay?.error).toStartWith('InputSpent')
		expect(result.minted[0].overlay?.admitted).toEqual([])
		expect(txOf(result.minted[1].tx).inputs[0].sourceTXID).toBe(rival.id('hex'))
		expect(t.spends).toHaveLength(2)
		expect(await t.parked()).toEqual([])
	}, 120_000)

	test('case 5: the overlay does not hold the mine we spent: done again', async () => {
		const t = await setUp()
		const rival = await rivalMint(t.chain, t.overlay, 's', 'a')
		t.overlay.next = () => {
			t.overlay.take(rival)
			return Response.json({
				tm_opns: { outputsToAdmit: [], coinsToRetain: [], coinsRemoved: [] },
			})
		}
		const result = await t.mine('sq')
		expect(result.error).toBeUndefined()
		expect(namesOf(result)).toEqual(['sq', 'sq'])
		expect(result.txid).toBe(result.minted[1].txid)
		expect(result.minted[0].overlay?.note).toBeTruthy()
	}, 120_000)

	test('case 7: the overlay still names the refused mine: stop', async () => {
		const t = await setUp()
		t.chain.verdict = 'invalidTx'
		const result = await t.mine('sqz')
		expect(result.error).toStartWith('mine-spent: ')
		expect(result.minted).toEqual([])
		expect(t.spends).toHaveLength(1)
		expect(await t.parked()).toHaveLength(2)
	}, 120_000)

	test('case 8: somebody took the wanted name: stop, the names on the way are kept', async () => {
		const t = await setUp()
		let mints = 0
		t.chain.onMint = () => {
			if (++mints === 1) return
			t.chain.verdict = 'invalidTx'
			t.overlay.names.set('sqz', t.overlay.names.get('s') as never)
		}
		const result = await t.mine('sqz')
		expect(result.error).toBe('name-taken')
		expect(namesOf(result)).toEqual(['sq'])
	}, 120_000)

	test('the overlay does not answer: stop, and the mint can be submitted again', async () => {
		const t = await setUp()
		t.overlay.next = () => {
			throw new Error('unreachable')
		}
		const result = await t.mine('sqz')
		expect(result.error).toStartWith('overlay-unanswered: sq is minted')
		expect(result.txid).toBeUndefined()
		expect(namesOf(result)).toEqual(['sq'])
		expect(result.minted[0].overlay).toEqual({
			admitted: [],
			error: 'unreachable',
		})
		const steak = await submitName(OVERLAY, result.minted[0].tx)
		expect(steak.tm_opns.outputsToAdmit).toEqual([0, 1, 2])
		// Mining goes on from there.
		expect(namesOf(await t.mine('sqz'))).toEqual(['sqz'])
	}, 120_000)
})
