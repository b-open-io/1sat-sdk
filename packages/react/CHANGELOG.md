# Changelog

## 0.1.7

### Changed
- Picks up `@1sat/connect@0.1.7`.

## 0.1.6

### Changed
- Picks up `@1sat/connect@0.1.6`.

## 0.1.5

### Changed
- Picks up `@1sat/connect@0.1.5`.

## 0.1.4

### Changed
- Picks up `@1sat/connect@0.1.4`.

## 0.0.89

### Fixed
- Consume Sigma OAuth state and connect the wallet once when React replays the callback effect.

## 0.0.88

### Changed
- Picks up `@1sat/connect@0.0.91`, including the hosted-wallet connection fallback.

## 0.0.76

### Added
- `WalletProvider` starts a `@1sat/connect` wallet session while connected: polls for identity changes and auth loss, updates `identityKey` / clears session via context.
- `pollIntervalMs` prop on `WalletProvider` (default 4000).
- `disconnectReason` on `useWallet()` — last session end reason (`unauthenticated` | `unavailable` | `manual`), or null after a successful connect.

### Changed
- Depends on `@1sat/connect@0.0.79` (wallet session).

## 0.0.65

### Added
- `autoDetect` prop on `WalletProvider` (default `true`). Set `autoDetect={false}` to skip the BRC-100 auto-detect race in `connectWallet`, useful for apps that want a single configured provider (e.g. Sigma-only login).

## 0.0.21

### Changed
- Picks up `@1sat/connect@0.0.18` with CWI handshake fix

## 0.0.9

### Added
- `SigmaCallback` component — generic OAuth callback page for Sigma Identity
- WalletProvider sigma reconnect — on mount, reconnects CWI iframe with stored bapId
- StoredConnection now persists `bapId`, `user`, and `accessToken` for sigma sessions

## 0.0.8

### Breaking Changes
- Removed `OneSatProvider`, `useOneSatContext`, and all popup-specific hooks (`useBalance`, `useOrdinals`, `useTokens`, `useUtxos`, `useSignTransaction`, `useSignMessage`, `useInscribe`, `useSendOrdinals`, `useTransferToken`, `useCreateListing`, `usePurchaseListing`, `useCancelListing`)
- Replaced with BRC-100 standard `WalletProvider` and `useWallet()` hook

### Added
- `WalletProvider` — React context that auto-detects BRC-100 wallets (`window.CWI` from Yours Wallet v4 or any extension) and falls back to configurable providers (1satwallet.com, Sigma Identity)
- `useWallet()` — hook returning `{ wallet: WalletInterface, status, identityKey, providerType, availableProviders, connect, disconnect, error }` as a discriminated union on status
- `WalletSelector` — headless render-prop component for building custom wallet picker UIs
- `ConnectButton` — rewritten for `useWallet()` with render-prop children support
- Auto-reconnect via localStorage persistence
- `@bsv/sdk` added as peer dependency (required for `WalletInterface` type)

### Migration
- Replace `<OneSatProvider>` with `<WalletProvider>`
- Replace `useOneSatContext()` with `useWallet()`
- Use `@1sat/actions` for operations (inscribe, sendBsv, ordinals, etc.) instead of removed hooks
- `wallet` from `useWallet()` is a standard `WalletInterface` from `@bsv/sdk`
