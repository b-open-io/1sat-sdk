/**
 * @1sat/client - API clients for 1Sat services
 */

export { HttpError } from './errors.js'
export { EcosystemAliasConflictError } from './handle-aliases.js'
export {
	DEFAULT_HANDLE_RESOLVE_PATH,
	domainOffersHandles,
	type HandleCertificate,
	type HandleResolution,
	parseHandle,
	type ResolveHandleOptions,
	resolveHandle,
} from './handles.js'
export {
	AdminClient,
	ArcadeClient,
	BapClient,
	BaseClient,
	BeefClient,
	Bsv21Client,
	ChaintracksClient,
	ECOSYSTEM_ALIAS_LOOKUP_SERVICE,
	type EcosystemAliasAllQuery,
	type EcosystemAliasByAliasQuery,
	type EcosystemAliasByDomainQuery,
	EcosystemAliasClient,
	type EcosystemAliasLookupOutput,
	type EcosystemAliasLookupResult,
	type EcosystemAliasQuery,
	type ListingSearchOptions,
	MarketClient,
	OneSatServices,
	type OneSatServicesSdk,
	OpnsClient,
	type OpnsMineResult,
	type OpnsOriginResult,
	OrdfsClient,
	type OutputQueryOptions,
	OverlayClient,
	OwnerClient,
	TxoClient,
} from './services/index.js'
