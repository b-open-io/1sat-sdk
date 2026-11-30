import { expect, test } from 'bun:test'
import {
	MerklePath,
	PrivateKey,
	ProtoWallet,
	PushDrop,
	Transaction,
	Utils,
} from '@bsv/sdk'
import {
	EcosystemAliasClient,
	EcosystemAliasConflictError,
	resolveHandle,
} from '../src/index.js'

const stack = 'https://stack.example'
const lookupPath = `${stack}/1sat/ecosystemalias/overlay/lookup`
const signer = PrivateKey.fromHex('01'.repeat(32))
const wrongSigner = PrivateKey.fromHex('02'.repeat(32))
const certifier = signer.toPublicKey().toString()
const identityKey = wrongSigner.toPublicKey().toString()

async function claim(
	domain: string,
	height: number,
	signedBy = signer,
	satoshis = 1,
) {
	const fields = ['ecosystem-alias', '1', 'sigma', domain].map((field) =>
		Utils.toArray(field, 'utf8'),
	)
	fields.push(Utils.toArray(certifier, 'hex'))
	fields.push(signedBy.sign(fields.flat()).toDER() as number[])
	const script = await new PushDrop(new ProtoWallet(signer)).lock(
		fields,
		[2, 'ecosystem alias'],
		'1',
		'self',
		true,
		false,
		'after',
	)
	const tx = new Transaction()
	tx.addOutput({ satoshis, lockingScript: script })
	tx.merklePath = MerklePath.fromCoinbaseTxidAndHeight(tx.id('hex'), height)
	return { beef: Utils.toBase64(tx.toAtomicBEEF(true)), outputIndex: 0 }
}

function manifest(
	publicKey = certifier,
	aliases = ['sigma'],
	resolve?: string,
) {
	return {
		metanet: {
			trust: { publicKey },
			handles: { version: '1.0', aliases, resolve },
		},
	}
}

function resolverUrl(domain: string) {
	return `https://${domain}/.well-known/metanet-handles/resolve?handle=alice`
}

function resolved(domain: string) {
	return {
		domain,
		handle: 'alice',
		metanetHandles: '1.0',
		identityKey,
		certificate: { subject: identityKey },
		messagebox: `https://${domain}/messagebox`,
		revoked: false,
		ttl: 60,
	}
}

function fixture(
	outputs: Awaited<ReturnType<typeof claim>>[],
	routes: Record<string, unknown>,
) {
	const calls: string[] = []
	const routedFetch = (async (input, init) => {
		const url = String(input)
		calls.push(url)
		if (url === lookupPath) {
			expect(JSON.parse(String(init?.body))).toEqual({
				service: 'ls_ecosystemalias',
				query: { alias: 'sigma', limit: 500 },
			})
			return Response.json({ type: 'output-list', outputs })
		}
		expect(init?.redirect).toBe('error')
		expect(init?.credentials).toBe('omit')
		expect(Object.hasOwn(routes, url)).toBe(true)
		return Response.json(routes[url])
	}) as typeof fetch
	return {
		calls,
		options: {
			fetch: routedFetch,
			aliasLookup: new EcosystemAliasClient(stack, { fetch: routedFetch }),
		},
	}
}

test('resolves an alias only after the signed claim and domain manifest agree', async () => {
	const domain = 'sigmaidentity.com'
	const { options, calls } = fixture(
		[
			await claim('bad-signature.com', 100, wrongSigner),
			await claim('bad-certifier.com', 200),
			await claim('missing-alias.com', 300),
			await claim(domain, 400),
		],
		{
			'https://bad-certifier.com/manifest.json': manifest(identityKey),
			'https://missing-alias.com/manifest.json': manifest(certifier, []),
			[`https://${domain}/manifest.json`]: manifest(),
			[resolverUrl(domain)]: resolved(domain),
		},
	)

	expect(await resolveHandle('@Alice+tag@Sigma', options)).toEqual({
		...resolved(domain),
		tag: 'tag',
	})
	expect(calls).toEqual([
		lookupPath,
		'https://bad-certifier.com/manifest.json',
		'https://missing-alias.com/manifest.json',
		`https://${domain}/manifest.json`,
		resolverUrl(domain),
	])
})

test('surfaces competing domains oldest first, and verifies a user-selected pin', async () => {
	const { options, calls } = fixture(
		[await claim('newer.org', 200), await claim('older.org', 100)],
		{
			'https://older.org/manifest.json': manifest(),
			'https://newer.org/manifest.json': manifest(),
			[resolverUrl('older.org')]: resolved('older.org'),
			[resolverUrl('newer.org')]: resolved('newer.org'),
		},
	)

	const failure = await resolveHandle('@alice@sigma', options).catch(
		(error: unknown) => error,
	)
	expect(failure).toBeInstanceOf(EcosystemAliasConflictError)
	expect(failure).toMatchObject({
		alias: 'sigma',
		domains: ['older.org', 'newer.org'],
	})
	expect(calls).toEqual([
		lookupPath,
		'https://older.org/manifest.json',
		'https://newer.org/manifest.json',
	])

	const surfaced: (readonly string[])[] = []
	expect(
		await resolveHandle('@alice@sigma', {
			...options,
			onAliasConflict: (error) => surfaced.push(error.domains),
		}),
	).toEqual(resolved('older.org'))
	expect(surfaced).toEqual([['older.org', 'newer.org']])

	calls.length = 0
	expect(
		await resolveHandle('@alice@sigma', {
			...options,
			pinnedAliasDomain: 'Newer.org',
		}),
	).toEqual(resolved('newer.org'))
	expect(calls).toEqual([
		lookupPath,
		'https://newer.org/manifest.json',
		resolverUrl('newer.org'),
	])
})

test('rejects unsafe alias endpoints and claims for local addresses', async () => {
	const { options, calls } = fixture(
		[await claim('127.0.0.1', 100), await claim('sigmaidentity.com', 200)],
		{
			'https://sigmaidentity.com/manifest.json': manifest(
				certifier,
				['sigma'],
				'https://127.0.0.1/resolve',
			),
		},
	)
	await expect(resolveHandle('@alice@sigma', options)).rejects.toThrow(
		'public DNS name',
	)
	expect(calls).toEqual([lookupPath, 'https://sigmaidentity.com/manifest.json'])
})

test('an alias without any valid claim never produces a handle destination', async () => {
	const { options } = fixture([], {})
	await expect(resolveHandle('@alice@sigma', options)).rejects.toThrow(
		'no valid claim',
	)
})

test('a claim on more than 1 satoshi is still a claim (BRC-169 sets no amount)', async () => {
	const domain = 'sigmaidentity.com'
	const { options } = fixture([await claim(domain, 100, signer, 1000)], {
		[`https://${domain}/manifest.json`]: manifest(),
		[resolverUrl(domain)]: resolved(domain),
	})
	const result = await resolveHandle('alice@sigma', options)
	expect(result.identityKey).toBe(identityKey)
})
