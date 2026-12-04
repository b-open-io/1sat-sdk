/**
 * Authenticated HTTP client using CLI wallet keys (BRC-104 AuthFetch).
 *
 *   1sat authfetch <method> <url> [--body <json|@file> | --body-hex <hex> |
 *     --body-file <path>] [--header 'K: V']...
 *
 * --body-hex and --body-file send raw bytes (default Content-Type
 * application/octet-stream). A response that is not text or JSON prints as hex.
 *
 * Authenticates first; only GET/HEAD may retry public routes without auth.
 * Payment requires --yes or interactive confirmation.
 */

import { readFileSync } from 'node:fs'
import { confirm, isCancel } from '@clack/prompts'
import type { GlobalFlags } from '../args.js'
import { loadContext } from '../context.js'
import { printCommandHelp } from '../help.js'
import { loadKey } from '../keys.js'
import { fatal, output } from '../output.js'
import {
	bodyFromHex,
	createApprovalAuth,
	readResponseBody,
	requestWithApproval,
} from './authfetch-request.js'

const METHODS = new Set([
	'GET',
	'POST',
	'PUT',
	'PATCH',
	'DELETE',
	'HEAD',
	'OPTIONS',
])

export async function handleAuthfetchCommand(
	args: string[],
	opts: GlobalFlags,
): Promise<void> {
	if (
		!args[0] ||
		args[0] === 'help' ||
		args.includes('--help') ||
		args.includes('-h')
	) {
		printCommandHelp('authfetch', opts.json)
		return
	}

	let method: string | undefined
	let url: string | undefined
	let bodyRaw: string | undefined
	let bodyHex: string | undefined
	let bodyFile: string | undefined
	const headerArgs: string[] = []

	for (let i = 0; i < args.length; i++) {
		const a = args[i]
		if (a === '--body') {
			bodyRaw = args[++i]
			if (bodyRaw === undefined) fatal('--body requires a value')
			continue
		}
		if (a === '--body-hex') {
			bodyHex = args[++i]
			if (bodyHex === undefined) fatal('--body-hex requires a value')
			continue
		}
		if (a === '--body-file') {
			bodyFile = args[++i]
			if (bodyFile === undefined) fatal('--body-file requires a value')
			continue
		}
		if (a === '--header') {
			const h = args[++i]
			if (h === undefined) fatal('--header requires a value')
			headerArgs.push(h)
			continue
		}
		if (a.startsWith('--')) {
			fatal(`Unknown flag: ${a}`)
		}
		if (!method) {
			method = a.toUpperCase()
			continue
		}
		if (!url) {
			url = a
			continue
		}
		fatal(`Unexpected argument: ${a}`)
	}

	if (!method || !METHODS.has(method)) {
		fatal(
			`Usage: 1sat authfetch <method> <url> [--body …] [--header 'K: V']…\nUnknown or missing method: ${method ?? ''}`,
		)
	}
	if (!url) fatal('Missing URL')
	try {
		new URL(url)
	} catch {
		fatal(`Invalid URL: ${url}`)
	}

	const headers: Record<string, string> = {}
	for (const h of headerArgs) {
		const i = h.indexOf(':')
		if (i <= 0) fatal(`Invalid --header (want 'Name: value'): ${h}`)
		headers[h.slice(0, i).trim()] = h.slice(i + 1).trim()
	}

	if ([bodyRaw, bodyHex, bodyFile].filter((b) => b !== undefined).length > 1) {
		fatal('--body, --body-hex and --body-file are exclusive')
	}
	const hasContentType = Object.keys(headers).some(
		(k) => k.toLowerCase() === 'content-type',
	)
	let body: string | Uint8Array<ArrayBuffer> | undefined
	if (bodyRaw !== undefined) {
		body = bodyRaw.startsWith('@')
			? readFileSync(bodyRaw.slice(1), 'utf8')
			: bodyRaw
		if (!hasContentType) headers['Content-Type'] = 'application/json'
	} else if (bodyHex !== undefined || bodyFile !== undefined) {
		try {
			body =
				bodyHex !== undefined
					? bodyFromHex(bodyHex)
					: new Uint8Array(readFileSync(bodyFile as string))
		} catch (error) {
			fatal(error instanceof Error ? error.message : String(error))
		}
		if (!hasContentType) headers['Content-Type'] = 'application/octet-stream'
	}

	const privateKey = await loadKey()
	const { walletResult, destroy } = await loadContext(privateKey, {
		chain: opts.chain,
	})

	try {
		const { auth, authorizePayment } = createApprovalAuth(walletResult.wallet)
		const init = {
			method,
			headers,
			...(body !== undefined ? { body } : {}),
		}

		const res = await requestWithApproval(
			url,
			init,
			{
				yes: opts.yes,
				interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
			},
			{
				auth,
				authorizePayment,
				plainFetch: fetch,
				confirmPayment: async (message) => {
					const ok = await confirm({ message })
					return !isCancel(ok) && ok === true
				},
			},
		)
		if ('error' in res) {
			output(res, opts)
			process.exitCode = 1
			return
		}

		const read = await readResponseBody(res)

		if (opts.json) {
			output(
				{
					status: res.status,
					ok: res.ok,
					headers: Object.fromEntries(res.headers.entries()),
					...('bodyHex' in read
						? { bodyHex: read.bodyHex }
						: { body: read.parsed }),
				},
				opts,
			)
			if (!res.ok) process.exit(1)
			return
		}

		if (!opts.quiet) {
			console.log(`${res.status} ${res.statusText || ''}`.trim())
		}
		if ('bodyHex' in read) {
			console.log(read.bodyHex)
		} else if (read.text.length > 0) {
			console.log(
				typeof read.parsed === 'string'
					? read.parsed
					: JSON.stringify(read.parsed, null, 2),
			)
		}
		if (!res.ok) process.exit(1)
	} finally {
		await destroy()
	}
}
