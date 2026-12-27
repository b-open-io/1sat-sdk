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
	resolveHandle,
	type ResolveHandleOptions,
} from './handles.js'
export {
	AdminClient,
	ArcadeClient,
	BapClient,
	BaseClient,
	BeefClient,
	Bsv21Client,
	ChaintracksClient,
	EcosystemAliasClient,
	ECOSYSTEM_ALIAS_LOOKUP_SERVICE,
	type EcosystemAliasByAliasQuery,
	type EcosystemAliasByDomainQuery,
	type EcosystemAliasAllQuery,
	type EcosystemAliasLookupOutput,
	type EcosystemAliasLookupResult,
	type EcosystemAliasQuery,
	MarketClient,
	type ListingSearchOptions,
	type NameAt,
	NameOverlayClient,
	type NameMine,
	type NameNow,
	type NameSpender,
	type NameSpenders,
	OneSatServices,
	type OneSatServicesSdk,
	OpnsClient,
	type OpnsOriginResult,
	type OpnsMineResult,
	OrdfsClient,
	OwnerClient,
	OverlayClient,
	TxoClient,
	type OutputQueryOptions,
} from './services/index.js'
