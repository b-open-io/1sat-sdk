# Changelog

## 0.2.4

### Changed
- Picks up `@1sat/actions@0.7.0`, `@1sat/templates@0.1.5`, `@1sat/types@0.4.0`, `@1sat/utils@0.1.5` and `@1sat/wallet@0.1.8`.

## 0.2.3

### Changed
- Picks up `@1sat/actions@0.6.0` and `@1sat/wallet@0.1.7`.

## 0.2.2

### Changed
- Picks up `@1sat/actions@0.5.1`.

## 0.2.1

### Changed
- Picks up `@1sat/actions@0.5.0`.

## 0.2.0

### Changed
- BREAKING: `createAssetPermissionModules` builds modules for `1sat`, `bsv21` and `lock` only. A wallet with these modules refuses the `p opns` label that the name actions of `@1sat/actions` 0.3.0 and earlier write; 0.4.0 writes none.
- Picks up `@1sat/actions@0.4.0` and `@1sat/types@0.3.0`.

### Removed
- BREAKING: the OpNS name prompt: `'opns'` in `EnrichedIntentKind` and `PreviewKind`, `'register'` and `'unregister'` in `OrdinalOperation`, `opnsName`, `opnsAvatarOrigin` and `opnsDomain` on `EnrichedOutput`, `TxLeg` and `OrdinalEdge.create`, `opnsHero` on `PromptPanel`, and `VerificationServices.opns`.

## 0.1.8

### Changed
- Picks up `@1sat/actions@0.3.0`.

## 0.1.7

### Changed
- Picks up `@1sat/actions@0.2.2`.

## 0.0.78

### Changed
- OpNS avatar origin decodes through `@1sat/types` as `txid.vout`.

## 0.0.73

### Changed
- `verifyIntent` checks BSV21 inputs with `getOutputStatus`: spent or unknown inputs are a mismatch, queued inputs are unverified. `VerificationServices.bsv21.validateOutputs` is replaced by `getOutputStatus`.

## 0.0.64

### Changed
- `createAction` finish passes the approved args' basketed 1-sat outputs to the unlock pipeline as OrdLock v2 delivery targets, so a v2 purchase is refused at signing unless the listed satoshi reaches one of them.

## 0.0.60

### Changed
- Picks up `@1sat/actions@0.0.208`.

## 0.0.59

### Changed
- Picks up `@1sat/actions@0.0.207` for counterparty ordinal and OpNS delivery metadata.

## 0.0.58

### Changed
- Picks up `@1sat/actions@0.0.206` and `@1sat/wallet@0.0.106`.
