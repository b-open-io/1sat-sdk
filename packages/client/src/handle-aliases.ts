import { PublicKey, PushDrop, Signature, Transaction, Utils } from '@bsv/sdk'
import {
	type EcosystemAliasClient,
	type EcosystemAliasLookupOutput,
	normalizeEcosystemAliasDomain,
} from './services/EcosystemAliasClient.js'

const MAX_CLAIMS = 500
const SPECIAL_USE_SUFFIXES = new Set([
	'example',
	'internal',
	'invalid',
	'lan',
	'local',
	'localdomain',
	'localhost',
	'onion',
	'test',
])

export interface HandleManifest {
	metanet?: {
		handles?: { version?: string; resolve?: string; aliases?: unknown }
		trust?: { publicKey?: unknown }
	}
}

/** Domains are ordered by their oldest valid claim, with the preferred one first. */
export class EcosystemAliasConflictError extends Error {
	constructor(
		readonly alias: string,
		readonly domains: readonly string[],
	) {
		super(
			`ecosystem alias ${alias} is claimed by ${domains.join(', ')}; use a fully qualified handle or pin a domain`,
		)
		this.name = 'EcosystemAliasConflictError'
	}
}

interface Claim {
	domain: string
	certifier: string
	height: number
	transactionIndex: number
	outputIndex: number
	txid: string
}

function publicDomain(value: string): string {
	const domain = normalizeEcosystemAliasDomain(value)
	const suffix = domain.split('.').at(-1) ?? ''
	if (
		!/[a-z]/.test(suffix) ||
		SPECIAL_USE_SUFFIXES.has(suffix) ||
		domain.endsWith('.home.arpa')
	) {
		throw new Error('alias claim domain must be a public DNS name')
	}
	return domain
}

function readClaim(
	output: EcosystemAliasLookupOutput,
	alias: string,
): Claim | undefined {
	try {
		const tx = Transaction.fromAtomicBEEF(output.beef)
		const claimOutput = tx.outputs[output.outputIndex]
		// BRC-169 §5.5 sets no amount: any positive-satoshi token is a claim, as the overlay admits it.
		if (!claimOutput || !((claimOutput.satoshis ?? 0) > 0)) return
		const { fields } = PushDrop.decode(claimOutput.lockingScript, 'after')
		const [protocol, version, claimedAlias, rawDomain, key, signature] = fields
		if (
			fields.length !== 6 ||
			Utils.toUTF8(protocol) !== 'ecosystem-alias' ||
			Utils.toUTF8(version) !== '1' ||
			Utils.toUTF8(claimedAlias) !== alias ||
			key.length !== 33
		)
			return
		const domain = Utils.toUTF8(rawDomain)
		if (domain !== publicDomain(domain)) return
		const certifier = Utils.toHex(key)
		const preimage = fields.slice(0, 5).flat()
		if (
			!PublicKey.fromString(certifier).verify(
				preimage,
				Signature.fromDER(signature),
			)
		)
			return

		const txid = tx.id('hex')
		const proof = tx.merklePath
		const leaf = proof?.path[0]?.find(({ hash }) => hash === txid)
		return {
			domain,
			certifier,
			height: leaf && proof ? proof.blockHeight : Number.MAX_SAFE_INTEGER,
			transactionIndex: leaf?.offset ?? Number.MAX_SAFE_INTEGER,
			outputIndex: output.outputIndex,
			txid,
		}
	} catch {
		return undefined
	}
}

export function fetchAliasResource(
	url: URL,
	doFetch: typeof fetch,
	signal = AbortSignal.timeout(5_000),
): Promise<Response> {
	if (url.protocol !== 'https:' || url.port || url.username || url.password) {
		throw new Error('alias resolution requires a public HTTPS URL')
	}
	publicDomain(url.hostname)
	return doFetch(url.href, {
		credentials: 'omit',
		redirect: 'error',
		signal,
	})
}

async function fetchManifest(
	domain: string,
	doFetch: typeof fetch,
	signal: AbortSignal,
): Promise<HandleManifest | undefined> {
	try {
		const response = await fetchAliasResource(
			new URL(`https://${domain}/manifest.json`),
			doFetch,
			signal,
		)
		if (response.ok) return (await response.json()) as HandleManifest
	} catch {
		return undefined
	}
}

export async function resolveHandleAlias(
	alias: string,
	lookup: Pick<EcosystemAliasClient, 'lookup'>,
	doFetch: typeof fetch,
	pinnedDomain?: string,
	onConflict?: (error: EcosystemAliasConflictError) => void,
): Promise<{ domain: string; manifest: HandleManifest }> {
	const pin =
		pinnedDomain === undefined ? undefined : publicDomain(pinnedDomain)
	const { outputs } = await lookup.lookup({ alias, limit: MAX_CLAIMS })
	if (outputs.length >= MAX_CLAIMS) {
		throw new Error(
			`ecosystem alias ${alias} has too many claims to resolve safely`,
		)
	}

	const claims = outputs
		.map((output) => readClaim(output, alias))
		.filter(
			(claim): claim is Claim =>
				claim !== undefined && (pin === undefined || claim.domain === pin),
		)
		.sort(
			(a, b) =>
				a.height - b.height ||
				a.transactionIndex - b.transactionIndex ||
				a.outputIndex - b.outputIndex ||
				a.txid.localeCompare(b.txid),
		)
	const manifests = new Map<string, HandleManifest | undefined>()
	const candidates = new Map<string, HandleManifest>()
	const signal = AbortSignal.timeout(10_000)
	for (const { domain, certifier } of claims) {
		if (candidates.has(domain)) continue
		if (!manifests.has(domain))
			manifests.set(domain, await fetchManifest(domain, doFetch, signal))
		signal.throwIfAborted()
		const manifest = manifests.get(domain)
		const trustKey = manifest?.metanet?.trust?.publicKey
		const aliases = manifest?.metanet?.handles?.aliases
		if (
			manifest &&
			typeof trustKey === 'string' &&
			trustKey.toLowerCase() === certifier &&
			Array.isArray(aliases) &&
			aliases.includes(alias)
		)
			candidates.set(domain, manifest)
	}

	const domains = [...candidates.keys()]
	if (domains.length > 1) {
		const conflict = new EcosystemAliasConflictError(alias, domains)
		if (!onConflict) throw conflict
		onConflict(conflict)
	}
	const [domain] = domains
	const manifest = domain === undefined ? undefined : candidates.get(domain)
	if (domain === undefined || !manifest) {
		const message = pin
			? `pinned domain ${pin} has no valid claim for`
			: 'no valid claim for'
		throw new Error(`${message} ecosystem alias ${alias}`)
	}
	return { domain, manifest }
}
