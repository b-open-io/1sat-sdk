# Changelog

## 0.2.5

### Changed
- Picks up `@1sat/actions@0.7.0`, `@1sat/client@0.2.4`, `@1sat/connect@0.1.7`, `@1sat/types@0.4.0` and `@1sat/utils@0.1.5`.

## 0.2.4

### Changed
- Picks up `@1sat/actions@0.6.0`, `@1sat/client@0.2.3` and `@1sat/connect@0.1.6`.

## 0.2.3

### Changed
- Picks up `@1sat/actions@0.5.1`.

## 0.2.2

### Changed
- Picks up `@1sat/actions@0.5.0`.

## 0.2.1

### Changed
- Picks up `@1sat/actions@0.4.0`.

## 0.2.0

### Changed
- BREAKING: OpNS names are swept only when `opnsOverlay` is given and the name instance holds them. Without it they stay and are shown as not swept.
- Picks up `@1sat/actions@0.3.0`.

### Added
- `opnsOverlay` on `SweepApp`, `executeSweep` and `sweepAllClasses`: the root URL of the OpNS name instance (e.g. `https://1sat.name`).
- `SweepResult.left`: the names not swept, and why.

## 0.1.7

### Changed
- Picks up `@1sat/actions@0.2.2`.

## 0.0.113

### Changed
- Outpoint normalization comes from `@1sat/types`.

## 0.0.108

### Fixed
- Sweep all no longer includes BSV21 tokens whose overlay is inactive; it could spend unvalidated token outputs together.
- A BSV21 sweep marks only the outpoints the transaction spent as swept.

## 0.0.104

### Changed
- Picks up `@1sat/actions@0.0.226` (BSV-21/BSV-20 sweeps no longer routed through permission modules).

## 0.0.98

### Added
- Per-class sweep selection: `sweepAllClasses` accepts `selection` (`SweepClassSelection`, default all via `selectAllSweepClasses`), `completed` retry set, `signal` abort, per-step `onResult` receipts, and `splitListedBsv20`. `sweepBsv20Token`/`sweepBsv21Token` report `sweptOutpoints` and accept `signal`; BSV-20 gains `splitListed`.
- Sweep-all honors class toggles (CLI `--skip` equivalent), refined by the Ordinals/OpNS tab selections.
- Sweep results report `cancelledListings` (swept outputs that were marketplace listings); the history header shows the session count.

### Changed
- Owner key matching fails closed on ambiguous `own:` matches; outpoints compare in canonical `txid.vout` form.

## 0.0.97

### Changed
- Picks up `@1sat/actions@0.0.218`.

## 0.0.96

### Changed
- Sweep matches `1sat sweep import`: BSV, ordinals, OpNS, BSV-20, BSV-21. Listed OrdLocks stay in class and cancel in that spend. BSV-20 is sweepable. Sweep all runs that class order. Listed BSV-21 cancels are one per transaction.

## 0.0.94

### Fixed
- Stop sweeping after incomplete listing cancellation, retain completed transactions for retry, and match signing keys to prepared input order.

## 0.0.92

### Changed
- Picks up `@1sat/actions@0.0.208`.

## 0.0.91

### Changed
- Picks up `@1sat/actions@0.0.207` for counterparty ordinal delivery metadata.

## 0.0.90

### Changed
- Picks up `@1sat/actions@0.0.206` and `@1sat/connect@0.0.91`.

## 0.0.87

### Changed
- Picks up `@1sat/actions@0.0.202`, including corrected BSV21 authority selection and mint fee accounting.

## 0.0.86

### Changed
- Picks up `@1sat/actions@0.0.199`.

## 0.0.19

### Fixed
- Picks up `@1sat/actions@0.0.82` — AIP signed-message fix (trailing `|` separator now included). Affects any sweep flow that produces BAP identity or profile transactions.

## 0.0.10

### Fixed
- Updated @1sat/actions to 0.0.69 — sweep ordinals now tags name from ORDFS metadata, origin handling for inscriptions

## 0.0.9

### Fixed
- Updated @1sat/actions dependency to 0.0.68 which fixes signAction abort protection and sweep signing flow
