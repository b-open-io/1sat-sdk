/**
 * OpNS commands — id-first wallet spends; external buy with outpoint/BEEF.
 *
 * The SDK's name actions submit to no name overlay. With
 * `--opns-overlay <instance root url>` a command submits the signed
 * transaction to `tm_opns` there itself; without it, it says so.
 */

import {
	buyOpns,
	cancelOpnsListing,
	collectOpnsSales,
	deliverOpns,
	deregisterOpns,
	getDisplayValue,
	internalizeOpns,
	listOpns,
	type OpnsOperationResponse,
	registerOpns,
	sellOpns,
	sendOpns,
} from '@1sat/actions'
import { ORDLOCK_V2_TAG, P1SAT_PROTOCOL } from '@1sat/types'
import { Utils } from '@bsv/sdk'
import { confirm, isCancel } from '@clack/prompts'
import type { GlobalFlags } from '../args.js'
import { extractFlag, extractFlags } from '../args.js'
import { idFromTags, parseBeefFlag } from '../beef.js'
import { loadContext } from '../context.js'
import { printCommandHelp } from '../help.js'
import { loadKey } from '../keys.js'
import {
	fatal,
	formatError,
	formatLabel,
	formatValue,
	output,
} from '../output.js'
import {
	type HandleDeliveryResult,
	handleDeliveryReport,
	parseOpnsDestination,
	submitToNameOverlay,
} from './opns-submit.js'

export async function handleOpnsCommand(
	args: string[],
	opts: GlobalFlags,
): Promise<void> {
	const [subcommand, ...rest] = args

	switch (subcommand) {
		case 'register':
			return opnsRegister(rest, opts)
		case 'deregister':
			return opnsDeregister(rest, opts)
		case 'lookup':
			return opnsLookup(rest, opts)
		case 'sell':
			return opnsSell(rest, opts)
		case 'buy':
			return opnsBuy(rest, opts)
		case 'cancel-listing':
			return opnsCancelListingCmd(rest, opts)
		case 'send':
			return opnsSend(rest, opts)
		case 'internalize':
			return opnsInternalize(rest, opts)
		case 'collect':
			return opnsCollect(rest, opts)
		case 'deliver':
			return opnsDeliver(rest, opts)
		default:
			printCommandHelp('opns', opts.json)
			if (subcommand && subcommand !== 'help') {
				process.exit(1)
			}
	}
}

function requireId(args: string[]): string {
	const id = extractFlag(args, '--id')
	if (!id) fatal('Missing --id <tracking-id>')
	return id
}

/**
 * Print a handle send or re-delivery. A failed delivery prints what delivers
 * it again and sets a failing exit code.
 */
function printHandleDelivery(
	result: HandleDeliveryResult,
	opts: GlobalFlags,
): void {
	const { data, failed } = handleDeliveryReport(result, !!opts.json)
	if (failed && !opts.json) {
		console.error(formatError(`Error: ${result.error}`))
	}
	output(data, opts)
	if (failed) process.exitCode = 1
}

/** `--opns-overlay`: the name instance the action submits to. */
function requireOverlay(args: string[]): string {
	const opnsOverlay = extractFlag(args, '--opns-overlay')
	if (!opnsOverlay) fatal('Missing --opns-overlay <instance root url>')
	return opnsOverlay
}

/**
 * Print a name action's result: the txid and what the name overlay said.
 * When the overlay took nothing or failed, also the transaction (Atomic BEEF
 * hex), which can be submitted again.
 */
function finishNameAction(
	result: OpnsOperationResponse,
	opts: GlobalFlags,
): void {
	if (result.error) fatal(result.error)
	if (opts.json) {
		output(result, opts)
		return
	}
	const { txid, tx, overlay } = result
	const said = overlay?.note ?? overlay?.error
	output(
		{
			txid,
			...(overlay && { overlay: said ?? overlay.steak }),
			...(said && tx && { tx: Utils.toHex(tx) }),
		},
		opts,
	)
}

/**
 * Print a name action's result. With an instance root, first submit its
 * `tx` to `tm_opns` there; without one, say it was not submitted.
 */
async function submitAndFinish(
	result: { txid?: string; tx?: number[]; error?: string },
	opnsOverlay: string | undefined,
	opts: GlobalFlags,
): Promise<void> {
	if (result.error) fatal(result.error)
	let submission: Awaited<ReturnType<typeof submitToNameOverlay>>
	try {
		submission = await submitToNameOverlay(result.tx, opnsOverlay)
	} catch (e) {
		fatal(
			`${result.txid}: tm_opns submit failed: ${e instanceof Error ? e.message : String(e)}`,
		)
	}
	if (opts.json) {
		output({ ...result, ...submission }, opts)
		return
	}
	output(
		submission.submitted
			? { txid: result.txid, steak: submission.steak }
			: { txid: result.txid, note: submission.note },
		opts,
	)
}

async function opnsRegister(args: string[], opts: GlobalFlags): Promise<void> {
	const id = requireId(args)
	const domain = extractFlag(args, '--domain')
	if (!domain) fatal('Missing --domain <hostname> (e.g. 1sat.name)')
	const name = extractFlag(args, '--name')
	const avatar = extractFlag(args, '--avatar')
	const opnsOverlay = requireOverlay(args)
	const profile = {
		domain,
		...(name ? { name } : {}),
		...(avatar ? { avatar } : {}),
	}

	if (!opts.yes) {
		const ok = await confirm({
			message: `Register identity on OpNS id ${id} at ${domain}?`,
		})
		if (isCancel(ok) || !ok) fatal('Registration cancelled.')
	}

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await registerOpns.execute(ctx, { id, opnsOverlay, profile })
		finishNameAction(result, opts)
	} finally {
		await destroy()
	}
}

async function opnsDeregister(
	args: string[],
	opts: GlobalFlags,
): Promise<void> {
	const id = requireId(args)
	const opnsOverlay = requireOverlay(args)

	if (!opts.yes) {
		const ok = await confirm({
			message: `Deregister identity from OpNS id ${id}?`,
		})
		if (isCancel(ok) || !ok) fatal('Deregistration cancelled.')
	}

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await deregisterOpns.execute(ctx, { id, opnsOverlay })
		finishNameAction(result, opts)
	} finally {
		await destroy()
	}
}

async function opnsLookup(args: string[], opts: GlobalFlags): Promise<void> {
	const limit = Number(extractFlag(args, '--limit') ?? '100')
	const offset = Number(extractFlag(args, '--offset') ?? '0')
	const names = extractFlag(args, '--names')?.split(',').filter(Boolean)
	const ids = extractFlag(args, '--ids')?.split(',').filter(Boolean)
	const tags = extractFlag(args, '--tags')?.split(',').filter(Boolean)
	const tagQueryMode = extractFlag(args, '--tag-query-mode') as
		| 'all'
		| 'any'
		| undefined
	const include = extractFlag(args, '--include') as
		| 'locking scripts'
		| 'entire transactions'
		| undefined

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await listOpns.execute(ctx, {
			limit,
			offset,
			names,
			ids,
			tags,
			tagQueryMode,
			include,
		})

		if (opts.json) {
			output(result.outputs, opts)
			return
		}

		if (result.outputs.length === 0) {
			output('No OpNS names found.', opts)
			return
		}

		for (const o of result.outputs) {
			const id = idFromTags(o.tags) ?? ''
			const nameTag = getDisplayValue(o, 'name', 'name') ?? ''
			const publishedTag = o.tags?.find((t) => t === 'opns:published')
			const status = publishedTag ? 'registered' : 'unregistered'
			const price = o.tags?.some((t) => t === ORDLOCK_V2_TAG)
				? (o.tags
						?.find((t) => t.startsWith('price:'))
						?.slice('price:'.length) ?? '?')
				: undefined
			const listed = price ? `  ${formatLabel(`listed @ ${price}`)}` : ''

			console.log(
				`  ${formatValue(id)}  ${formatValue(o.outpoint)}  ${nameTag ? formatValue(nameTag) : ''}  ${formatLabel(status)}${listed}`,
			)
		}

		console.log(`\n  ${result.outputs.length} OpNS name(s) found.`)
	} finally {
		await destroy()
	}
}

async function opnsCancelListingCmd(
	args: string[],
	opts: GlobalFlags,
): Promise<void> {
	const id = requireId(args)
	const opnsOverlay = requireOverlay(args)

	if (!opts.yes) {
		const ok = await confirm({
			message: `Cancel listing for OpNS id ${id}?`,
		})
		if (isCancel(ok) || !ok) fatal('Cancellation cancelled.')
	}

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await cancelOpnsListing.execute(ctx, { id, opnsOverlay })
		finishNameAction(result, opts)
	} finally {
		await destroy()
	}
}

async function opnsSell(args: string[], opts: GlobalFlags): Promise<void> {
	const id = requireId(args)
	const priceStr = extractFlag(args, '--price')
	const payAddress = extractFlag(args, '--pay-address')
	const opnsOverlay = requireOverlay(args)

	if (!priceStr) fatal('Missing --price <satoshis>')
	const price = Number(priceStr)
	if (!Number.isFinite(price) || price <= 0) {
		fatal('--price must be a positive number')
	}

	if (!opts.yes) {
		const ok = await confirm({
			message: `List OpNS id ${id} for sale at ${price} satoshis?`,
		})
		if (isCancel(ok) || !ok) fatal('Listing cancelled.')
	}

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await sellOpns.execute(ctx, {
			id,
			price,
			opnsOverlay,
			...(payAddress && { payAddress }),
		})
		finishNameAction(result, opts)
	} finally {
		await destroy()
	}
}

async function opnsSend(args: string[], opts: GlobalFlags): Promise<void> {
	const id = requireId(args)
	const to = extractFlag(args, '--to')
	if (!to) fatal('Missing --to <handle|identityKey|address|self>')
	const memo = extractFlag(args, '--memo')
	const opnsOverlay = extractFlag(args, '--opns-overlay')

	const dest = parseOpnsDestination(to)

	if (!opts.yes) {
		const ok = await confirm({
			message: `Send OpNS id ${id} to ${to}?`,
		})
		if (isCancel(ok) || !ok) fatal('Send cancelled.')
	}

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await sendOpns.execute(ctx, {
			id,
			...dest,
			...(dest.handle && memo !== undefined && { memo }),
		})
		if (dest.handle) {
			// Delivered to the handle; the recipient publishes it.
			printHandleDelivery(result, opts)
			return
		}
		await submitAndFinish(result, opnsOverlay, opts)
	} finally {
		await destroy()
	}
}

async function opnsBuy(args: string[], opts: GlobalFlags): Promise<void> {
	const outpoint = extractFlag(args, '--outpoint')
	const beef = parseBeefFlag(extractFlag(args, '--beef'))
	const name = extractFlag(args, '--name')
	const origin = extractFlag(args, '--origin')
	const opnsOverlay = extractFlag(args, '--opns-overlay')

	if (!outpoint) fatal('Missing --outpoint <txid.vout>')

	if (!opts.yes) {
		const ok = await confirm({
			message: `Purchase OpNS listing ${outpoint}?`,
		})
		if (isCancel(ok) || !ok) fatal('Purchase cancelled.')
	}

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await buyOpns.execute(ctx, {
			outpoint,
			...(beef && { inputBEEF: beef }),
			...(name && { name }),
			...(origin && { origin }),
		})
		await submitAndFinish(result, opnsOverlay, opts)
	} finally {
		await destroy()
	}
}

async function opnsInternalize(
	args: string[],
	opts: GlobalFlags,
): Promise<void> {
	const beef = parseBeefFlag(extractFlag(args, '--beef'))
	// No --key-id: the name tuple ([1,'opns name'], key ID = the name). With
	// it: the old tuple, for mints already paid to an old address.
	const keyID = extractFlag(args, '--key-id')

	if (!beef) fatal('Missing --beef <file|hex|base64>')

	if (!opts.yes) {
		const ok = await confirm({
			message: 'Internalize OpNS mint AtomicBEEF into wallet?',
		})
		if (isCancel(ok) || !ok) fatal('Internalize cancelled.')
	}

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await internalizeOpns.execute(ctx, {
			tx: beef,
			...(keyID !== undefined && { protocolID: P1SAT_PROTOCOL, keyID }),
		})
		if (result.error) fatal(result.error)
		output(opts.json ? result : result, opts)
	} finally {
		await destroy()
	}
}

async function opnsCollect(args: string[], opts: GlobalFlags): Promise<void> {
	const opnsOverlay = extractFlag(args, '--opns-overlay')
	if (!opnsOverlay) fatal('Missing --opns-overlay <instance root url>')

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await collectOpnsSales.execute(ctx, { opnsOverlay })
		if (opts.json) {
			output(result, opts)
			if (result.error) process.exit(1)
			return
		}
		if (result.error) fatal(result.error)
		for (const c of result.collected) {
			console.log(
				`  collected ${formatValue(c.outpoint)}  ${c.name ? formatValue(c.name) : ''}  ${formatLabel(`${c.satoshis} sats in ${c.txid}`)}`,
			)
		}
		for (const c of result.cancelled) {
			console.log(
				`  cancelled ${formatValue(c.outpoint)}  ${formatLabel(c.txid)}`,
			)
		}
		for (const s of result.skipped) {
			console.log(`  skipped ${formatValue(s.outpoint)}: ${s.reason}`)
		}
		console.log(
			`\n  ${result.collected.length} sale(s) collected, ${result.cancelled.length} cancelled, ${result.skipped.length} skipped.`,
		)
	} finally {
		await destroy()
	}
}

async function opnsDeliver(args: string[], opts: GlobalFlags): Promise<void> {
	const txid = extractFlag(args, '--txid')
	const beefFlag = extractFlag(args, '--beef')
	const handle = extractFlag(args, '--to')
	const memo = extractFlag(args, '--memo')
	const tags = extractFlags(args, '--tags')
	if (!txid === !beefFlag) {
		fatal('Give exactly one of --txid <txid> or --beef <file|hex|base64>')
	}
	const tx = beefFlag ? parseBeefFlag(beefFlag) : undefined
	if (beefFlag && !tx) fatal('Could not read --beef')
	if (tx && !handle) fatal('Missing --to <handle> (required with --beef)')

	const privateKey = await loadKey()
	const { ctx, destroy } = await loadContext(privateKey, { chain: opts.chain })

	try {
		const result = await deliverOpns.execute(ctx, {
			...(txid ? { txid } : { tx }),
			...(handle && { handle }),
			...(memo !== undefined && { memo }),
			...(tags.length > 0 && { tags }),
		})
		printHandleDelivery(result, opts)
	} finally {
		await destroy()
	}
}
