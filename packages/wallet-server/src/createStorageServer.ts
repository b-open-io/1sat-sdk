/**
 * Wallet storage server: the `@bsv/wallet-toolbox` `StorageServer`, run
 * standalone. Nothing of ours is in its request path; this only chooses its
 * session store, the options where our clients need more than the upstream
 * defaults, and where failed requests are logged.
 */

import type { TelemetryConfig } from '@bsv/sdk'
import {
	type StorageProvider,
	StorageServer,
	type Wallet,
	type WalletStorageServerOptions,
} from '@bsv/wallet-toolbox'
import {
	type SessionStoreConfig,
	createSessionManager,
} from './sessions/redisSessionManager.js'

export interface StorageServerConfig {
	storage: StorageProvider
	/** Server identity: signs BRC-104 responses. */
	wallet: Wallet
	listen: { port: number; host?: string }
	/**
	 * Redis-shared BRC-104 sessions for multi-instance deployments behind a
	 * load balancer. Unset = in-memory sessions (single instance).
	 */
	sessionStore?: SessionStoreConfig
	/**
	 * Express `trust proxy`, which the pre-auth IP rate limit depends on.
	 * Set it behind a reverse proxy (e.g. `"loopback"` for nginx on the same
	 * host); unset, every request counts against the proxy's address.
	 */
	trustProxy?: WalletStorageServerOptions['trustProxy']
	/**
	 * Write each failed request's original error to stderr as one JSON line.
	 * Default true. Clients get only a bare WERR_INTERNAL for any error that
	 * is not a WalletError, so this log is the one place the cause is kept.
	 */
	logErrors?: boolean
}

/**
 * Largest reply the storage server sends; also the BRC-104 transport's
 * response limit. Over it the server answers 413 even when the request was
 * small: createAction replies with the input BEEF (the client's, plus any
 * funding change ancestry) and each supplied input's locking script as hex,
 * so spending inscriptions makes a reply much larger than its request.
 * Upstream default is 8 MiB. @bsv/sdk's fetch transport reads replies up to
 * 16 MiB by default, so stay under that or a client would fail on a reply
 * the server sent.
 */
export const STORAGE_MAX_RESPONSE_BYTES = 15 * 1024 * 1024

/**
 * Toolbox telemetry with a sink that keeps only errors. A storage call that
 * throws ends its `wallet.storage.handler` span with severity `error` and
 * the thrown error attached; successful requests stay below the minimum
 * severity and print nothing. Not the toolbox `makeLogger`: that logs every
 * request and returns its log to clients that pass a logger.
 */
const errorLogTelemetry: TelemetryConfig = {
	minimumSeverity: 'error',
	// The sink is our own log, so stacks are safe to keep. Messages and
	// stacks still pass the SDK's redaction: 64-hex values (txids included)
	// arrive as [REDACTED].
	includeErrorStack: true,
	sink: {
		capture(event) {
			console.error(
				JSON.stringify({
					time: new Date(event.timestamp).toISOString(),
					event: event.name,
					component: event.component,
					rpcMethod: event.attributes?.['rpc.method'],
					traceId: event.traceId,
					spanId: event.spanId,
					durationMs: event.durationMs,
					error: event.error,
				}),
			)
		},
	},
}

export function createStorageServer(
	config: StorageServerConfig,
): StorageServer {
	return new StorageServer(config.storage, {
		wallet: config.wallet,
		port: config.listen.port,
		host: config.listen.host,
		monetize: false,
		sessionManager: createSessionManager(config.sessionStore),
		trustProxy: config.trustProxy,
		// BRC-100 allows list limits up to 10,000; the upstream default (1,000)
		// rejects larger ones.
		maxRpcListLimit: 10_000,
		// Clients without binary requests send transactions as number[]; an
		// 8 MiB JSON body holds at most ~4M array items, so no request the body
		// limit admits is rejected for array length (upstream default: 1M).
		maxRpcArrayItems: 4 * 1024 * 1024,
		// An operator's WALLET_STORAGE_RPC_MAX_RESPONSE_BYTES still wins: the
		// toolbox reads it when this option is unset.
		maxRpcResponseBytes: process.env.WALLET_STORAGE_RPC_MAX_RESPONSE_BYTES
			? undefined
			: STORAGE_MAX_RESPONSE_BYTES,
		telemetry: config.logErrors === false ? undefined : errorLogTelemetry,
	})
}
