/**
 * 1Sat Actions
 *
 * This module provides actions (self-describing operations) for interacting with the 1Sat ecosystem.
 * All actions work with any BRC-100 compatible wallet interface via OneSatContext.
 */

export * from './1color/index.js'

// Export action registry
export {
	ActionRegistry,
	actionRegistry,
	type McpTool,
} from './action-registry.js'
// Export module actions and types
export * from './addresses/index.js'

// P1Sat apply (base-wallet seal / validate; module re-exports dispatch)
export {
	type ApplyFn,
	applyInscribeSigma,
	applyOpnsRegister,
	applyP1SatCreateAction,
	applyP1SatIntent,
	applyValidateOnly,
	P1SAT_APPLY_REGISTRY,
	prepareP1SatArgs,
	sigmaAnchorKeyId,
	stampScriptDerivedTags,
} from './apply/index.js'
export type { PrepareP1SatOptions } from './apply/prepare.js'
export * from './collections/index.js'
// Export constants
export * from './constants.js'
// Export cosign module (cosigner-validated BSV21 transfer actions)
export * from './cosign/index.js'
// Export funding provider types
export type {
	FundingProvider,
	FundingResult,
} from './funding/index.js'
export {
	createWalletFundingProvider,
	FUNDING_BASKET,
	type WalletFundingProviderOptions,
} from './funding/index.js'
export * from './identity/index.js'
export * from './inscriptions/index.js'
export * from './locks/index.js'
export * from './metanet/index.js'
export * from './opns/index.js'
// Export ordfs module (ord-fs/json directory writing)
export * from './ordfs/index.js'
export * from './ordinals/index.js'
export * from './payments/index.js'
export {
	type BasketSpendTarget,
	buildPurchaseUnlockingScript,
	buildSpendsForResolved,
	buildSpendsForTargets,
	embellishCreateActionArgs,
	finishCreateAction,
	labelsFromSpends,
	labelsFromSpendTargets,
	materializeSpends,
	type OutpointSpendTarget,
	type PipelineOptions,
	type ResolvedSpend,
	resolveSpendTargets,
	runCreateActionPipeline,
	type Spend,
	type SpendTarget,
	spendsFromLabels,
	spendTargetsFromLabels,
	spendTargetToLabel,
	spendToLabel,
	unlockByScript,
} from './pipeline/index.js'
// Export registry module (on-chain package builder)
export * from './registry/index.js'
export * from './signing/index.js'
export * from './social/index.js'
// Export sweep module (uses external signing, not action-based)
export * from './sweep/index.js'
// Export sync module
export * from './sync/index.js'
export * from './tokens/index.js'
// Export action types and helpers
export {
	type Action,
	type ActionCategory,
	type ActionLogEntry,
	type ActionMetadata,
	type ActionOptions,
	createContext,
	type JsonSchemaProperty,
	type OneSatContext,
} from './types.js'
export {
	type Bsv21RemittanceFields,
	bsv21FieldsFromOutput,
	bsv21FilterTags,
	buildBsv21CustomInstructions,
	overwriteBsv21CiFields,
	parseBsv21CustomInstructions,
} from './utils/bsv21Remittance.js'
export {
	type CompleteSignedActionResult,
	completeSignedAction,
	type SigningCallback,
} from './utils/completeSignedAction.js'
export {
	createTrackedAction,
	ensureActionId,
	ensureP1SatDispatchLabel,
	executeTrackedAction,
	randomActionId,
	stampManagedOutputIds,
	type TrackedActionOptions,
} from './utils/createTrackedAction.js'
export { getDisplayValue } from './utils/displayValue.js'
export { hasOneSatModule } from './utils/hasOneSatModule.js'
export {
	type InternalizeBeefOptions,
	type InternalizeBeefResult,
	internalizeBeef,
	type OutputDerivation,
} from './utils/internalizeBeef.js'
export {
	type InternalizeOutpointBeefResult,
	internalizeOutpointBeef,
	type TipDerivation,
} from './utils/internalizeOutpointBeef.js'
export {
	type LoadBasketOutputResult,
	loadBasketOutput,
	loadBasketOutputBeef,
	toIdTag,
} from './utils/loadBasketOutput.js'
export {
	buildOrdinalCustomInstructions,
	type OrdinalRemittanceFields,
	overwriteOrdinalCiFields,
	remittanceFromOrdinalTags,
} from './utils/ordinalRemittance.js'
export { ordinalSeedTags } from './utils/ordinalSeedTags.js'
export {
	OUTPOINT_BEEF_PREFIX,
	type ParsedOutpointBeef,
	parseOutpointBeef,
} from './utils/outpointBeef.js'
export {
	PUSHDROP_SIG_PLACEHOLDER_LEN,
	type PushDropLockParams,
	pushDropCustomInstructions,
	pushDropDecode,
	pushDropLock,
	pushDropSeal,
} from './utils/pushdrop.js'
// Export shared utilities
export { signP2PKHInput } from './utils/signP2PKH.js'
export { stampBsv21OutputCustomInstructions } from './utils/stampBsv21OutputCi.js'
export { stampOrdinalOutputCustomInstructions } from './utils/stampOrdinalOutputCi.js'
export {
	encryptWalletMetadataCi,
	ensurePlaintextCi,
	looksLikeJson,
	METADATA_ENCRYPTION_PROTOCOL,
} from './utils/walletMetadataCi.js'

import { oneColorActions } from './1color/index.js'
import { actionRegistry } from './action-registry.js'
import { addressesActions } from './addresses/index.js'
import { collectionsActions } from './collections/index.js'
import { identityActions } from './identity/index.js'
import { inscriptionsActions } from './inscriptions/index.js'
import { locksActions } from './locks/index.js'
import { metanetActions } from './metanet/index.js'
import { opnsActions } from './opns/index.js'
import { ordfsActions } from './ordfs/index.js'
import { ordinalsActions } from './ordinals/index.js'
import { paymentsActions } from './payments/index.js'
import { signingActions } from './signing/index.js'
import { socialActions } from './social/index.js'
import { sweepActions } from './sweep/index.js'
import { syncActions } from './sync/index.js'
import { tokensActions } from './tokens/index.js'

actionRegistry.registerAll([
	...addressesActions,
	...collectionsActions,
	...identityActions,
	...paymentsActions,
	...ordinalsActions,
	...tokensActions,
	...oneColorActions,
	...metanetActions,
	...inscriptionsActions,
	...locksActions,
	...signingActions,
	...socialActions,
	...sweepActions,
	...opnsActions,
	...syncActions,
	...ordfsActions,
])

// Re-export SDK types that consumers commonly need
export type {
	CreateActionArgs,
	CreateActionInput,
	CreateActionOutput,
	CreateActionResult,
	ListOutputsArgs,
	ListOutputsResult,
	WalletInterface,
	WalletOutput,
} from '@bsv/sdk'
