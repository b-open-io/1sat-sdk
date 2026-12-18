/**
 * BRC-100 HTTP server for dApp connectivity.
 *
 * Exposes all 28 WalletInterface methods as POST endpoints.
 * - HTTP  on 127.0.0.1:3321
 * - HTTPS on 127.0.0.1:2121 (self-signed cert, trusted on first run)
 *
 * Sensitive methods route through the WebView for user approval.
 * Compatible with `new WalletClient('auto')` from `@bsv/sdk`.
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import type { WalletInterface } from '@bsv/sdk'
import type { Server } from 'bun'
import { createLogger, createRequestLogger } from 'evlog'
import type { PermissionRequest } from '../shared/types'
import {
	CHAT_REQUIRED_HEADER,
	handleChatRequest,
	validateChatAuth,
} from './ai-chat-handler'
import { getWallet } from './wallet-manager'

import {
	WALLET_HOST,
	WALLET_HTTPS_PORT,
	WALLET_HTTP_PORT,
} from '../shared/constants'

const HTTP_PORT = WALLET_HTTP_PORT
const HTTPS_PORT = WALLET_HTTPS_PORT
const HOST = WALLET_HOST

const CERT_DIR = `${process.env.HOME}/.1sat-wallet/certs`
const CERT_PATH = `${CERT_DIR}/server.crt`
const KEY_PATH = `${CERT_DIR}/server.key`
const SSL_PROMPTED_FLAG = `${CERT_DIR}/.ssl-prompted`

const CORS_HEADERS: Record<string, string> = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': '*',
	'Access-Control-Allow-Headers': '*',
	'Access-Control-Allow-Private-Network': 'true',
}

/**
 * Restricted CORS for the AI chat endpoint.
 * Only the app's own localhost origin is allowed, and the custom
 * X-Requested-With header must be explicitly permitted so the browser
 * triggers a preflight that external sites cannot satisfy.
 */
function chatCorsHeaders(req: Request): Record<string, string> {
	const origin = req.headers.get('Origin') ?? ''
	// This endpoint is localhost-only (bound to 127.0.0.1). The custom
	// X-Requested-With header + auth check prevents external abuse.
	// Electrobun webviews send non-standard origins (views://mainview)
	// that WebKit treats as opaque — only wildcard works for these.
	const isLocal =
		!origin ||
		origin === 'null' ||
		origin.startsWith('views://') ||
		origin.startsWith('file://') ||
		/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
	return {
		'Access-Control-Allow-Origin': isLocal ? '*' : 'null',
		'Access-Control-Allow-Methods': 'POST, OPTIONS',
		'Access-Control-Allow-Headers': `Content-Type, ${CHAT_REQUIRED_HEADER}`,
		'Access-Control-Max-Age': '86400',
	}
}

const MANIFEST = {
	short_name: '1Sat',
	name: '1Sat',
	icons: [
		{
			src: 'favicon.ico',
			sizes: '64x64 32x32 24x24 16x16',
			type: 'image/x-icon',
		},
	],
	start_url: '.',
	display: 'standalone',
	theme_color: '#000000',
	background_color: '#000000',
	babbage: {
		trust: {
			name: '1Sat',
			note: 'Bitcoin wallet with ordinals, tokens, and identity',
			icon: 'https://1sat.app/favicon.ico',
			publicKey:
				'0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
		},
	},
}

/** All 28 BRC-100 WalletInterface method names. */
const WALLET_METHODS = [
	'createAction',
	'signAction',
	'abortAction',
	'listActions',
	'internalizeAction',
	'listOutputs',
	'relinquishOutput',
	'getPublicKey',
	'revealCounterpartyKeyLinkage',
	'revealSpecificKeyLinkage',
	'encrypt',
	'decrypt',
	'createHmac',
	'verifyHmac',
	'createSignature',
	'verifySignature',
	'acquireCertificate',
	'listCertificates',
	'proveCertificate',
	'relinquishCertificate',
	'discoverByIdentityKey',
	'discoverByAttributes',
	'isAuthenticated',
	'waitForAuthentication',
	'getHeight',
	'getHeaderForHeight',
	'getNetwork',
	'getVersion',
] as const

type WalletMethod = (typeof WALLET_METHODS)[number]

/** Methods that take no meaningful args — pass `{}` as the first argument. */
const NO_ARG_METHODS = new Set<WalletMethod>([
	'isAuthenticated',
	'waitForAuthentication',
	'getHeight',
	'getNetwork',
	'getVersion',
])

const walletMethodSet = new Set<string>(WALLET_METHODS)

// ---------------------------------------------------------------------------
// Manifest-based trust
// ---------------------------------------------------------------------------

/** Cache of trusted origins (origin → true/false). TTL: session lifetime. */
const trustedOriginCache = new Map<string, boolean>()

/**
 * Check if an origin has a trusted manifest.
 *
 * Fetches `http(s)://<origin>/manifest.json` and checks for a
 * `babbage.trust` section. Origins with a valid trust manifest are
 * auto-approved for sensitive wallet methods.
 *
 * Our own BRC-100 server also serves a manifest — the 1sat-stack
 * sidecar at 127.0.0.1:8080 has one too. This replaces the old
 * hardcoded localhost exception with proper manifest-based trust.
 */
async function isOriginTrusted(origin: string): Promise<boolean> {
	if (trustedOriginCache.has(origin)) {
		return trustedOriginCache.get(origin)!
	}

	// For 1sat:// origins, check ORDFS metadata for trust declarations
	if (origin.startsWith('1sat://')) {
		const path = origin.slice(7)
		try {
			const res = await fetch(
				`http://127.0.0.1:8080/1sat/ordfs/metadata/${path}`,
				{ signal: AbortSignal.timeout(3000) },
			)
			if (res.ok) {
				const metadata = (await res.json()) as Record<string, unknown>
				const map = metadata.map as Record<string, unknown> | undefined
				const trust = map?.trust as Record<string, unknown> | undefined
				// Check MAP metadata for trust declaration
				if (trust?.publicKey) {
					const log = createLogger({ context: 'trust' })
					log.set({ event: 'origin_trusted', scheme: '1sat', origin })
					log.emit()
					trustedOriginCache.set(origin, true)
					return true
				}
			}
		} catch {
			// ORDFS metadata not available — not trusted
		}
		trustedOriginCache.set(origin, false)
		return false
	}

	// Try to fetch the origin's manifest
	const schemes = origin.includes(':') ? [''] : ['https://', 'http://']
	for (const scheme of schemes) {
		const manifestUrl = `${scheme}${origin}/manifest.json`
		try {
			const res = await fetch(manifestUrl, {
				signal: AbortSignal.timeout(3000),
			})
			if (!res.ok) continue

			const manifest = (await res.json()) as Record<string, unknown>
			const babbage = manifest.babbage as Record<string, unknown> | undefined
			const trust = babbage?.trust as Record<string, unknown> | undefined

			if (trust?.name && trust?.publicKey) {
				const log = createLogger({ context: 'trust' })
				log.set({
					event: 'origin_trusted',
					scheme: 'manifest',
					origin,
					trustName: trust.name,
				})
				log.emit()
				trustedOriginCache.set(origin, true)
				return true
			}
		} catch {
			// Manifest not available or invalid — not trusted
		}
	}

	trustedOriginCache.set(origin, false)
	return false
}

/** Methods that require user approval via the WebView permission dialog. */
const SENSITIVE_METHODS = new Set<WalletMethod>([
	'createAction',
	'signAction',
	'encrypt',
	'decrypt',
	'createSignature',
	'createHmac',
	'acquireCertificate',
])

const PERMISSION_TIMEOUT_MS = 60_000

interface PendingPermission {
	resolve: (result: unknown) => void
	reject: (error: Error) => void
	method: string
	args: unknown
	origin: string
	timer: ReturnType<typeof setTimeout>
}

const pendingPermissions = new Map<string, PendingPermission>()

type PermissionPusher = (request: PermissionRequest) => void
let permissionPusher: PermissionPusher | undefined

/** Set the callback that pushes permission requests to the WebView. */
export function setPermissionPusher(fn: PermissionPusher): void {
	permissionPusher = fn
}

/**
 * Resolve a pending permission request.
 * Called from the RPC handler when the WebView responds.
 */
export function resolvePermission(params: {
	requestId: string
	approved: boolean
	error?: string
}): { success: boolean } {
	const pending = pendingPermissions.get(params.requestId)
	if (!pending) {
		const log = createLogger({ context: 'permissions' })
		log.set({ event: 'resolve_unknown_request', requestId: params.requestId })
		log.emit()
		return { success: false }
	}

	clearTimeout(pending.timer)
	pendingPermissions.delete(params.requestId)

	if (!params.approved) {
		pending.reject(new Error(params.error ?? 'User denied permission'))
		return { success: true }
	}

	// User approved — execute the wallet method
	const wallet: WalletInterface | undefined = getWallet()?.wallet
	if (!wallet) {
		pending.reject(new Error('Wallet is locked'))
		return { success: true }
	}

	const fn = wallet[pending.method as WalletMethod] as (
		args: unknown,
		originator: string,
	) => Promise<unknown>

	fn.call(wallet, pending.args, pending.origin)
		.then((result) => pending.resolve(result))
		.catch((err) =>
			pending.reject(err instanceof Error ? err : new Error(String(err))),
		)

	return { success: true }
}

/**
 * Request user permission for a sensitive wallet method.
 * Returns a Promise that resolves with the wallet method result or rejects on denial/timeout.
 */
function requestPermission(
	requestId: string,
	method: string,
	origin: string,
	args: unknown,
): Promise<unknown> {
	if (!permissionPusher) {
		return Promise.reject(
			new Error('Permission system not initialized — WebView not connected'),
		)
	}

	return new Promise<unknown>((resolve, reject) => {
		const timer = setTimeout(() => {
			pendingPermissions.delete(requestId)
			reject(new Error('Permission request timed out (60s)'))
		}, PERMISSION_TIMEOUT_MS)

		pendingPermissions.set(requestId, {
			resolve,
			reject,
			method,
			args,
			origin,
			timer,
		})

		permissionPusher!({ requestId, method, origin, args })
	})
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
	})
}

function parseOrigin(req: Request): string {
	// Check for 1sat:// origin from CWI preload relay
	const satOrigin = req.headers.get('X-1Sat-Origin')
	if (satOrigin?.startsWith('1sat://')) return satOrigin

	// Standard HTTP origin
	const origin = req.headers.get('Origin')
	if (origin) {
		try {
			return new URL(origin).host
		} catch {
			return origin
		}
	}
	const originator = req.headers.get('Originator')
	if (originator) {
		try {
			const candidate = originator.includes('://')
				? originator
				: `http://${originator}`
			return new URL(candidate).host
		} catch {
			return originator
		}
	}
	return 'unknown'
}

/** Shared fetch handler for both HTTP and HTTPS servers. */
async function handleRequest(req: Request): Promise<Response> {
	const url = new URL(req.url)
	const pathname = url.pathname
	const log = createRequestLogger(req)
	log.set({
		route: pathname,
		method: req.method,
		origin: req.headers.get('Origin') ?? undefined,
	})

	// /api/chat uses restricted CORS — handle separately before the wildcard CORS preflight
	if (pathname === '/api/chat') {
		const corsHeaders = chatCorsHeaders(req)
		if (req.method === 'OPTIONS') {
			log.set({ status: 204, type: 'preflight' })
			log.emit()
			return new Response(null, { status: 204, headers: corsHeaders })
		}
		if (req.method === 'POST') {
			// Validate auth header
			const authError = validateChatAuth(req)
			if (authError) {
				log.set({ status: 403, error: 'auth_failed' })
				log.emit()
				return authError
			}
			const response = await handleChatRequest(req)
			// Append CORS headers to the streaming response
			for (const [k, v] of Object.entries(corsHeaders)) {
				response.headers.set(k, v)
			}
			log.set({ status: response.status, type: 'streaming' })
			log.emit()
			return response
		}
	}

	// Handle CORS preflight for all other routes
	if (req.method === 'OPTIONS') {
		return new Response(null, { status: 204, headers: CORS_HEADERS })
	}

	// GET /api/models — fetch model list from the configured provider
	if (req.method === 'GET' && pathname === '/api/models') {
		const provider = url.searchParams.get('provider') ?? 'ollama'
		const baseUrl = url.searchParams.get('baseUrl') ?? ''
		const apiKey = url.searchParams.get('apiKey') ?? ''

		try {
			let modelsUrl: string
			const headers: Record<string, string> = {}

			if (provider === 'ollama') {
				modelsUrl = 'http://localhost:11434/api/tags'
			} else if (provider === 'lmstudio') {
				modelsUrl = `${baseUrl || 'http://localhost:1234/v1'}/models`
			} else if (provider === 'anthropic') {
				if (!apiKey) {
					return jsonResponse(
						{
							error: 'API key required for Anthropic. Add it in Settings → AI.',
						},
						400,
					)
				}
				modelsUrl = `${baseUrl || 'https://api.anthropic.com'}/v1/models`
				headers['x-api-key'] = apiKey
				headers['anthropic-version'] = '2023-06-01'
			} else if (provider === 'openai') {
				if (!apiKey) {
					return jsonResponse(
						{ error: 'API key required for OpenAI. Add it in Settings → AI.' },
						400,
					)
				}
				modelsUrl = `${baseUrl || 'https://api.openai.com/v1'}/models`
				headers.Authorization = `Bearer ${apiKey}`
			} else {
				// OpenRouter and other OpenAI-compatible providers
				modelsUrl = `${baseUrl || 'https://openrouter.ai/api/v1'}/models`
				if (apiKey) {
					headers.Authorization = `Bearer ${apiKey}`
				}
			}

			const res = await fetch(modelsUrl, {
				headers,
				signal: AbortSignal.timeout(5000),
			})
			if (!res.ok) {
				return jsonResponse(
					{ error: `Provider returned ${res.status}` },
					res.status,
				)
			}
			const data = (await res.json()) as Record<string, unknown>

			// Ollama returns { models: [{ name, size }] }
			// OpenAI-compatible returns { data: [{ id }] }
			let models: Array<{ name: string; size: number }>
			if (Array.isArray(data.models)) {
				models = (data.models as Array<{ name: string; size: number }>).map(
					(m) => ({
						name: m.name,
						size: m.size ?? 0,
					}),
				)
			} else if (Array.isArray(data.data)) {
				models = (data.data as Array<{ id: string }>).map((m) => ({
					name: m.id,
					size: 0,
				}))
			} else {
				models = []
			}

			return jsonResponse({ models })
		} catch {
			return jsonResponse(
				{ error: `Could not connect to ${provider}. Is it running?` },
				503,
			)
		}
	}

	// GET /manifest.json
	if (req.method === 'GET' && pathname === '/manifest.json') {
		return jsonResponse(MANIFEST)
	}

	// POST /<walletMethod>
	if (req.method === 'POST') {
		const method = pathname.slice(1) // strip leading /

		if (!walletMethodSet.has(method)) {
			return jsonResponse({ error: `Unknown endpoint: ${pathname}` }, 404)
		}

		const wallet: WalletInterface | undefined = getWallet()?.wallet
		if (!wallet) {
			return jsonResponse({ error: 'Wallet is locked' }, 503)
		}

		const origin = parseOrigin(req)
		const methodName = method as WalletMethod

		try {
			const args = NO_ARG_METHODS.has(methodName) ? {} : await req.json()

			// Check if the requesting origin has a trusted manifest
			const trusted = await isOriginTrusted(origin)
			log.set({ walletMethod: methodName, trusted, walletOrigin: origin })

			// Sensitive methods require user approval — unless origin is trusted via manifest
			if (SENSITIVE_METHODS.has(methodName) && !trusted) {
				const requestId = crypto.randomUUID()
				const result = await requestPermission(
					requestId,
					methodName,
					origin,
					args,
				)
				log.set({ status: 200, permissionFlow: 'approved' })
				log.emit()
				return jsonResponse(result)
			}

			// Non-sensitive methods (or trusted origins) execute directly
			const fn = wallet[methodName] as (
				args: unknown,
				originator: string,
			) => Promise<unknown>
			const result = await fn.call(wallet, args, origin)
			log.set({ status: 200 })
			log.emit()
			return jsonResponse(result)
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err)
			log.set({ status: 400, error: message })
			log.emit()
			console.error(`[BRC-100] ${methodName} error:`, err)
			return jsonResponse({ error: message }, 400)
		}
	}

	log.set({ status: 404 })
	log.emit()
	return jsonResponse({ error: `Not found: ${pathname}` }, 404)
}

/** Check if the certificate is expired or within 7 days of expiry. */
function isCertExpired(certPath: string): boolean {
	const proc = Bun.spawnSync([
		'openssl',
		'x509',
		'-enddate',
		'-noout',
		'-in',
		certPath,
	])
	if (proc.exitCode !== 0) return true
	const output = new TextDecoder().decode(proc.stdout)
	// output: "notAfter=Mar 22 15:43:16 2027 GMT\n"
	const match = output.match(/notAfter=(.+)/)
	if (!match) return true
	const expiry = new Date(match[1])
	const sevenDaysFromNow = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
	return expiry < sevenDaysFromNow
}

/** Generate a new self-signed TLS certificate in ~/.1sat-wallet/certs/. */
function generateCert(): void {
	mkdirSync(CERT_DIR, { recursive: true })

	const proc = Bun.spawnSync([
		'openssl',
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-keyout',
		KEY_PATH,
		'-out',
		CERT_PATH,
		'-days',
		'365',
		'-nodes',
		'-subj',
		'/CN=localhost',
		'-addext',
		'subjectAltName=DNS:localhost,IP:127.0.0.1',
	])

	if (proc.exitCode !== 0) {
		throw new Error(
			`Failed to generate SSL cert: ${new TextDecoder().decode(proc.stderr)}`,
		)
	}
}

/**
 * Ensure a valid self-signed TLS certificate exists in ~/.1sat-wallet/certs/.
 * Generates a new cert on first run or when the existing one is expired
 * (or within 7 days of expiry).
 */
async function ensureCert(): Promise<{ cert: string; key: string }> {
	const certExists = existsSync(CERT_PATH) && existsSync(KEY_PATH)

	if (certExists && !isCertExpired(CERT_PATH)) {
		return {
			cert: readFileSync(CERT_PATH, 'utf-8'),
			key: readFileSync(KEY_PATH, 'utf-8'),
		}
	}

	if (certExists) {
		const log = createLogger({ context: 'tls' })
		log.set({ event: 'cert_expiring', action: 'regenerating' })
		log.emit()
		// Delete the trust flag so the new cert is re-trusted
		if (existsSync(SSL_PROMPTED_FLAG)) {
			unlinkSync(SSL_PROMPTED_FLAG)
		}
	}

	generateCert()

	return {
		cert: readFileSync(CERT_PATH, 'utf-8'),
		key: readFileSync(KEY_PATH, 'utf-8'),
	}
}

/**
 * Prompt macOS to trust the self-signed certificate (once).
 * Writes a flag file so the user is only prompted on first run.
 */
function promptCertTrust(): void {
	if (existsSync(SSL_PROMPTED_FLAG)) return
	if (process.platform !== 'darwin') {
		// Only macOS uses security CLI; skip on other platforms
		Bun.write(SSL_PROMPTED_FLAG, '')
		return
	}

	const tlsLog = createLogger({ context: 'tls' })
	tlsLog.set({ event: 'requesting_macos_trust' })
	tlsLog.emit()

	const proc = Bun.spawnSync([
		'security',
		'add-trusted-cert',
		'-d',
		'-r',
		'trustRoot',
		'-k',
		`${process.env.HOME}/Library/Keychains/login.keychain-db`,
		CERT_PATH,
	])

	if (proc.exitCode !== 0) {
		const log = createLogger({ context: 'tls' })
		log.set({
			event: 'cert_trust_failed',
			detail: new TextDecoder().decode(proc.stderr),
		})
		log.emit()
		console.warn(
			`[BRC-100] Could not auto-trust cert (user may have cancelled): ${new TextDecoder().decode(proc.stderr)}`,
		)
	} else {
		const log = createLogger({ context: 'tls' })
		log.set({ event: 'cert_trusted' })
		log.emit()
	}

	// Write flag regardless — don't re-prompt if user cancelled
	Bun.write(SSL_PROMPTED_FLAG, '')
}

let httpServer: Server<undefined> | undefined
let httpsServer: Server<undefined> | undefined

export async function startWalletServer(): Promise<void> {
	if (httpServer) return

	// Start HTTP server
	httpServer = Bun.serve({
		hostname: HOST,
		port: HTTP_PORT,
		idleTimeout: 120, // AI chat streaming can take 60s+ for model loading
		fetch: handleRequest,
	})
	const httpLog = createLogger({ context: 'startup' })
	httpLog.set({ event: 'http_listening', host: HOST, port: HTTP_PORT })
	httpLog.emit()

	// Start HTTPS server
	try {
		const { cert, key } = await ensureCert()
		promptCertTrust()

		httpsServer = Bun.serve({
			hostname: HOST,
			port: HTTPS_PORT,
			tls: { cert, key },
			fetch: handleRequest,
		})
		const httpsLog = createLogger({ context: 'startup' })
		httpsLog.set({ event: 'https_listening', host: HOST, port: HTTPS_PORT })
		httpsLog.emit()
	} catch (err) {
		const log = createLogger({ context: 'startup' })
		log.set({
			event: 'https_start_failed',
			error: err instanceof Error ? err.message : String(err),
		})
		log.emit()
		console.error(
			'[BRC-100] Failed to start HTTPS server:',
			err instanceof Error ? err.message : err,
		)
	}
}

export function stopWalletServer(): void {
	if (httpServer) {
		httpServer.stop()
		httpServer = undefined
	}
	if (httpsServer) {
		httpsServer.stop()
		httpsServer = undefined
	}
	if (!httpServer && !httpsServer) {
		const log = createLogger({ context: 'shutdown' })
		log.set({ event: 'wallet_server_stopped' })
		log.emit()
	}
}
