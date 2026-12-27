/**
 * Help text and version display for the 1sat CLI.
 *
 * COMMANDS is the single source of truth. Both text help and `--json`
 * agent-discovery output are rendered from it.
 */

import { readFileSync } from 'node:fs'
import chalk from 'chalk'
import { printDocument } from './stdout.js'

const VERSION = (() => {
	try {
		const pkg = JSON.parse(
			readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
		)
		return pkg.version || '0.0.11'
	} catch {
		return '0.0.11'
	}
})()

export function getVersion(): string {
	return VERSION
}

export function printVersion(json = false): void {
	if (json) {
		printDocument(JSON.stringify({ version: getVersion() }))
		return
	}
	console.log(`1sat ${getVersion()}`)
}

export interface ArgSpec {
	flag: string
	values?: string
	description?: string
	required?: boolean
}

export interface SubcommandSpec {
	name: string
	description: string
	positional?: string
	args?: ArgSpec[]
	unavailable?: boolean
	notes?: string
}

export interface CommandSpec {
	group: string
	name: string
	description: string
	positional?: string
	args?: ArgSpec[]
	subcommands?: SubcommandSpec[]
	notes?: string
}

export const GLOBAL_OPTIONS: ArgSpec[] = [
	{ flag: '--json', description: 'Output as JSON' },
	{ flag: '--quiet', description: 'Suppress output (also -q)' },
	{ flag: '--yes', description: 'Skip confirmation prompts (also -y)' },
	{
		flag: '--chain',
		values: '<main|test>',
		description: 'Network (default: main)',
	},
	{
		flag: '--env-file',
		values: '<path>',
		description:
			'Load env vars from a file (repeatable; file values override existing env)',
	},
	{ flag: '--help', description: 'Show help (also -h)' },
	{ flag: '--version', description: 'Show version (also -v)' },
]

export const ENV_VARS: { name: string; description: string }[] = [
	{
		name: 'PRIVATE_KEY_WIF',
		description: 'WIF private key (bypasses encrypted keyfile)',
	},
	{ name: 'ONESAT_PASSWORD', description: 'Password for encrypted keyfile' },
	{
		name: 'ONESAT_PORT',
		description: 'Override server port (used by `1sat serve`)',
	},
	{
		name: 'ONESAT_MCP_URL',
		description:
			'Override wallet-desktop MCP URL (default http://127.0.0.1:3322)',
	},
]

export const COMMANDS: CommandSpec[] = [
	// Setup
	{
		group: 'Setup',
		name: 'init',
		description:
			'Interactive wallet setup wizard (creates encrypted keyfile and config)',
	},
	{
		group: 'Setup',
		name: 'config',
		description: 'Manage CLI configuration in ~/.1sat/cli/config.json',
		subcommands: [
			{ name: 'show', description: 'Display current configuration' },
			{
				name: 'set',
				description: 'Set a config value',
				positional: '<dotted.path> <value>',
			},
			{
				name: 'unset',
				description: 'Remove a configuration key',
				positional: '<dotted.path>',
			},
			{ name: 'path', description: 'Print config directory path' },
		],
	},
	{
		group: 'Setup',
		name: 'remote',
		description: 'Manage remote wallet storage',
		subcommands: [
			{
				name: 'add',
				description: 'Add a remote storage as backup',
				positional: '<url>',
			},
			{
				name: 'list',
				description: 'List configured remotes and active storage',
			},
			{
				name: 'delete',
				description: 'Remove a remote from the backup list',
				positional: '<url>',
			},
			{
				name: 'set-active',
				description: 'Switch active storage to a remote or back to local',
				positional: '<url | local>',
			},
			{
				name: 'status',
				description: 'Fetch GET /account/status from a remote',
				positional: '[url]',
			},
			{
				name: 'topup',
				description: 'Buy capacity on a remote',
				positional: '[url]',
			},
		],
	},

	// Wallet
	{
		group: 'Wallet',
		name: 'wallet',
		description: 'Wallet operations (balance, send, BRC-100 interface)',
		subcommands: [
			{ name: 'balance', description: 'Show wallet balance in satoshis' },
			{
				name: 'address',
				description: 'Show P1SAT deposit address(es)',
				args: [
					{
						flag: '--prefix',
						values: '<p>',
						description: 'Deposit keyID prefix (default: 1sat)',
					},
					{ flag: '--start-index', values: '<n>' },
					{ flag: '--count', values: '<n>' },
				],
			},
			{
				name: 'send',
				description:
					'Send BSV. Specify exactly one of --to (an address or a handle), --script, or --data-asm',
				args: [
					{
						flag: '--to',
						values: '<address|handle>',
						description:
							'An address, or a handle: @handle@domain, handle@domain',
					},
					{
						flag: '--memo',
						values: '<text>',
						description: 'Memo sent with a payment to a handle',
					},
					{ flag: '--script', values: '<hex>' },
					{ flag: '--data-asm', values: '"<asm>"' },
					{
						flag: '--sats',
						values: '<n>',
						description: 'Required with --to or --script',
					},
				],
			},
			{
				name: 'send-all',
				description: 'Send all BSV to an address (empties the wallet)',
				args: [{ flag: '--to', values: '<address>', required: true }],
			},
			{
				name: 'sync',
				description: 'Sync inbound payments at P1SAT deposit addresses',
				args: [
					{ flag: '--prefix', values: '<p>' },
					{ flag: '--start-index', values: '<n>' },
					{ flag: '--count', values: '<n>' },
				],
			},
			{
				name: 'info',
				description: 'Show address, identity key, balance, and network',
			},
			{
				name: 'list-outputs',
				description: 'List wallet outputs in a basket (BRC-100)',
				args: [
					{ flag: '--basket', values: '<name>', required: true },
					{ flag: '--tags', values: '<t1,t2>' },
					{ flag: '--limit', values: '<n>' },
					{ flag: '--include-tags' },
					{ flag: '--include', values: '<val>' },
				],
			},
			{
				name: 'relinquish-output',
				description: 'Remove output from basket (BRC-100)',
				args: [
					{ flag: '--basket', values: '<name>', required: true },
					{ flag: '--output', values: '<txid.vout>', required: true },
				],
			},
			{
				name: 'list-actions',
				description: 'List wallet actions (BRC-100)',
				args: [
					{ flag: '--labels', values: '<l1,l2>' },
					{ flag: '--limit', values: '<n>' },
				],
			},
			{
				name: 'create-action',
				description: 'Create a raw action (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'sign-action',
				description: 'Sign a raw action (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'abort-action',
				description: 'Abort a pending action (BRC-100)',
				args: [{ flag: '--reference', values: '<ref>', required: true }],
			},
			{
				name: 'list-certificates',
				description: 'List certificates (BRC-100)',
				args: [
					{ flag: '--certifiers', values: '<c1,c2>' },
					{ flag: '--types', values: '<t1,t2>' },
					{ flag: '--limit', values: '<n>' },
				],
			},
			{
				name: 'relinquish-certificate',
				description: 'Relinquish a certificate (BRC-100)',
				args: [
					{ flag: '--type', values: '<t>', required: true },
					{ flag: '--serialNumber', values: '<s>', required: true },
					{ flag: '--certifier', values: '<c>', required: true },
				],
			},
			{
				name: 'get-public-key',
				description: 'Derive a public key (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'encrypt',
				description: 'Encrypt to a counterparty (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'decrypt',
				description: 'Decrypt from a counterparty (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'create-hmac',
				description: 'Create an HMAC (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'verify-hmac',
				description: 'Verify an HMAC (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'create-signature',
				description: 'Create a signature (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'verify-signature',
				description: 'Verify a signature (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'internalize-action',
				description:
					'Take ownership of an output — wallet payment or basket insertion (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'acquire-certificate',
				description: 'Acquire a certificate (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'prove-certificate',
				description: 'Prove fields of a certificate (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'discover-by-identity-key',
				description: 'Discover certificates by identity key (BRC-100)',
				positional: "'<json>'",
			},
			{
				name: 'discover-by-attributes',
				description: 'Discover certificates by attributes (BRC-100)',
				positional: "'<json>'",
			},
			{ name: 'get-height', description: 'Current block height (BRC-100)' },
			{
				name: 'get-header-for-height',
				description: 'Block header at a height (BRC-100)',
				positional: "'<json>'",
			},
			{ name: 'get-network', description: 'Wallet network (BRC-100)' },
			{ name: 'get-version', description: 'Wallet version (BRC-100)' },
		],
	},

	// Ordinals
	{
		group: 'Ordinals',
		name: 'ordinals',
		description: '1Sat Ordinal inscriptions',
		subcommands: [
			{
				name: 'list',
				description: 'List owned ordinals (prints id)',
				args: [
					{ flag: '--limit', values: '<n>' },
					{ flag: '--offset', values: '<n>' },
					{ flag: '--ids', values: '<id1,id2>' },
					{ flag: '--tags', values: '<t1,t2>' },
					{
						flag: '--include',
						values: '<locking scripts|entire transactions>',
					},
				],
			},
			{
				name: 'inscribe',
				description: 'Inscribe a file on-chain',
				args: [
					{ flag: '--file', values: '<path>', required: true },
					{
						flag: '--type',
						values: '<mime>',
						description: 'Override auto-detected MIME type',
					},
					{
						flag: '--map',
						values: '<json>',
						description: 'MAP metadata as JSON object',
					},
					{
						flag: '--sign-with-bap',
						description: 'Sign inscription with BAP identity',
					},
					{ flag: '--stream', description: 'Multi-tx stream inscription' },
					{ flag: '--stream-chunk-size', values: '<bytes>' },
				],
			},
			{
				name: 'send',
				description: 'Send an ordinal by id',
				args: [
					{ flag: '--id', values: '<tracking-id>', required: true },
					{ flag: '--to', values: '<address|identityKey>', required: true },
				],
			},
			{
				name: 'sell',
				description: 'List an ordinal for sale (OrdLock)',
				args: [
					{ flag: '--id', values: '<tracking-id>', required: true },
					{ flag: '--price', values: '<sats>', required: true },
					{ flag: '--pay-address', values: '<address>' },
				],
			},
			{
				name: 'cancel',
				description: 'Cancel an ordinal listing',
				args: [{ flag: '--id', values: '<tracking-id>', required: true }],
			},
			{
				name: 'buy',
				description: 'Purchase a listed ordinal',
				args: [
					{ flag: '--outpoint', values: '<txid.vout>', required: true },
					{ flag: '--beef', values: '<file|hex|base64>' },
				],
			},
			{
				name: 'burn',
				description: 'Burn ordinals permanently',
				args: [{ flag: '--ids', values: '<id1,id2,...>', required: true }],
			},
		],
	},

	// BSV21
	{
		group: 'BSV21',
		name: 'bsv21',
		description: 'BSV21 fungible tokens (alias: tokens)',
		subcommands: [
			{ name: 'balances', description: 'Show token balances by token ID' },
			{
				name: 'list',
				description: 'List owned token UTXOs',
				args: [{ flag: '--token-id', values: '<id>' }],
			},
			{
				name: 'send',
				description: 'Transfer tokens',
				args: [
					{ flag: '--token-id', values: '<id>', required: true },
					{ flag: '--amount', values: '<n>', required: true },
					{ flag: '--to', values: '<address>' },
					{ flag: '--counterparty', values: '<pubkey-hex>' },
					{ flag: '--locking-script', values: '<hex>' },
				],
			},
			{
				name: 'deploy-mint',
				description: 'Deploy a new BSV21 token with fixed supply (deploy+mint)',
				args: [
					{ flag: '--symbol', values: '<ticker>', required: true },
					{ flag: '--amount', values: '<total-supply>', required: true },
					{ flag: '--decimals', values: '<0-18>' },
					{ flag: '--icon', values: '<url-or-data-uri>' },
					{ flag: '--to', values: '<address>' },
					{ flag: '--counterparty', values: '<pubkey-hex>' },
					{ flag: '--locking-script', values: '<hex>' },
				],
			},
			{
				name: 'deploy-auth',
				description:
					'Deploy a new BSV21 token with mintable supply via auth UTXOs (deploy+auth)',
				args: [
					{ flag: '--symbol', values: '<ticker>', required: true },
					{ flag: '--decimals', values: '<0-18>' },
					{ flag: '--icon', values: '<url-or-data-uri>' },
					{ flag: '--to', values: '<address>' },
					{ flag: '--counterparty', values: '<pubkey-hex>' },
					{ flag: '--locking-script', values: '<hex>' },
				],
			},
			{
				name: 'mint',
				description:
					'Spend an auth UTXO to mint new supply, re-issue authority, or burn it',
				args: [
					{ flag: '--token-id', values: '<id>', required: true },
					{ flag: '--amount', values: '<n>' },
					{ flag: '--to', values: '<address>' },
					{ flag: '--counterparty', values: '<pubkey-hex>' },
					{ flag: '--locking-script', values: '<hex>' },
					{ flag: '--auth-to', values: '<address>' },
					{ flag: '--auth-counterparty', values: '<pubkey-hex>' },
					{ flag: '--auth-locking-script', values: '<hex>' },
					{ flag: '--end-minting' },
				],
			},
			{
				name: 'buy',
				description: 'Purchase listed tokens',
				args: [
					{ flag: '--outpoint', values: '<txid.vout>', required: true },
					{ flag: '--token-id', values: '<id>', required: true },
					{ flag: '--amount', values: '<n>', required: true },
					{ flag: '--beef', values: '<file|hex|base64>' },
				],
			},
		],
	},

	// Locks
	{
		group: 'Locks',
		name: 'locks',
		description: 'Time-locked BSV',
		subcommands: [
			{ name: 'list', description: 'List lock UTXOs (prints id)' },
			{
				name: 'bsv',
				description: 'Time-lock BSV until a block height',
				args: [
					{ flag: '--sats', values: '<amount>', required: true },
					{
						flag: '--until',
						values: '<height>',
						required: true,
						description: 'Target unlock block height',
					},
				],
			},
			{
				name: 'unlock',
				description: 'Unlock matured locks (all or --ids)',
				args: [{ flag: '--ids', values: '<id1,id2>' }],
			},
		],
	},

	// Identity
	{
		group: 'Identity (BAP)',
		name: 'identity',
		description: 'BAP (Bitcoin Attestation Protocol) identity management',
		subcommands: [
			{ name: 'create', description: 'Create/publish a BAP identity on-chain' },
			{
				name: 'update-profile',
				description: 'Update BAP identity profile',
				args: [{ flag: '--profile', values: '<json>', required: true }],
			},
			{ name: 'info', description: 'Show identity public key' },
			{
				name: 'sign',
				description: 'Sign a message with identity key (BSM)',
				args: [
					{ flag: '--message', values: '<text>', required: true },
					{ flag: '--encoding', values: '<utf8|hex|base64>' },
				],
			},
			{
				name: 'verify',
				description: 'Verify a signed message',
				unavailable: true,
				notes: 'Not yet implemented.',
				args: [
					{ flag: '--message', values: '<text>', required: true },
					{ flag: '--sig', values: '<sig>', required: true },
					{ flag: '--address', values: '<addr>', required: true },
				],
			},
		],
	},

	// Social
	{
		group: 'Social',
		name: 'social',
		description: 'On-chain social posts (BSocial)',
		subcommands: [
			{
				name: 'post',
				description: 'Create an on-chain social post',
				args: [
					{ flag: '--content', values: '<text>', required: true },
					{ flag: '--app', values: '<name>' },
					{
						flag: '--content-type',
						values: '<text/plain|text/markdown>',
					},
					{ flag: '--tags', values: '<t1,t2>' },
				],
			},
		],
	},

	// OpNS
	{
		group: 'OpNS',
		name: 'opns',
		description: 'Ordinals Name System — on-chain names',
		subcommands: [
			{
				name: 'lookup',
				description: 'List OpNS names (prints id, name, outpoint)',
				args: [
					{ flag: '--limit', values: '<n>' },
					{ flag: '--offset', values: '<n>' },
					{ flag: '--ids', values: '<id1,id2>' },
					{ flag: '--names', values: '<n1,n2>' },
					{ flag: '--tags', values: '<t1,t2>' },
					{
						flag: '--include',
						values: '<locking scripts|entire transactions>',
					},
				],
			},
			{
				name: 'register',
				description: 'Register identity on an owned OpNS name',
				args: [
					{ flag: '--id', values: '<tracking-id>', required: true },
					{ flag: '--domain', values: '<hostname>', required: true },
					{ flag: '--name', values: '<display name>' },
					{ flag: '--avatar', values: '<txid_vout>' },
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						required: true,
						description:
							'Name instance the broadcast transaction is submitted to (tm_opns)',
					},
				],
			},
			{
				name: 'deregister',
				description: 'Deregister identity from an OpNS name',
				args: [
					{ flag: '--id', values: '<tracking-id>', required: true },
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						required: true,
						description:
							'Name instance the broadcast transaction is submitted to (tm_opns)',
					},
				],
			},
			{
				name: 'sell',
				description: 'List an OpNS name for sale',
				args: [
					{ flag: '--id', values: '<tracking-id>', required: true },
					{ flag: '--price', values: '<satoshis>', required: true },
					{
						flag: '--pay-address',
						values: '<address>',
						description:
							'Pay the sale here instead of the default BRC-29 payout (a sale paid here is not collected by opns collect)',
					},
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						required: true,
						description:
							'Name instance the broadcast transaction is submitted to (tm_opns)',
					},
				],
			},
			{
				name: 'send',
				description:
					"Send an OpNS name to a handle: broadcast, submitted to the name instance, then the handle's transaction-delivery box is told. A failed notice prints the txid and the opns deliver command (the name is sent)",
				args: [
					{ flag: '--id', values: '<tracking-id>', required: true },
					{
						flag: '--to',
						values: '<@handle@domain>',
						required: true,
					},
					{
						flag: '--memo',
						values: '<text>',
						description: 'Memo of the notice',
					},
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						required: true,
						description:
							'Name instance the broadcast transaction is submitted to (tm_opns)',
					},
				],
			},
			{
				name: 'buy',
				description: 'Purchase an OpNS name listing',
				args: [
					{ flag: '--outpoint', values: '<txid.vout>', required: true },
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						required: true,
						description:
							'Name instance the listing is read from and the purchase is submitted to (tm_opns)',
					},
				],
			},
			{
				name: 'mine',
				description:
					'Mine an unclaimed name with this wallet: one transaction per missing character, and the names on the way are minted too. Ending early, it prints every mint made',
				args: [
					{
						flag: '--name',
						values: '<name>',
						required: true,
						description: 'a-z, 0-9 and -',
					},
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						required: true,
						description:
							'Name instance the mine is asked at and each mint is submitted to (tm_opns)',
					},
				],
			},
			{
				name: 'cancel-listing',
				description: 'Cancel a market listing on an OpNS name',
				args: [
					{ flag: '--id', values: '<tracking-id>', required: true },
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						required: true,
						description:
							'Name instance the broadcast transaction is submitted to (tm_opns)',
					},
				],
			},
			{
				name: 'internalize',
				description: 'Internalize a foreign OpNS mint AtomicBEEF',
				args: [
					{ flag: '--beef', values: '<file|hex|base64>', required: true },
					{
						flag: '--key-id',
						values: '<keyID>',
						description:
							"default: [1,'opns name'] with key ID = the name; given: the old 1sat tuple with this key ID, for mints paid to an old address",
					},
				],
			},
			{
				name: 'deliver',
				description:
					'Send the notice of a handle send again: the same transaction to the same recipient (a send whose notice failed prints this command)',
				args: [
					{
						flag: '--txid',
						values: '<txid>',
						description:
							'The transaction of a handle send (read from the network services)',
					},
					{
						flag: '--beef',
						values: '<file|hex|base64>',
						description: 'The Atomic BEEF the send printed',
					},
					{
						flag: '--to',
						values: '<handle>',
						required: true,
						description: 'The handle the name was sent to',
					},
					{
						flag: '--memo',
						values: '<text>',
						description: 'Memo of the notice',
					},
					{
						flag: '--tags',
						values: '<a,b,c>',
						description: 'Annotation tags to send (none when not given)',
					},
				],
			},
			{
				name: 'collect',
				description:
					"Collect sold listings: one spender query to the name instance, then each sale's BRC-29 payout is taken into the wallet",
				args: [
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						required: true,
					},
				],
			},
		],
	},

	// MessageBox
	{
		group: 'Wallet',
		name: 'messagebox',
		description:
			'MessageBox inboxes (paymail remittances; BRC-232 deliveries: 1Color tokens; BRC-169 handle payments; notices of OpNS names sent to you). Not the same as `wallet sync` (address/owner scan).',
		subcommands: [
			{
				name: 'sync',
				description:
					'Pull payment_inbox (default) and internalize paymail payments, then the transaction-delivery box (BRC-169 handle payments; 1Color tokens, submitted to --overlay first; OpNS names sent to you, checked with and submitted to --opns-overlay first)',
				args: [
					{
						flag: '--url',
						values: '<host>',
						description:
							'MessageBox host (default https://messagebox.1sat.app)',
					},
					{
						flag: '--box',
						values: '<name>',
						description: 'Paymail inbox name (default payment_inbox)',
					},
					{
						flag: '--overlay',
						values: '<url>',
						description:
							'BRC-22 overlay that received 1Color tokens are submitted to before internalizing (no default; without it, 1Color deliveries stay in the box)',
					},
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						description:
							'OpNS name instance that received names are checked with and submitted to (tm_opns) before internalizing (no default; without it, name deliveries stay in the box)',
					},
				],
			},
		],
	},

	// Sweep
	{
		group: 'Sweep',
		name: 'sweep',
		description: 'Import assets from external private keys',
		subcommands: [
			{
				name: 'scan',
				description:
					'Show every UTXO class at an address (BSV, ordinals, OpNS, BSV-20, BSV-21, leftover locks/RUN)',
				args: [
					{ flag: '--wif', values: '<key>', required: true },
					{
						flag: '--only',
						values: '<bsv,ordinals,opns,bsv20,bsv21>',
						description: 'Limit the report to these classes',
					},
					{
						flag: '--skip',
						values: '<class,...>',
						description: 'Omit classes from the report',
					},
				],
			},
			{
				name: 'import',
				description:
					'Sweep transferable UTXOs from a WIF into the wallet. Default is all classes we can move to BRC-100 (including listed OrdLocks). Locks and RUN stay.',
				args: [
					{ flag: '--wif', values: '<key>', required: true },
					{
						flag: '--only',
						values: '<bsv,ordinals,opns,bsv20,bsv21>',
						description: 'Sweep only these classes',
					},
					{
						flag: '--skip',
						values: '<class,...>',
						description: 'Skip these classes',
					},
					{
						flag: '--dry-run',
						description: 'Print the plan and do not broadcast',
					},
					{
						flag: '--opns-overlay',
						values: '<instance root url>',
						description:
							'Name instance that OpNS names are checked with before they are swept, and the sweep is submitted to (tm_opns). Names it does not hold are left and printed; without it, every name is left',
					},
				],
			},
		],
	},

	// Server
	{
		group: 'Server',
		name: 'serve',
		description:
			'Run unified host server (accounts + paymail + messagebox), wallet storage server and/or monitor (config under server.* in config.json)',
		subcommands: [
			{
				name: '(no subcommand)',
				description: 'Host server + monitor daemon',
			},
			{
				name: 'storage',
				description:
					'Wallet storage server only (wallet-toolbox StorageServer, BRC-100 HTTP)',
			},
			{ name: 'monitor', description: 'Monitor daemon only' },
			{
				name: 'wallet-api',
				description:
					'App-facing BRC-100 wallet endpoint only (headless, default port 3321). Ungranted requests are denied with the `1sat permissions grant` command that would allow them',
			},
		],
	},
	{
		group: 'Server',
		name: 'permissions',
		description:
			"What apps on `1sat serve wallet-api` may do. Grants live in <dataDir>/permissions-<chain>.json; the endpoint reads the file on every check, so a grant applies to the app's next call without a restart. Works with the server stopped or running and needs no wallet key.",
		subcommands: [
			{
				name: 'list',
				description: 'Show grants, grouped by app origin',
				positional: '[<origin>]',
			},
			{
				name: 'grant',
				description:
					'Allow an app one or more permissions. Selectors may be combined in one call.',
				positional: '<origin>',
				args: [
					{
						flag: '--protocol',
						values: '<name>',
						description: 'Protocol name; requires --level',
					},
					{
						flag: '--level',
						values: '<0|1|2>',
						description: 'Protocol security level',
					},
					{
						flag: '--counterparty',
						values: '<hex|self|anyone>',
						description:
							"Counterparty for a level 0/2 protocol (default self; ignored at level 1), or a certificate's verifier (also --verifier)",
					},
					{
						flag: '--privileged',
						description:
							'Grant the privileged variant of a protocol/certificate',
					},
					{ flag: '--basket', values: '<name>', description: 'Basket access' },
					{
						flag: '--label',
						values: '<name>',
						description:
							'Action label (a level-1 `action label <name>` protocol)',
					},
					{
						flag: '--certificate',
						values: '<type>',
						description: 'Certificate type; requires --fields',
					},
					{
						flag: '--fields',
						values: '<a,b>',
						description: 'Certificate fields that may be disclosed',
					},
					{
						flag: '--spending',
						values: '<satoshis>',
						description:
							'Monthly spending cap; month-to-date spend is read from action history on every check',
					},
				],
			},
			{
				name: 'revoke',
				description: 'Remove matching grants, or every grant for an origin',
				positional: '<origin>',
				args: [
					{
						flag: '--all',
						description: 'Remove every grant for the origin',
					},
					{
						flag: '--protocol',
						values: '<name>',
						description: 'Same selectors as `grant`',
					},
				],
			},
		],
	},
	{
		group: 'Server',
		name: 'storage',
		description:
			'Serve-wallet storage maintenance (config under server.storage in config.json)',
		subcommands: [
			{
				name: 'unfail',
				description:
					'Nominate invalid proven_tx_reqs for chain re-check; the running monitor restores any that actually mined',
				args: [
					{
						flag: '--window',
						values: '<all|30d|12h|90m>',
						required: true,
						description:
							"Only reqs created within the window; 'all' for every invalid record",
					},
				],
			},
		],
	},

	// MCP
	{
		group: 'MCP',
		name: 'mcp-proxy',
		description:
			'stdio JSON-RPC bridge to a running wallet-desktop MCP server (default http://127.0.0.1:3322). Performs BRC-31 handshake using ~/.1sat-wallet/mcp-agent.key.',
	},

	// Advanced
	{
		group: 'Advanced',
		name: 'authfetch',
		description:
			'HTTP request with BRC-104 AuthFetch using CLI wallet keys. Only GET/HEAD retry public routes without auth. On 402, requires --yes or interactive confirmation; noninteractive calls return approval_required and exit nonzero.',
		positional: '<method> <url>',
		args: [
			{
				flag: '--body',
				values: '<json|@file>',
				description:
					'Request body as text (JSON string or @path); Content-Type defaults to application/json',
			},
			{
				flag: '--body-hex',
				values: '<hex>',
				description:
					'Request body as raw bytes given in hex; Content-Type defaults to application/octet-stream',
			},
			{
				flag: '--body-file',
				values: '<path>',
				description:
					"Request body as the file's raw bytes; Content-Type defaults to application/octet-stream",
			},
			{
				flag: '--header',
				values: "'Name: value'",
				description:
					'Extra header (repeatable); overrides the default Content-Type',
			},
		],
		notes:
			'Only one of --body, --body-hex and --body-file may be given. A response whose Content-Type is not text/* or JSON prints as hex (with --json: a bodyHex field instead of body).\n\nExamples:\n  1sat authfetch GET https://wallet.1sat.app/account/status\n  1sat authfetch POST https://wallet.1sat.app/account/register --body \'{"username":"alice"}\' --yes\n  1sat authfetch PUT https://wallet.1sat.app/account/profile --body \'{"displayName":"Alice"}\' --yes\n  1sat authfetch POST https://example.com/kernel/claim --body-hex a0',
	},
	{
		group: 'Advanced',
		name: 'action',
		description:
			'Execute any registered @1sat/actions action by name. Run with no args to list all actions.',
		positional: "[<name> ['<json>']]",
	},
	{
		group: 'Advanced',
		name: 'tx',
		description: 'Transaction utilities',
		subcommands: [
			{
				name: 'decode',
				description: 'Decode a raw transaction hex',
				positional: '<hex>',
			},
		],
	},

	// Help
	{
		group: 'Help',
		name: 'help',
		description:
			'Show this help. Use --json for machine-readable output. Use `1sat <command> help` for per-command help.',
	},
]

export function getCommand(name: string): CommandSpec | undefined {
	return COMMANDS.find((c) => c.name === name)
}

function formatArgUsage(arg: ArgSpec): string {
	const core = arg.values ? `${arg.flag} ${arg.values}` : arg.flag
	return arg.required ? core : `[${core}]`
}

function formatSubcommandLine(sub: SubcommandSpec): string {
	const parts: string[] = []
	if (sub.positional) parts.push(sub.positional)
	if (sub.args) parts.push(...sub.args.map(formatArgUsage))
	return parts.join(' ')
}

export function printHelp(json = false): void {
	if (json) {
		printHelpJson()
		return
	}
	printHelpText()
}

function printHelpJson(): void {
	const tree = COMMANDS.map((cmd) => ({
		group: cmd.group,
		name: cmd.name,
		description: cmd.description,
		...(cmd.positional ? { positional: cmd.positional } : {}),
		...(cmd.args ? { args: cmd.args } : {}),
		...(cmd.notes ? { notes: cmd.notes } : {}),
		...(cmd.subcommands
			? {
					subcommands: cmd.subcommands.map((s) => ({
						name: s.name,
						description: s.description,
						...(s.positional ? { positional: s.positional } : {}),
						...(s.args ? { args: s.args } : {}),
						...(s.unavailable ? { unavailable: true } : {}),
						...(s.notes ? { notes: s.notes } : {}),
					})),
				}
			: {}),
	}))

	printDocument(
		JSON.stringify(
			{
				name: '1sat',
				version: getVersion(),
				description: 'CLI for 1Sat Ordinals SDK',
				usage: '1sat <command> [subcommand] [options]',
				configDir: '~/.1sat/cli/',
				globalOptions: GLOBAL_OPTIONS,
				envVars: ENV_VARS,
				commands: tree,
			},
			null,
			2,
		),
	)
}

function printHelpText(): void {
	const dim = chalk.dim
	const cyan = chalk.cyan
	const bold = chalk.bold

	const lines: string[] = []
	lines.push('')
	lines.push(`${bold('1sat')} - CLI for 1Sat Ordinals SDK`)
	lines.push('')
	lines.push(bold('Usage:'))
	lines.push('  1sat <command> [subcommand] [options]')
	lines.push('  1sat <command> help            Per-command help')
	lines.push('  1sat help --json              Machine-readable command tree')
	lines.push('')

	let currentGroup = ''
	for (const cmd of COMMANDS) {
		if (cmd.group !== currentGroup) {
			lines.push(bold(`${cmd.group}:`))
			currentGroup = cmd.group
		}
		const head = cmd.subcommands
			? `${cmd.name} <subcommand>`
			: cmd.positional
				? `${cmd.name} ${cmd.positional}`
				: cmd.name
		lines.push(`  ${cyan(head.padEnd(28))} ${dim(cmd.description)}`)

		if (cmd.subcommands) {
			for (const sub of cmd.subcommands) {
				const usage = formatSubcommandLine(sub)
				const label = `${cmd.name} ${sub.name}${usage ? ` ${usage}` : ''}`
				const tag = sub.unavailable ? ' (unavailable)' : ''
				lines.push(
					`    ${cyan(label.padEnd(58))} ${dim(sub.description + tag)}`,
				)
			}
		}
		lines.push('')
	}

	lines.push(bold('Global Options:'))
	for (const opt of GLOBAL_OPTIONS) {
		const usage = opt.values ? `${opt.flag} ${opt.values}` : opt.flag
		lines.push(`  ${dim(usage.padEnd(26))} ${dim(opt.description ?? '')}`)
	}
	lines.push('')

	lines.push(bold('Environment Variables:'))
	for (const env of ENV_VARS) {
		lines.push(`  ${dim(env.name.padEnd(26))} ${dim(env.description)}`)
	}
	lines.push('')

	lines.push(`${bold('Config:')} ~/.1sat/cli/`)
	lines.push('')

	console.log(lines.join('\n'))
}

export function printCommandHelp(commandName: string, json = false): void {
	const spec = getCommand(commandName)
	if (!spec) {
		if (json) {
			printDocument(
				JSON.stringify({ error: `Unknown command: ${commandName}` }),
			)
		} else {
			console.error(`Unknown command: ${commandName}`)
		}
		return
	}

	if (json) {
		printDocument(JSON.stringify(spec, null, 2))
		return
	}

	const bold = chalk.bold
	const cyan = chalk.cyan
	const dim = chalk.dim

	console.log()
	console.log(`${bold(`1sat ${spec.name}`)} - ${spec.description}`)
	if (spec.notes) console.log(dim(`  ${spec.notes}`))
	console.log()

	if (spec.subcommands) {
		console.log(bold('Subcommands:'))
		for (const sub of spec.subcommands) {
			const usage = formatSubcommandLine(sub)
			const label = `${sub.name}${usage ? ` ${usage}` : ''}`
			const tag = sub.unavailable ? ' (unavailable)' : ''
			console.log(`  ${cyan(label.padEnd(56))} ${dim(sub.description + tag)}`)
			if (sub.notes) console.log(dim(`    ${sub.notes}`))
		}
		console.log()
	}

	if (spec.args && spec.args.length > 0) {
		console.log(bold('Options:'))
		for (const arg of spec.args) {
			const usage = formatArgUsage(arg)
			console.log(`  ${cyan(usage.padEnd(36))} ${dim(arg.description ?? '')}`)
		}
		console.log()
	}
}
