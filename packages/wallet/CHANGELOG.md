# Changelog

## Unreleased

### Fixed
- `createWebCWI` connects in Safari, on every browser on iPhone and iPad, and in Firefox. It opens the wallet's own window (`/wallet/cwi/window`) wherever an embedded page can't reach the wallet tab; it used to try the iframe there, which can't work. Chromium keeps the iframe. Needs a wallet host that serves that page; `windowPath` names another.

### Added
- `WebCWIError`, with a `code` and `outcomeUnknown`, when the wallet window is blocked, closed, reloaded, locked, silent or in use by another tab of the site. A call whose outcome is unknown is never sent again.
- `onStateChange` in `WebCWIConfig`: the window's status, and whether a prompt waits there.
- `destroy({ closeWindow })`. The window stays open while it works on a call or serves another connection, and by default while it is locked or has no wallet yet.

## 0.1.5

### Changed
- Picks up `@1sat/types@0.3.0` and `@1sat/client@0.2.2`.

## 0.1.4

### Added
- `oneSatSourceInput(inputSatoshis, outputSatoshis, vout)`: the input a 1-sat output's satoshi comes from (BRC-159). `OriginIndexer` uses it; its results are unchanged.

### Changed
- Picks up `@1sat/types@0.2.0` and `@1sat/client@0.2.1`.

## 0.0.121

### Changed
- `deriveFundAddress` takes the indexer network.

## 0.0.117

### Changed
- `createWalletCore` takes an optional `toolbox.sdk` (`WalletCoreSdk`) and builds the `KeyDeriver`, `PrivateKey` and `OneSatServices` proofs from it.
- `parsePrivateKey` takes the `PrivateKey` class to build with.

## 0.0.115

### Changed
- `StorageClient` sends binary request bodies (`binaryRequests: true`), so sync chunks stay under the auth middleware request limits.

## 0.0.114

### Changed
- `createChromeCWI` sends the bare extension ID as its originator. Toolbox 2.14 permission checks reject originators with a URL scheme; host wallets must use the same value as their admin originator.

## 0.0.113

### Changed
- Peer dependency is upstream `@bsv/wallet-toolbox-client` ^2.14.4 instead of the `@bopen-io` fork.

### Fixed
- `createWalletCore` sets `maxRebroadcastAttempts` on the Monitor options; toolbox 2.14 rejects Monitor options without it.

## 0.0.112

### Fixed
- `LocalWalletPermissionsManager` wraps the parent's `findSpendingToken` so a standing spending allowance held in the injected store is visible to grouped and connect-time checks. Upstream filters those through that method, which reads on-chain DSAP tokens only, so a granted allowance looked missing and was requested again every session. Spend-time checks and the monthly ledger are unchanged.

## 0.0.110

### Changed
- `OrdLockIndexer` recognizes the canonical OrdLock v2 purchase unlock (`<preimage> OP_0`).

## 0.0.106

### Fixed
- Hosted-wallet connections can fall back to a top-level window when cross-site Storage Access is unavailable, without leaking failed bridge frames.
- Visible wallet frames are exposed to assistive technology and inactive frames are hidden.

## 0.0.98

### Changed
- Drop boot-time `void syncBackups()` — it held `runAsSync` and raced first reads (e.g. balance).
- Monitor is built for remote-active wallets too, with **BackupSync only** (no default chain tasks). Local-active still gets defaults + BackupSync.
- Backup refresh is driven by caller `monitor.runOnce()` (task interval default 5m).

## 0.0.63

### Removed
- `handleCWIRequest` core dispatcher — no consumer topology matched its fixed allowlist + `wallet[action]` dispatch model.
- `createChromeCWIReceiver`, `createWebCWIReceiver`, `createSigmaCWIReceiver` — built for an assumed "iframe hosts wallet" / "content script binds wallet" topology that doesn't exist in any real consumer.

### Retained from 0.0.61
- `CWI_EVENT_NAMES` frozen Set and `isCWIEventName` type guard — runtime allowlist useful at any channel boundary.
- `CWIRequest`, `CWIResponse`, `CWIRequestMessage`, `CWIResponseMessage` — shared envelope types. Already consumed by `@1sat/connect@0.0.48`.

## 0.0.62

### Fixed
- Package entry point (`src/index.ts`) now re-exports the new CWI receiver symbols (`handleCWIRequest`, `createChromeCWIReceiver`, `createWebCWIReceiver`, `createSigmaCWIReceiver`, `isCWIEventName`, `CWI_EVENT_NAMES`, and associated types). They were added to `cwi/index.ts` in 0.0.61 but not surfaced at the package boundary.

## 0.0.61

### Added
- `handleCWIRequest` channel-agnostic receiver core. Validates the action against the `CWIEventName` allowlist and forwards `(params, originator)` to the corresponding `WalletInterface` method.
- `createChromeCWIReceiver`, `createWebCWIReceiver`, `createSigmaCWIReceiver` — wallet-side adapters mirroring the existing senders. Each extracts originator from its channel's trusted source (envelope field for Chrome, `MessageEvent.origin` for iframe).
- Runtime `CWIEventName` allowlist: `CWI_EVENT_NAMES` (frozen Set) and `isCWIEventName` (type guard).
- Shared envelope types: `CWIRequest`, `CWIResponse`, `CWIRequestMessage`, `CWIResponseMessage`. Previously duplicated in `web.ts`, `sigma.ts`, and `@1sat/connect`.

### Changed
- `web.ts` and `sigma.ts` now import `CWIRequestMessage` / `CWIResponseMessage` from `./types` instead of redeclaring them.

## 0.0.58

### Added
- `StorageClientAutoRetryConfig.storage` (optional `WalletStorageManager`). When supplied, after a successful storage payment the wrapper immediately calls `storage.syncToWriter(auth, client)` to re-sync this one backup, instead of waiting for the next `BackupSync` monitor tick. Factory wires this automatically.

## 0.0.57

### Changed
- `installStorageClientPaymentAutoRetry`: on 507, fire the payment fire-and-forget via `setTimeout(0)` and re-throw the original error. No more inline retry of the sync op. Eliminates the deadlock that occurred when `wallet.createAction` (invoked by AuthFetch's 402 handler) tried to acquire the writer lock already held by `WalletStorageManager.runAsSync`. Next sync cycle succeeds after the deferred payment completes.

## 0.0.56

### Changed
- `installStorageClientPaymentAutoRetry` now delivers the storage payment via `POST {endpointUrl}/account/payment`. The server's 402 response drives `AuthFetch`'s built-in payment handling, removing the in-band `/account/status` + `buildAndBroadcastPayment` step. Config simplified to `{ client, wallet }`.

## 0.0.55

### Added
- `installStorageClientPaymentAutoRetry` — wraps `processSyncChunk` on a StorageClient with the same 507 auto-retry pattern as the wallet-level installer, so backup-sync writes can trigger the storage payment flow when the remote is over capacity.

### Changed
- `factory.ts` captures the unwrapped `wallet.createAction` and installs the storage-client retry wrapper on every connected remote (active and backup).

## 0.0.27

### Fixed
- `sendCustomMessage` now awaits CWI handshake before posting, preventing messages lost in transit
- Removed unused `waitForReady` from `SigmaCWIResult` interface

## 0.0.26

### Added
- `createSigmaCWI()` — Sigma Identity CWI transport extracted from better-auth-plugin into the wallet package
- `createWebCWI()` — now exported alongside existing CWI factory functions
- `SigmaCWIConfig` and `SigmaCWIResult` types

### Fixed
- Lint cleanup across package
