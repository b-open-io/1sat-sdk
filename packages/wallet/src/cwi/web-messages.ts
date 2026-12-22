/** What the web transports share: message shapes, ids and errors. */

import type { CWIResponseMessage } from './types.js'

export interface CWIStateMessage {
	type: 'CWI'
	cwiState: {
		/** 'in-use' when the window serves another tab of this site. */
		status?: string
		hasPermission?: boolean
		fallbackRecommended?: boolean
		reason?: string
		/** Changes when the wallet window reloads. */
		instance?: string
		/** The window is working or opening the wallet, for whatever page. */
		busy?: boolean
	}
}

export interface WebCWIState {
	/** 'checking' | 'locked' | 'unlocked' | 'no-wallet' */
	status: string
	/** The wallet is showing a prompt; the person has to switch to its window. */
	needsApproval: boolean
}

export type WebCWIErrorCode =
	/** The browser only opens the wallet from a tap. */
	| 'blocked'
	| 'closed'
	/** The wallet window reloaded, or this page was left and came back. */
	| 'reloaded'
	/** The window serves another tab of this site. The next tap opens another. */
	| 'in-use'
	/** The wallet was locked, or lost its own connection, during the call. */
	| 'interrupted'
	| 'timeout'
	| 'unreachable'
	| 'destroyed'

/** The connection to the web wallet failed, rather than the call. */
export class WebCWIError extends Error {
	readonly code: WebCWIErrorCode
	/**
	 * True when the call may have sent a transaction. Don't repeat it: look it
	 * up in the wallet's record, with `listActions` and the label it was created
	 * with. An ordinary mistake in the arguments can set this too, since the
	 * wallet can't always tell that nothing was sent.
	 */
	readonly outcomeUnknown: boolean

	constructor(code: WebCWIErrorCode, message: string, outcomeUnknown = false) {
		super(message)
		this.name = 'WebCWIError'
		this.code = code
		this.outcomeUnknown = outcomeUnknown
	}
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null

export const isResponse = (v: unknown): v is CWIResponseMessage =>
	isRecord(v) &&
	v.type === 'CWI' &&
	v.isInvocation === false &&
	typeof v.id === 'string'

export const isState = (v: unknown): v is CWIStateMessage =>
	isRecord(v) && v.type === 'CWI' && isRecord(v.cwiState)

export const createId = (): string =>
	typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
		? crypto.randomUUID()
		: `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`
