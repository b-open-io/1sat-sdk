/**
 * CWI (Compute With Integrity) — BRC-100 WalletInterface senders + shared types
 */

export { ChromeCWI, createChromeCWI } from './chrome.js'
// Senders
export { CWI as EventCWI, createEventCWI } from './event.js'
export { type CWITransport, createCWI } from './factory.js'
export {
	createSigmaCWI,
	type SigmaCWIConfig,
	type SigmaCWIResult,
} from './sigma.js'
export {
	CWI_EVENT_NAMES,
	CWIEventName,
	type CWIRequest,
	type CWIRequestMessage,
	type CWIResponse,
	type CWIResponseDetail,
	type CWIResponseMessage,
	isCWIEventName,
} from './types.js'
export { createWebCWI, type WebCWIConfig, type WebCWIResult } from './web.js'
export {
	WebCWIError,
	type WebCWIErrorCode,
	type WebCWIState,
} from './web-messages.js'
