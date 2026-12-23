/**
 * CWI Web Transport - For remote web wallets via postMessage.
 * Uses an iframe when an embedded page can reach the wallet tab, and the
 * wallet's own window otherwise (web-window.ts).
 */

import type { WalletInterface } from '@bsv/sdk'
import { type CWITransport, createCWI } from './factory.js'
import type { CWIEventName, CWIRequestMessage } from './types.js'
import {
	createId,
	isResponse,
	isState,
	type WebCWIState,
} from './web-messages.js'
import { createWindowTransport } from './web-window.js'

const DEFAULT_WALLET_URL = 'https://1satwallet.com'
const DEFAULT_IFRAME_PATH = '/wallet/cwi'
/** The page that unlocks and runs the wallet in a window. */
const DEFAULT_WINDOW_PATH = '/wallet/cwi/window'
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000

export interface WebCWIConfig {
	/** Base URL for wallet host (default: https://1satwallet.com) */
	walletUrl?: string
	/** Iframe path on wallet host (default: /wallet/cwi) */
	iframePath?: string
	/**
	 * Window path on wallet host (default: /wallet/cwi/window, or `iframePath`
	 * when that is set)
	 */
	windowPath?: string
	/** Request timeout in milliseconds (default: 120000; 600000 in a window) */
	timeout?: number
	/** Handshake timeout in milliseconds (default: 5000) */
	handshakeTimeout?: number
	/**
	 * The wallet window's state, whenever it changes. `needsApproval` means a
	 * prompt is waiting there: tell the person to switch to the wallet's tab,
	 * since no page can bring it to the front on iPhone. Not called for the
	 * iframe, which shows its prompts over the page.
	 */
	onStateChange?: (state: WebCWIState) => void
}

export interface WebCWIResult {
	wallet: WalletInterface
	/**
	 * Ends the connection. The wallet window closes too, unless it is working,
	 * serves another connection, or waits for the person to unlock or set up a
	 * wallet. `closeWindow` closes it in those last two cases.
	 */
	destroy: (options?: { closeWindow?: boolean }) => void
}

interface PendingRequest {
	resolve: (value: unknown) => void
	reject: (error: Error) => void
	timeoutId: ReturnType<typeof setTimeout>
}

/**
 * Whether an embedded wallet page can reach the wallet tab. That takes storage
 * access to a BroadcastChannel, which only Chromium gives. Safari and Firefox
 * have `requestStorageAccess` too, but for cookies alone, and ignore what they
 * are asked for. So ask for nothing, and see whether the browser looks.
 */
const embedReachesWallet = (walletOrigin: string): boolean => {
	if (window.location?.origin === walletOrigin) return true
	const { requestStorageAccess } = document as {
		requestStorageAccess?: (types: object) => Promise<unknown> | undefined
	}
	if (typeof requestStorageAccess !== 'function') return false
	let looked = false
	const nothing = {
		get BroadcastChannel() {
			looked = true
			return false
		},
	}
	try {
		requestStorageAccess.call(document, nothing)?.catch(() => {})
	} catch {
		return looked
	}
	return looked
}

/**
 * Create a WalletInterface backed by a remote web wallet via postMessage.
 *
 * Returns { wallet, destroy }. Call destroy() to remove the iframe and clean up listeners.
 *
 * Call it directly from a click or tap: browsers that need the wallet window
 * open it only then. Outside one, it reconnects to a window that is already
 * open or its calls reject with a `WebCWIError` of code 'blocked'.
 */
export function createWebCWI(config?: WebCWIConfig): WebCWIResult {
	if (typeof window === 'undefined' || typeof document === 'undefined') {
		throw new Error('createWebCWI requires a browser environment')
	}

	const walletUrl = config?.walletUrl ?? DEFAULT_WALLET_URL
	const iframePath = config?.iframePath ?? DEFAULT_IFRAME_PATH
	const requestTimeout = config?.timeout ?? DEFAULT_REQUEST_TIMEOUT_MS
	const handshakeTimeout =
		config?.handshakeTimeout ?? DEFAULT_HANDSHAKE_TIMEOUT_MS

	const walletOrigin = new URL(walletUrl).origin
	const iframeUrl = new URL(iframePath, walletUrl).toString()

	if (!embedReachesWallet(walletOrigin)) {
		const windowUrl = new URL(
			config?.windowPath ?? config?.iframePath ?? DEFAULT_WINDOW_PATH,
			walletUrl,
		)
		windowUrl.searchParams.set('origin', window.location.origin)
		const { request, destroy } = createWindowTransport({
			walletOrigin,
			windowUrl: windowUrl.toString(),
			timeout: config?.timeout,
			handshakeTimeout,
			onStateChange: config?.onStateChange,
		})
		return { wallet: createCWI(request as CWITransport), destroy }
	}

	const pending = new Map<string, PendingRequest>()
	let iframe: HTMLIFrameElement | null = null
	let destroyed = false
	let handshakeResolve: (() => void) | null = null
	let handshakeReject: ((err: Error) => void) | null = null
	let handshakeComplete = false

	const handleMessage = (event: MessageEvent): void => {
		if (destroyed) return
		if (event.origin !== walletOrigin) return

		const bridgeWindow = iframe?.contentWindow
		if (!bridgeWindow || event.source !== bridgeWindow) return

		const data = event.data

		if (isState(data)) {
			if (data.cwiState.fallbackRecommended) {
				updateIframeVisibility(false)
				handshakeReject?.(
					new Error('Web wallet indicated fallback recommended'),
				)
				handshakeResolve = null
				handshakeReject = null
				return
			}
			if (!handshakeComplete) {
				handshakeComplete = true
				handshakeResolve?.()
				handshakeResolve = null
				handshakeReject = null
			}
			if (data.cwiState.hasPermission === true) {
				updateIframeVisibility(true)
			} else {
				updateIframeVisibility(false)
			}
			return
		}

		if (!isResponse(data)) return
		const req = pending.get(data.id)
		if (!req) return

		pending.delete(data.id)
		clearTimeout(req.timeoutId)

		if (data.status === 'error') {
			req.reject(new Error(data.description ?? 'Web wallet request failed'))
		} else {
			req.resolve(data.result)
		}
	}

	const updateIframeVisibility = (show: boolean): void => {
		if (!iframe) return
		iframe.style.zIndex = '2147483647'
		if (show) {
			iframe.removeAttribute('aria-hidden')
			iframe.style.width = '100%'
			iframe.style.height = '100%'
			iframe.style.opacity = '1'
			iframe.style.pointerEvents = 'auto'
		} else {
			iframe.setAttribute('aria-hidden', 'true')
			iframe.style.width = '0'
			iframe.style.height = '0'
			iframe.style.opacity = '0'
			iframe.style.pointerEvents = 'none'
		}
	}

	const ensureIframe = (): HTMLIFrameElement => {
		if (iframe) return iframe

		const el = document.createElement('iframe')
		el.src = iframeUrl
		el.title = '1Sat Wallet connection'
		el.setAttribute('allow', 'storage-access')
		el.setAttribute('aria-hidden', 'true')
		el.style.position = 'fixed'
		el.style.top = '0'
		el.style.left = '0'
		el.style.width = '0'
		el.style.height = '0'
		el.style.border = '0'
		el.style.opacity = '0'
		el.style.pointerEvents = 'none'

		const parent = document.body ?? document.documentElement
		if (!parent) throw new Error('Unable to mount CWI iframe')
		parent.appendChild(el)
		iframe = el
		return el
	}

	const waitForHandshake = (): Promise<void> => {
		if (handshakeComplete) return Promise.resolve()

		return new Promise<void>((resolve, reject) => {
			handshakeResolve = resolve
			handshakeReject = reject

			setTimeout(() => {
				if (!handshakeComplete) {
					handshakeReject?.(new Error('Web wallet handshake timed out'))
					handshakeResolve = null
					handshakeReject = null
				}
			}, handshakeTimeout)
		})
	}

	window.addEventListener('message', handleMessage)
	ensureIframe()

	const transport: CWITransport = async <TResult>(
		action: CWIEventName,
		params: unknown,
	): Promise<TResult> => {
		if (destroyed) throw new Error('WebCWI has been destroyed')

		await waitForHandshake()

		const target = iframe?.contentWindow
		if (!target) throw new Error('CWI wallet bridge is not reachable')

		const id = createId()
		const request: CWIRequestMessage = {
			type: 'CWI',
			isInvocation: true,
			id,
			call: action,
			args: params,
		}

		return new Promise<TResult>((resolve, reject) => {
			const timeoutId = setTimeout(() => {
				pending.delete(id)
				reject(new Error(`Web wallet request timed out: ${action}`))
			}, requestTimeout)

			pending.set(id, {
				resolve: resolve as (value: unknown) => void,
				reject,
				timeoutId,
			})

			try {
				target.postMessage(request, walletOrigin)
			} catch (err) {
				clearTimeout(timeoutId)
				pending.delete(id)
				reject(
					new Error(
						`Failed to post message to web wallet: ${err instanceof Error ? err.message : String(err)}`,
					),
				)
			}
		})
	}

	const destroy = (): void => {
		if (destroyed) return
		destroyed = true

		window.removeEventListener('message', handleMessage)

		for (const req of pending.values()) {
			clearTimeout(req.timeoutId)
			req.reject(new Error('WebCWI destroyed'))
		}
		pending.clear()

		if (iframe?.parentNode) {
			iframe.parentNode.removeChild(iframe)
		}
		iframe = null
	}

	return { wallet: createCWI(transport), destroy }
}
