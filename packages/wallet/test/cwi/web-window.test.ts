import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'
import type { WebCWIError, WebCWIState } from '../../src/cwi/index'
import { createWebCWI } from '../../src/cwi/web'

const WALLET = 'https://wallet.example'
const APP = 'https://app.example'
const WINDOW_NAME = `1sat-wallet ${WALLET} for ${APP}`

type Message = Record<string, unknown> & { id: string; call?: string }

/** A wallet window as the app sees it: another origin once it has loaded. */
class FakeWalletWindow {
	closed = false
	href = 'about:blank'
	loads: string[] = []
	received: { message: Message; targetOrigin: string }[] = []
	parent: unknown = this
	opener: unknown

	get location() {
		const self = this
		return {
			get href() {
				if (self.href !== 'about:blank') throw new Error('SecurityError')
				return self.href
			},
			replace(url: string) {
				self.href = url
				self.loads.push(url)
			},
		}
	}
	postMessage(message: Message, targetOrigin: string) {
		this.received.push({ message: structuredClone(message), targetOrigin })
	}
	close() {
		this.closed = true
	}
	calls(): Message[] {
		return this.received
			.map((entry) => entry.message)
			.filter((message) => message.isInvocation === true)
	}
}

/** One site's tab group: windows by name, outliving the site's page. */
class FakeBrowser {
	readonly windows = new Map<string, FakeWalletWindow>()
	readonly opens: string[] = []
	active = true
	blocked = false
	private handlers = new Map<string, Set<(event: MessageEvent) => void>>()
	private listeners = (type: string) => {
		const existing = this.handlers.get(type) ?? new Set()
		this.handlers.set(type, existing)
		return existing
	}
	page: Record<string, unknown> = {}

	loadPage(document: object = { requestStorageAccess: async () => {} }) {
		this.handlers.clear()
		const previous = this.page
		this.page = {
			addEventListener: (
				type: string,
				handler: (event: MessageEvent) => void,
			) => this.listeners(type).add(handler),
			removeEventListener: (
				type: string,
				handler: (event: MessageEvent) => void,
			) => this.listeners(type).delete(handler),
			location: { origin: APP },
			screen: { width: 1200, height: 900 },
			open: (url: string, name: string) => {
				this.opens.push(url)
				if (this.blocked) return null
				const existing = this.windows.get(name)
				if (existing && !existing.closed) return existing
				const opened = new FakeWalletWindow()
				opened.opener = this.page
				this.windows.set(name, opened)
				return opened
			},
		}
		// The browser keeps one WindowProxy for the tab across reloads.
		for (const opened of this.windows.values())
			if (opened.opener === previous) opened.opener = this.page
		define('window', this.page)
		define('document', document)
		define('navigator', { userActivation: { isActive: this.active } })
	}
	tap(isActive: boolean) {
		this.active = isActive
		define('navigator', { userActivation: { isActive } })
	}
	get wallet(): FakeWalletWindow {
		const [wallet] = [...this.windows.values()].filter((w) => !w.closed)
		if (!wallet) throw new Error('no wallet window')
		return wallet
	}
	emit(data: unknown, from: { origin?: string; source?: unknown } = {}) {
		const event = {
			data: structuredClone(data),
			origin: from.origin ?? WALLET,
			source: from.source ?? this.wallet,
		} as unknown as MessageEvent
		for (const handler of [...this.listeners('message')]) handler(event)
	}
	/** The person came back to this page, which the browser had kept whole. */
	comeBack() {
		const event = { persisted: true } as unknown as MessageEvent
		for (const handler of [...this.listeners('pageshow')]) handler(event)
	}
	hellos(): unknown[] {
		return this.wallet.received.flatMap(({ message }) =>
			message.cwiHello ? [message.cwiHello] : [],
		)
	}
	state(
		status: string,
		instance: string | undefined = 'one',
		hasPermission = false,
		busy = false,
	) {
		this.emit({
			type: 'CWI',
			cwiState: { status, instance, hasPermission, busy },
		})
	}
	answer(call: Message | undefined, result: unknown) {
		this.emit({
			type: 'CWI',
			isInvocation: false,
			id: call?.id,
			status: 'success',
			result,
		})
	}
}

const originals = {
	window: globalThis.window,
	document: globalThis.document,
	navigator: globalThis.navigator,
}
const define = (name: string, value: unknown) =>
	Object.defineProperty(globalThis, name, {
		configurable: true,
		writable: true,
		value,
	})
const settle = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve()
}
const failure = (promise: Promise<unknown>): Promise<WebCWIError> =>
	promise.then(
		() => {
			throw new Error('expected a rejection')
		},
		(error) => error,
	)

let browser: FakeBrowser
beforeEach(() => {
	jest.useFakeTimers()
	browser = new FakeBrowser()
	browser.loadPage()
})
afterEach(() => {
	// Leaves no window behind for the next test's page.
	for (const opened of browser.windows.values()) opened.closed = true
	jest.useRealTimers()
	for (const [name, value] of Object.entries(originals)) define(name, value)
})

describe('choosing the wallet window', () => {
	it('opens it in Safari, which has storage access for cookies only', () => {
		const connection = createWebCWI({ walletUrl: WALLET })
		const loaded = new URL(browser.wallet.loads[0] ?? '')
		expect(loaded.origin + loaded.pathname).toBe(`${WALLET}/wallet/cwi/window`)
		expect(loaded.searchParams.get('origin')).toBe(APP)
		connection.destroy()
	})

	it('keeps the iframe where storage access reaches a BroadcastChannel', () => {
		const added: { src?: string }[] = []
		browser.loadPage({
			requestStorageAccess: async (types: { BroadcastChannel?: boolean }) => {
				if (!types.BroadcastChannel) throw new Error('nothing asked for')
			},
			createElement: () => ({ setAttribute() {}, style: {} }),
			body: { appendChild: (element: { src?: string }) => added.push(element) },
		})
		const connection = createWebCWI({ walletUrl: WALLET })
		expect(browser.opens).toEqual([])
		expect(added.map(({ src }) => src)).toEqual([`${WALLET}/wallet/cwi`])
		connection.destroy()
	})

	it('uses a custom wallet host on the one path it is known to serve', () => {
		const connection = createWebCWI({ walletUrl: WALLET, iframePath: '/cwi' })
		expect(new URL(browser.wallet.loads[0] ?? '').pathname).toBe('/cwi')
		connection.destroy()
	})
})

describe('opening', () => {
	it('never opens a window without a tap', async () => {
		browser.tap(false)
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		const failed = failure(wallet.getVersion({}))
		jest.advanceTimersByTime(5_000)
		expect(await failed).toMatchObject({ code: 'blocked' })
		expect(browser.opens).toEqual([])
	})

	it('reports a window the browser blocked', async () => {
		browser.blocked = true
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		expect(await failure(wallet.getVersion({}))).toMatchObject({
			code: 'blocked',
			outcomeUnknown: false,
		})
	})

	it('sends nothing until the wallet reports, then only to its origin', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		const version = wallet.getVersion({})
		await settle()
		expect(browser.wallet.received).toEqual([])
		browser.state('unlocked')
		await settle()
		expect(browser.wallet.calls()).toHaveLength(1)
		for (const { targetOrigin } of browser.wallet.received)
			expect(targetOrigin).toBe(WALLET)
		browser.answer(browser.wallet.calls()[0], { version: 'v' })
		expect(await version).toEqual({ version: 'v' } as never)
	})

	it('gives up on a window that never answers, and tries it again', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		const first = failure(wallet.getVersion({}))
		jest.advanceTimersByTime(60_000)
		expect(await first).toMatchObject({ code: 'unreachable' })
		const second = failure(wallet.getVersion({}))
		await settle()
		expect(browser.windows.size).toBe(2)
		jest.advanceTimersByTime(60_000)
		expect(await second).toMatchObject({ code: 'unreachable' })
	})
})

describe('who may answer', () => {
	it('ignores other origins and other windows on the wallet origin', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		const version = wallet.getVersion({})
		const state = {
			type: 'CWI',
			cwiState: { status: 'unlocked', instance: 'x' },
		}
		browser.emit(state, { origin: 'https://evil.example' })
		browser.emit(state, { source: new FakeWalletWindow() })
		await settle()
		expect(browser.wallet.calls()).toEqual([])

		browser.state('unlocked')
		await settle()
		const [call] = browser.wallet.calls()
		const forged = {
			type: 'CWI',
			isInvocation: false,
			id: call?.id,
			status: 'success',
			result: { version: 'forged' },
		}
		browser.emit(forged, { origin: 'https://evil.example' })
		browser.emit(forged, { source: new FakeWalletWindow() })
		browser.answer(call, { version: 'real' })
		expect(await version).toEqual({ version: 'real' } as never)
	})

	it('after a reload takes up only a window this site opened', async () => {
		browser.tap(false)
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		const failed = failure(wallet.getVersion({}))
		const state = {
			type: 'CWI',
			cwiState: { status: 'unlocked', instance: 'x' },
		}
		// A frame in this page, and a window some other page opened.
		const frame = new FakeWalletWindow()
		frame.parent = browser.page
		frame.opener = browser.page
		const stranger = new FakeWalletWindow()
		stranger.opener = {}
		browser.emit(state, { source: frame })
		browser.emit(state, { source: stranger })
		jest.advanceTimersByTime(5_000)
		expect(await failed).toMatchObject({ code: 'blocked' })
		expect([...frame.received, ...stranger.received]).toEqual([])
	})
})

describe('many calls', () => {
	it('serves a mint of several transactions over one window', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		browser.tap(false)
		for (let i = 0; i < 6; i++) {
			const created = wallet.createAction({
				description: `transaction ${i}`,
				options: { signAndProcess: false },
			})
			await settle()
			browser.answer(browser.wallet.calls().at(-1), {
				signableTransaction: { reference: `${i}`, tx: [i] },
			})
			const { signableTransaction } = await created
			const signed = wallet.signAction({
				reference: signableTransaction?.reference ?? '',
				spends: {},
			})
			await settle()
			browser.answer(browser.wallet.calls().at(-1), { txid: `tx${i}` })
			expect((await signed).txid).toBe(`tx${i}`)
		}
		expect(browser.opens).toHaveLength(1)
		expect(browser.wallet.calls().map(({ call }) => call)).toHaveLength(12)
	})

	it('carries a request larger than 1 MB whole', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const lockingScript = 'ab'.repeat(3_000_000)
		void wallet
			.createAction({
				description: 'picture',
				outputs: [{ lockingScript, satoshis: 1, outputDescription: 'picture' }],
			})
			.catch(() => {})
		await settle()
		const [call] = browser.wallet.calls()
		const args = call?.args as
			| { outputs: { lockingScript: string }[] }
			| undefined
		expect(args?.outputs[0]?.lockingScript.length).toBe(6_000_000)
	})
})

describe('losing the window', () => {
	const startSigning = async () => {
		const connection = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const signing = failure(
			connection.wallet.signAction({ reference: 'r', spends: {} }),
		)
		const reading = failure(connection.wallet.getHeight({}))
		await settle()
		expect(browser.wallet.calls()).toHaveLength(2)
		return { ...connection, signing, reading }
	}

	it('says a cut-off send is unknown when the window reloads, and never resends', async () => {
		const { wallet, signing, reading } = await startSigning()
		browser.state('locked', 'two')
		expect(await signing).toMatchObject({
			code: 'reloaded',
			outcomeUnknown: true,
		})
		expect(await reading).toMatchObject({
			code: 'reloaded',
			outcomeUnknown: false,
		})
		await settle()
		expect(browser.wallet.calls()).toHaveLength(2)

		// The same connection goes on, so the caller can read the record.
		const listed = wallet.listActions({ labels: ['mint 1'] })
		await settle()
		const call = browser.wallet.calls().at(-1)
		expect(call?.call).toBe('listActions')
		browser.answer(call, { totalActions: 1, actions: [{ txid: 'sent' }] })
		expect((await listed).actions[0]?.txid).toBe('sent')
		expect(
			browser.wallet.calls().filter(({ call: name }) => name === 'signAction'),
		).toHaveLength(1)
	})

	it('says so when the window is closed, and opens again only on a tap', async () => {
		const { wallet, signing } = await startSigning()
		browser.wallet.close()
		jest.advanceTimersByTime(1_000)
		expect(await signing).toMatchObject({
			code: 'closed',
			outcomeUnknown: true,
		})
		browser.tap(false)
		const blocked = failure(wallet.getHeight({}))
		await settle()
		jest.advanceTimersByTime(5_000)
		expect(await blocked).toMatchObject({ code: 'blocked' })
		expect(browser.opens).toHaveLength(1)
		browser.tap(true)
		void wallet.getHeight({}).catch(() => {})
		await settle()
		expect(browser.opens).toHaveLength(2)
	})

	it('notices a closed window at once when tapped again', async () => {
		const { wallet, signing } = await startSigning()
		browser.wallet.close()
		const next = wallet.getHeight({})
		expect(await signing).toMatchObject({
			code: 'closed',
			outcomeUnknown: true,
		})
		expect(browser.wallet.calls()).toEqual([])
		browser.state('unlocked', 'two')
		await settle()
		browser.answer(browser.wallet.calls()[0], { height: 1 })
		expect(await next).toEqual({ height: 1 })
	})

	it('takes the first instance after a page without one as a reload', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.emit({ type: 'CWI', cwiState: { status: 'checking' } })
		const waiting = failure(wallet.waitForAuthentication({}))
		await settle()
		browser.state('locked')
		expect(await waiting).toMatchObject({ code: 'reloaded' })
	})

	it('passes on that a lock cut the call off', async () => {
		const { signing } = await startSigning()
		browser.emit({
			type: 'CWI',
			isInvocation: false,
			id: browser.wallet.calls()[0]?.id,
			status: 'error',
			code: 1,
			description: 'locked',
			outcomeUnknown: true,
		})
		expect(await signing).toMatchObject({
			code: 'interrupted',
			outcomeUnknown: true,
		})
	})

	it('says an unanswered send is unknown', async () => {
		const { signing } = await startSigning()
		browser.state('unlocked', 'one', false, true)
		jest.advanceTimersByTime(600_000)
		expect(await signing).toMatchObject({
			code: 'timeout',
			outcomeUnknown: true,
		})
	})
})

describe('finding the window again', () => {
	it('uses the open window after the site reloads, without reloading the wallet', async () => {
		createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const opened = browser.wallet
		browser.loadPage()
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		expect(browser.wallet).toBe(opened)
		expect(opened.loads).toHaveLength(1)
		expect(opened.received.at(-1)?.message.cwiHello).toBeString()
		void wallet.getHeight({}).catch(() => {})
		browser.state('unlocked')
		await settle()
		expect(opened.calls().at(-1)?.call).toBe('getHeight')
	})

	it('hears from it without a tap, as when reconnecting on page load', async () => {
		createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		browser.tap(false)
		browser.loadPage()
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		void wallet.getHeight({}).catch(() => {})
		browser.state('unlocked')
		await settle()
		expect(browser.wallet.calls().at(-1)?.call).toBe('getHeight')
		expect(browser.opens).toHaveLength(1)
	})

	it('replaces a locked tab on a tap, so that something comes to the front', () => {
		createWebCWI({ walletUrl: WALLET })
		browser.state('locked')
		const locked = browser.wallet
		createWebCWI({ walletUrl: WALLET })
		expect(locked.closed).toBe(true)
		expect(browser.wallet).not.toBe(locked)
	})

	it('leaves a window that does not answer, and opens another on the next tap', async () => {
		createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const opened = browser.wallet
		browser.loadPage()
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		const silent = failure(wallet.getHeight({}))
		jest.advanceTimersByTime(8_000)
		expect(await silent).toMatchObject({ code: 'unreachable' })
		// It may be sending: never reloaded, never closed.
		expect(opened.loads).toHaveLength(1)
		expect(opened.closed).toBe(false)

		void wallet.getHeight({}).catch(() => {})
		expect(browser.windows.size).toBe(2)
	})

	it('leaves the window of someone setting up a wallet', () => {
		createWebCWI({ walletUrl: WALLET })
		browser.state('no-wallet')
		const setup = browser.wallet
		createWebCWI({ walletUrl: WALLET })
		expect(setup.closed).toBe(false)
		expect(browser.windows.size).toBe(2)
	})

	it('keeps a locked window that is still working', () => {
		createWebCWI({ walletUrl: WALLET })
		browser.state('locked', 'one', false, true)
		createWebCWI({ walletUrl: WALLET })
		expect(browser.wallet.closed).toBe(false)
		expect(browser.windows.size).toBe(1)
	})
})

describe('coming back from the back-forward cache', () => {
	it('ends open calls and says hello as a new page before any call', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const signing = failure(wallet.signAction({ reference: 'r', spends: {} }))
		await settle()
		const before = browser.hellos()
		browser.wallet.received.length = 0

		browser.comeBack()
		expect(await signing).toMatchObject({
			code: 'reloaded',
			outcomeUnknown: true,
		})
		const height = wallet.getHeight({})
		await settle()
		// The wallet closes the old page's prompts when it hears a new page id.
		expect(browser.hellos()).toHaveLength(1)
		expect(before).not.toContain(browser.hellos()[0])
		expect(browser.wallet.calls()).toEqual([])

		browser.state('unlocked')
		await settle()
		expect(browser.wallet.calls().map(({ call }) => call)).toEqual([
			'getHeight',
		])
		browser.answer(browser.wallet.calls()[0], { height: 1 })
		expect(await height).toEqual({ height: 1 })
	})

	it('says one hello for the page, however many connections it has', () => {
		createWebCWI({ walletUrl: WALLET })
		createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		browser.wallet.received.length = 0
		browser.comeBack()
		browser.state('unlocked')
		expect(new Set(browser.hellos()).size).toBe(1)
	})

	it('does not act on what it knew before: that locked window may be sending', () => {
		createWebCWI({ walletUrl: WALLET })
		browser.state('locked')
		const opened = browser.wallet
		browser.comeBack()
		createWebCWI({ walletUrl: WALLET })
		expect(opened.closed).toBe(false)
	})
})

describe('a window that has not reported yet', () => {
	it('counts as working when this page only found it', () => {
		const found = new FakeWalletWindow()
		found.href = `${WALLET}/wallet/cwi/window`
		browser.windows.set(WINDOW_NAME, found)
		createWebCWI({ walletUrl: WALLET }).destroy()
		createWebCWI({ walletUrl: WALLET }).destroy({ closeWindow: true })
		expect(found.closed).toBe(false)
	})

	it('closes when this page just opened it', () => {
		const { destroy } = createWebCWI({ walletUrl: WALLET })
		const opened = browser.wallet
		destroy()
		expect(opened.closed).toBe(true)
	})
})

describe('a window that serves another tab of the site', () => {
	it('is left alone, and this tab opens its own at once while the tap counts', () => {
		const taken = new FakeWalletWindow()
		taken.href = `${WALLET}/wallet/cwi/window`
		browser.windows.set(WINDOW_NAME, taken)
		createWebCWI({ walletUrl: WALLET })
		browser.emit(
			{ type: 'CWI', cwiState: { status: 'in-use' } },
			{ source: taken },
		)
		expect(taken.closed).toBe(false)
		expect(taken.loads).toEqual([])
		expect(browser.windows.size).toBe(2)
	})

	it('says so at once when a new window needs another tap', async () => {
		const taken = new FakeWalletWindow()
		taken.href = `${WALLET}/wallet/cwi/window`
		browser.windows.set(WINDOW_NAME, taken)
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		const failed = failure(wallet.getHeight({}))
		browser.tap(false)
		browser.emit(
			{ type: 'CWI', cwiState: { status: 'in-use' } },
			{ source: taken },
		)
		expect(await failed).toMatchObject({ code: 'in-use' })
		browser.tap(true)
		void wallet.getHeight({}).catch(() => {})
		expect(browser.windows.size).toBe(2)
	})

	it('ends the calls of a tab whose window another tab took over', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		browser.tap(false)
		const signing = failure(wallet.signAction({ reference: 'r', spends: {} }))
		await settle()
		browser.wallet.received.length = 0
		// The window went silent, so this page asks after it.
		jest.advanceTimersByTime(11_000)
		expect(browser.hellos().length).toBeGreaterThan(0)
		browser.emit({ type: 'CWI', cwiState: { status: 'in-use' } })
		expect(await signing).toMatchObject({
			code: 'in-use',
			outcomeUnknown: true,
		})
	})
})

describe('a window that may be sending', () => {
	it('is not closed on the strength of a report from before the call', async () => {
		const first = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const opened = browser.wallet
		const sending = failure(
			first.wallet.createAction({ description: 'large mint' }),
		)
		await settle()
		first.destroy()
		expect((await sending).outcomeUnknown).toBe(true)
		// Blocked by the large transaction, the wallet has said nothing since.
		const second = createWebCWI({ walletUrl: WALLET })
		jest.advanceTimersByTime(3_000)
		second.destroy()
		expect(opened.closed).toBe(false)

		const third = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		third.destroy()
		expect(opened.closed).toBe(true)
	})

	it('is closed once the call it was asked for is answered', async () => {
		const { wallet, destroy } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const opened = browser.wallet
		const height = wallet.getHeight({})
		await settle()
		browser.answer(opened.calls()[0], { height: 1 })
		await height
		destroy()
		expect(opened.closed).toBe(true)
	})

	it('is not closed after it went silent', () => {
		const { destroy } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const opened = browser.wallet
		jest.advanceTimersByTime(12_000)
		destroy()
		expect(opened.closed).toBe(false)
	})

	it('is not closed by waiting for an unlock alone', async () => {
		const { wallet, destroy } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		void wallet.waitForAuthentication({}).catch(() => {})
		await settle()
		const opened = browser.wallet
		destroy()
		expect(opened.closed).toBe(true)
	})
})

describe('a connected window that stops answering', () => {
	it('is given up after a minute, left open, and replaced on the next tap', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const opened = browser.wallet
		const signing = failure(wallet.signAction({ reference: 'r', spends: {} }))
		await settle()
		jest.advanceTimersByTime(65_000)
		expect(await signing).toMatchObject({
			code: 'unreachable',
			outcomeUnknown: true,
		})
		expect(opened.closed).toBe(false)
		void wallet.getHeight({}).catch(() => {})
		expect(browser.windows.size).toBe(2)
	})

	it('is waited for while its last word was that it is working', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const signing = wallet.signAction({ reference: 'r', spends: {} })
		await settle()
		browser.state('unlocked', 'one', false, true)
		jest.advanceTimersByTime(180_000)
		browser.answer(browser.wallet.calls()[0], { txid: 't' })
		expect((await signing).txid).toBe('t')
	})

	it('is given up when a call times out, even if its last word was busy', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const opened = browser.wallet
		const signing = failure(wallet.signAction({ reference: 'r', spends: {} }))
		await settle()
		browser.state('unlocked', 'one', false, true)
		jest.advanceTimersByTime(300_000)
		const later = failure(wallet.signAction({ reference: 'l', spends: {} }))
		await settle()
		jest.advanceTimersByTime(300_000)
		expect(await signing).toMatchObject({
			code: 'timeout',
			outcomeUnknown: true,
		})
		expect(await later).toMatchObject({
			code: 'unreachable',
			outcomeUnknown: true,
		})
		expect(opened.closed).toBe(false)
		void wallet.getHeight({}).catch(() => {})
		expect(browser.windows.size).toBe(2)
	})

	it('stays when a call times out while it still reports', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const signing = failure(wallet.signAction({ reference: 'r', spends: {} }))
		await settle()
		for (let i = 0; i < 60; i++) {
			browser.state('unlocked', 'one', true, true)
			jest.advanceTimersByTime(10_000)
		}
		expect(await signing).toMatchObject({ code: 'timeout' })
		browser.state('unlocked')
		void wallet.getHeight({}).catch(() => {})
		await settle()
		expect(browser.windows.size).toBe(1)
	})

	it('gets the whole minute however many connections share it', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		createWebCWI({ walletUrl: WALLET })
		createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		let code: string | undefined
		void wallet.getHeight({}).catch((error: WebCWIError) => {
			code = error.code
		})
		await settle()
		jest.advanceTimersByTime(55_000)
		await settle()
		expect(code).toBeUndefined()
		jest.advanceTimersByTime(10_000)
		await settle()
		expect(code).toBe('unreachable')
	})

	it('is not given up for the time both pages were asleep', async () => {
		const { wallet } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const height = wallet.getHeight({})
		await settle()
		// A third tab was in front: no timer ran, but the clock went on.
		jest.setSystemTime(Date.now() + 3_600_000)
		jest.advanceTimersByTime(2_000)
		browser.answer(browser.wallet.calls()[0], { height: 1 })
		expect(await height).toEqual({ height: 1 })
	})
})

it('gives each site its own window, also one after the other in a tab', () => {
	createWebCWI({ walletUrl: WALLET })
	browser.state('unlocked')
	browser.page.location = { origin: 'https://other.example' }
	createWebCWI({ walletUrl: WALLET })
	expect(browser.windows.size).toBe(2)
})

describe('two connections in one page', () => {
	it('share the window without cutting each other off', async () => {
		const one = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const signing = one.wallet.signAction({ reference: 'r', spends: {} })
		await settle()
		const [call] = browser.wallet.calls()
		const two = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const hellos = browser.wallet.received.flatMap(({ message }) =>
			message.cwiHello ? [message.cwiHello] : [],
		)
		expect(new Set(hellos).size).toBe(1)
		two.destroy()
		expect(browser.wallet.closed).toBe(false)
		browser.answer(call, { txid: 't' })
		expect((await signing).txid).toBe('t')
	})
})

describe('ending the connection', () => {
	it('closes an idle window', () => {
		const { destroy } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const opened = browser.wallet
		destroy()
		expect(opened.closed).toBe(true)
	})

	it('leaves a window that is locked or still sending', async () => {
		const locked = createWebCWI({ walletUrl: WALLET })
		browser.state('locked')
		locked.destroy()
		expect(browser.wallet.closed).toBe(false)

		const { wallet, destroy } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked')
		const sending = failure(wallet.signAction({ reference: 'r', spends: {} }))
		await settle()
		destroy()
		expect(await sending).toMatchObject({
			code: 'destroyed',
			outcomeUnknown: true,
		})
		expect(browser.wallet.closed).toBe(false)
	})

	it('closes a locked one when told to, but never one that is working', () => {
		const locked = createWebCWI({ walletUrl: WALLET })
		void locked.wallet.waitForAuthentication({}).catch(() => {})
		browser.state('locked')
		const opened = browser.wallet
		locked.destroy({ closeWindow: true })
		expect(opened.closed).toBe(true)

		// A send the site's previous page started: this page has none open.
		const { destroy } = createWebCWI({ walletUrl: WALLET })
		browser.state('unlocked', 'one', false, true)
		const working = browser.wallet
		destroy({ closeWindow: true })
		expect(working.closed).toBe(false)
	})
})

it('reports when a prompt waits in the wallet window', () => {
	const states: WebCWIState[] = []
	createWebCWI({
		walletUrl: WALLET,
		onStateChange: (state) => states.push(state),
	})
	browser.state('locked')
	browser.state('locked')
	browser.state('unlocked')
	browser.state('unlocked', 'one', true)
	expect(states).toEqual([
		{ status: 'locked', needsApproval: false },
		{ status: 'unlocked', needsApproval: false },
		{ status: 'unlocked', needsApproval: true },
	])
})
