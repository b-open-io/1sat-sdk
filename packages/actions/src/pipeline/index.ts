export {
	embellishCreateActionArgs,
	finishCreateAction,
	type PipelineOptions,
	runCreateActionPipeline,
} from './runPipeline.js'
export {
	type ArgsWithPendingSpends,
	// deprecated aliases
	type BasketSpendTarget,
	deliveryTargetsFromArgs,
	labelsFromSpends,
	labelsFromSpendTargets,
	mergeResolvedSpends,
	type OutpointSpendTarget,
	PENDING_RESOLVED_SPENDS_KEY,
	type ResolvedSpend,
	type Spend,
	type SpendTarget,
	spendsFromLabels,
	spendTargetsFromLabels,
	spendTargetToLabel,
	spendToLabel,
} from './spendTargets.js'
export {
	buildPurchaseUnlockingScript,
	buildSpendsForResolved,
	buildSpendsForTargets,
	materializeSpends,
	resolveSpendTargets,
	unlockByScript,
} from './unlockInput.js'
