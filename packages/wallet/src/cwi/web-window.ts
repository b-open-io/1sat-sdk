/**
 * The wallet in its own window, for browsers whose embedded pages can't reach
 * a wallet tab: Safari, every browser on iPhone and iPad, and Firefox.
 *
 * The window unlocks and runs the wallet itself and answers this page with
 * postMessage. Three things about it shape this file:
 *
 * - It only opens straight from a tap or click.
 * - It can be closed, reloaded or dropped by the browser at any time. Nothing
 *   is ever sent twice for that: open calls fail, and the caller looks in the
 *   wallet's own record (`listActions`) to learn what went through.
 * - It outlives this page. After a reload this page finds it again, by its
 *   name on a tap or by the reports it sends, without another unlock.
 */

import type { CWIEventName, CWIRequestMessage } from './types.js'
import {
	type CWIStateMessage,
	createId,
	isResponse,
	isState,
	WebCWIError,
	type WebCWIState,
} from './web-messages.js'

/** Long enough to read a prompt in another tab. */
const REQUEST_TIMEOUT_MS = 600_000
/** Opening the window on a slow phone connection. */
const LOAD_TIMEOUT_MS = 60_000
/** How long an open window has to answer before it is taken to be elsewhere. */
const HELLO_TIMEOUT_MS = 8_000
const CLOSED_POLL_MS = 1_000
/**
 * The window reports every 2 s. After this many polls without a word this page
 * asks after it. Polls, not time: both pages sleep while another tab is in
 * front, and the clock goes on.
 */
const SILENT_POLLS = 10
/**
 * After this many it is given up; if it said that it was working, only once a
 * call to it has run out of time.
 */
const LOST_POLLS = 60

/** Calls that can put a transaction on the network. */
const SENDS: ReadonlySet<string> = new Set([
	'createAction',
	'signAction',
	'internalizeAction',
])

export interface WindowTransportConfig {
	walletOrigin: string
	windowUrl: string
	timeout?: number
	handshakeTimeout: number
	onStateChange?: (state: WebCWIState) => void
}

export interface WindowTransport {
	request: (action: CWIEventName, params: unknown) => Promise<unknown>
	destroy: (options?: { closeWindow?: boolean }) => void
}

interface PendingRequest {
	action: CWIEventName
	resolve: (value: unknown) => void
	reject: (error: Error) => void
	timeoutId: ReturnType<typeof setTimeout>
}

interface Waiter {
	resolve: () => void
	reject: (error: Error) => void
}

const WINDOW_CLOSED = 'The wallet window was closed.'
const CHECK_RECORD =
	"It may still have gone through: check the wallet's record before trying again."

const noAnswer = (): WebCWIError =>
	new WebCWIError('unreachable', "The wallet window didn't answer.")

/** This page, so that the wallet can tell a reload from a second connection. */
let pageId = createId()

/** A wallet window as this page knows it, shared by its connections. */
interface KnownWindow {
	window: Window
	status?: string
	/** Until it has reported it may be working, unless this page just made it. */
	busy: boolean
	/** A call went to it since it last reported, so it may be sending. */
	asked: boolean
	/** It didn't answer, or serves another tab. It is left alone. */
	silent: boolean
	users: Set<object>
}

/** By the window's name. */
const known = new Map<string, KnownWindow>()

let lastReturn: Event | null = null

/**
 * This page is back from the back-forward cache. Another page may have had the
 * tab meanwhile, so nothing known about the windows holds. A new page id makes
 * the wallet close the prompts of calls that are now given up. Every connection
 * hears of the same event; the first one does this.
 */
const startPageOver = (event: Event): void => {
	if (lastReturn === event) return
	lastReturn = event
	pageId = createId()
	for (const seen of known.values()) {
		seen.status = undefined
		seen.busy = true
	}
}

/**
 * The name to open for a wallet. Each site has its own: in one tab, the next
 * site would otherwise find the window that serves the last. It stays the same so that the open window is
 * found again, except when that window is to be left as it is.
 */
const pickWindowName = (walletOrigin: string): string => {
	const base = `1sat-wallet ${walletOrigin} for ${window.location.origin}`
	for (let n = 1; ; n++) {
		const name = n === 1 ? base : `${base} ${n}`
		const seen = known.get(name)
		if (!seen || seen.window.closed) return name
		// Someone may be setting up their wallet in it.
		if (!seen.silent && seen.status !== 'no-wallet') return name
	}
}

export function createWindowTransport(
	config: WindowTransportConfig,
): WindowTransport {
	const { walletOrigin, windowUrl } = config
	const requestTimeout = config.timeout ?? REQUEST_TIMEOUT_MS
	const user = {}

	const pending = new Map<string, PendingRequest>()
	const waiters = new Set<Waiter>()
	let walletWindow: Window | null = null
	let entry: KnownWindow | null = null
	let connected = false
	let instance: string | undefined
	let state: WebCWIState | null = null
	let destroyed = false
	/** Polls since the window last reported. */
	let quiet = 0
	/** An answer from the window is awaited, with a time limit. */
	let connecting = false
	let connectTimer: ReturnType<typeof setTimeout> | undefined
	let closedTimer: ReturnType<typeof setInterval> | undefined

	const settleWaiters = (error?: Error): void => {
		clearTimeout(connectTimer)
		connecting = false
		const settled = [...waiters]
		waiters.clear()
		for (const waiter of settled) {
			if (error) waiter.reject(error)
			else waiter.resolve()
		}
	}

	const failPending = (code: WebCWIError['code'], what: string): void => {
		const failed = [...pending.values()]
		pending.clear()
		for (const request of failed) {
			clearTimeout(request.timeoutId)
			const outcomeUnknown = SENDS.has(request.action)
			request.reject(
				new WebCWIError(
					code,
					outcomeUnknown ? `${what} ${CHECK_RECORD}` : what,
					outcomeUnknown,
				),
			)
		}
	}

	const releaseWindow = (): void => {
		entry?.users.delete(user)
		entry = null
		walletWindow = null
		clearInterval(closedTimer)
	}

	/** Leaves a silent window as it is; its next report takes it up again. */
	const leaveWindow = (): void => {
		if (entry) entry.silent = true
		releaseWindow()
	}

	const loseWindow = (code: WebCWIError['code'], what: string): void => {
		releaseWindow()
		connected = false
		instance = undefined
		state = null
		failPending(code, what)
		settleWaiters(new WebCWIError(code, what))
	}

	/**
	 * The window went to another page, or can't answer. Left open: it may still
	 * be sending. Its next report takes it up again.
	 */
	const giveUpWindow = (): void => {
		if (entry) entry.silent = true
		loseWindow('unreachable', "The wallet window doesn't answer.")
	}

	const watchWindow = (opened: Window, name: string): void => {
		walletWindow = opened
		const seen = known.get(name)
		entry =
			seen?.window === opened
				? seen
				: {
						window: opened,
						busy: true,
						asked: false,
						silent: false,
						users: new Set(),
					}
		entry.users.add(user)
		known.set(name, entry)
		quiet = 0
		clearInterval(closedTimer)
		closedTimer = setInterval(() => {
			if (walletWindow?.closed) {
				loseWindow('closed', WINDOW_CLOSED)
				return
			}
			quiet += 1
			if (!connected) return
			if (quiet >= LOST_POLLS && !entry?.busy) {
				giveUpWindow()
			} else if (quiet % SILENT_POLLS === 0) {
				// Busy, or taken over by another tab: then it says so.
				sayHello(opened)
			}
		}, CLOSED_POLL_MS)
	}

	const giveUpAfter = (
		delay: number,
		error: WebCWIError,
		then?: () => void,
	): void => {
		clearTimeout(connectTimer)
		connecting = true
		connectTimer = setTimeout(() => {
			then?.()
			settleWaiters(error)
		}, delay)
	}

	const loadWallet = (opened: Window): void => {
		opened.location.replace(windowUrl)
		giveUpAfter(LOAD_TIMEOUT_MS, noAnswer(), leaveWindow)
	}

	const sayHello = (target: Window): void =>
		target.postMessage({ type: 'CWI', cwiHello: pageId }, walletOrigin)

	/** Opens the wallet, or finds the window this tab already opened. */
	const openWindow = (): void => {
		const width = 420
		const height = 720
		const left = Math.max(0, (window.screen.width - width) / 2)
		const top = Math.max(0, (window.screen.height - height) / 2)
		const windowName = pickWindowName(walletOrigin)
		// iPhone Safari brings no open tab to the front, so a tap would seem to do
		// nothing. A locked wallet has nothing to lose: a new tab replaces it.
		const seen = known.get(windowName)
		if (seen?.status === 'locked' && !seen.busy && !seen.asked)
			seen.window.close()
		// No address: a window that is already open must not reload, which would
		// lock the wallet and cut off what it is doing.
		const opened = window.open(
			'',
			windowName,
			`width=${width},height=${height},left=${left},top=${top},popup=1,scrollbars=1`,
		)
		if (!opened) {
			throw new WebCWIError(
				'blocked',
				'The browser blocked the wallet window. Tap connect to open it.',
			)
		}
		watchWindow(opened, windowName)

		let isNew = false
		try {
			isNew = opened.location.href === 'about:blank'
		} catch {
			// Another origin: the wallet, or wherever that window has gone since.
		}
		if (isNew) {
			if (entry) entry.busy = false
			loadWallet(opened)
			return
		}
		// What it reported before may be old by now.
		if (entry) entry.busy = true
		sayHello(opened)
		// Without an answer it has gone elsewhere, or is too busy to say so.
		// Loading the wallet in it again could cut off a send, so the next tap
		// opens another.
		giveUpAfter(HELLO_TIMEOUT_MS, noAnswer(), leaveWindow)
	}

	const canOpenWindow = (): boolean =>
		globalThis.navigator?.userActivation?.isActive ?? true

	const connect = (): Promise<void> => {
		if (walletWindow?.closed) loseWindow('closed', WINDOW_CLOSED)
		if (connected) return Promise.resolve()
		return new Promise<void>((resolve, reject) => {
			const waiter = { resolve, reject }
			waiters.add(waiter)
			if (walletWindow) {
				if (connecting) return
				sayHello(walletWindow)
				giveUpAfter(config.handshakeTimeout, noAnswer(), leaveWindow)
				return
			}
			if (canOpenWindow()) {
				try {
					openWindow()
				} catch (error) {
					waiters.delete(waiter)
					reject(error)
				}
				return
			}
			// Not a tap, such as reconnecting as the page loads. A window opened
			// before the reload reports in by itself.
			giveUpAfter(
				config.handshakeTimeout,
				new WebCWIError('blocked', 'Tap connect to open your wallet.'),
			)
		})
	}

	/** Whether `source` is a window this page opened, not a frame inside it. */
	const isOwnWindow = (source: MessageEventSource | null): source is Window => {
		const candidate = source as Window | null
		return (
			!!candidate &&
			candidate.parent === candidate &&
			candidate.opener === window
		)
	}

	/** The name `source` is known by, or a free one: names can't be read. */
	const windowNameOf = (source: Window): string => {
		for (const [name, seen] of known) if (seen.window === source) return name
		return pickWindowName(walletOrigin)
	}

	/** The window turned this tab away: it serves another one of this site. */
	const leaveToOtherTab = (): void => {
		const wasConnecting = !connected
		if (entry) entry.silent = true
		if (wasConnecting && canOpenWindow()) {
			releaseWindow()
			try {
				openWindow()
				return
			} catch {
				// Blocked: the next tap opens one.
			}
		}
		loseWindow(
			'in-use',
			'The wallet window is in use by another tab of this site. Tap connect to open one for this tab.',
		)
	}

	const handleState = ({ cwiState }: CWIStateMessage): void => {
		if (cwiState.status === 'in-use') {
			leaveToOtherTab()
			return
		}
		if (cwiState.fallbackRecommended) {
			settleWaiters(
				new WebCWIError('unreachable', 'The wallet could not connect.'),
			)
			return
		}
		if (connected && instance !== cwiState.instance) {
			failPending('reloaded', 'The wallet window was reloaded.')
			connected = false
		}
		instance = cwiState.instance
		if (!connected) {
			connected = true
			if (walletWindow) sayHello(walletWindow)
			settleWaiters()
		}
		quiet = 0
		if (entry) {
			entry.status = cwiState.status
			entry.busy = cwiState.busy === true
			entry.asked = false
			entry.silent = false
		}
		const next: WebCWIState = {
			status: cwiState.status ?? 'checking',
			needsApproval: cwiState.hasPermission === true,
		}
		if (
			next.status !== state?.status ||
			next.needsApproval !== state.needsApproval
		) {
			state = next
			config.onStateChange?.(next)
		}
	}

	const handleMessage = (event: MessageEvent): void => {
		if (destroyed || event.origin !== walletOrigin) return
		const { data } = event
		if (!walletWindow) {
			if (!isState(data) || !isOwnWindow(event.source)) return
			watchWindow(event.source, windowNameOf(event.source))
		}
		if (event.source !== walletWindow) return
		if (isState(data)) {
			handleState(data)
			return
		}
		if (!isResponse(data)) return
		const request = pending.get(data.id)
		if (!request) return
		pending.delete(data.id)
		clearTimeout(request.timeoutId)
		// The wallet takes calls one at a time, so the ones before are done too.
		if (entry && pending.size === 0 && entry.users.size === 1)
			entry.asked = false
		if (data.status !== 'error') {
			request.resolve(data.result)
			return
		}
		const message = data.description ?? 'Web wallet request failed'
		request.reject(
			data.outcomeUnknown === true
				? new WebCWIError('interrupted', message, SENDS.has(request.action))
				: new Error(message),
		)
	}

	const request = async (
		action: CWIEventName,
		params: unknown,
	): Promise<unknown> => {
		if (destroyed) throw new Error('WebCWI has been destroyed')
		await connect()
		if (destroyed || !walletWindow) throw new Error('WebCWI has been destroyed')
		const target = walletWindow

		return new Promise<unknown>((resolve, reject) => {
			const id = createId()
			const timeoutId = setTimeout(() => {
				pending.delete(id)
				const outcomeUnknown = SENDS.has(action)
				const what = `Web wallet request timed out: ${action}.`
				reject(
					new WebCWIError(
						'timeout',
						outcomeUnknown ? `${what} ${CHECK_RECORD}` : what,
						outcomeUnknown,
					),
				)
				// It said it was working, but not for a long time now.
				if (quiet >= LOST_POLLS) giveUpWindow()
			}, requestTimeout)
			pending.set(id, { action, resolve, reject, timeoutId })
			const message: CWIRequestMessage = {
				type: 'CWI',
				isInvocation: true,
				id,
				call: action,
				args: params,
			}
			try {
				target.postMessage(message, walletOrigin)
				if (entry && action !== 'waitForAuthentication') entry.asked = true
			} catch (error) {
				clearTimeout(timeoutId)
				pending.delete(id)
				reject(
					new Error(
						`Failed to post message to web wallet: ${error instanceof Error ? error.message : String(error)}`,
					),
				)
			}
		})
	}

	const handleReturn = (event: PageTransitionEvent): void => {
		if (destroyed || !event.persisted) return
		startPageOver(event)
		connected = false
		instance = undefined
		state = null
		failPending('reloaded', 'This page was left before the wallet answered.')
		if (!walletWindow) return
		sayHello(walletWindow)
		giveUpAfter(HELLO_TIMEOUT_MS, noAnswer(), leaveWindow)
	}

	const destroy = (options?: { closeWindow?: boolean }): void => {
		if (destroyed) return
		destroyed = true
		window.removeEventListener('message', handleMessage)
		window.removeEventListener('pageshow', handleReturn)
		clearTimeout(connectTimer)
		// Closing would cut off a call the wallet is running, for this connection
		// or another. It would also take the window from someone typing their
		// passphrase, or setting up a wallet in it. It is found again by name.
		const opened = walletWindow
		const inUse =
			entry &&
			(entry.busy ||
				entry.asked ||
				quiet > SILENT_POLLS ||
				entry.users.size > 1 ||
				[...pending.values()].some(
					({ action }) => action !== 'waitForAuthentication',
				))
		const needsPerson =
			entry?.status === 'locked' || entry?.status === 'no-wallet'
		const close = !inUse && (options?.closeWindow || !needsPerson)
		releaseWindow()
		failPending('destroyed', 'The wallet connection was ended.')
		settleWaiters(new Error('WebCWI destroyed'))
		if (close && opened && !opened.closed) opened.close()
	}

	window.addEventListener('message', handleMessage)
	window.addEventListener('pageshow', handleReturn)
	// At once, while the tap that led here still counts. A failure is reported
	// by the first call.
	if (canOpenWindow()) {
		try {
			openWindow()
		} catch {
			// `connect` tries again and rejects with the reason.
		}
	}

	return { request, destroy }
}
