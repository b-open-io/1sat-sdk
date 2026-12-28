# Changelog

## 0.7.0

### Changed
- BREAKING: new derivations default to level 1 through `@1sat/types@0.4.0`. Sync retains the previous plain-level-0 and legacy `p 1sat` derivations, and legacy signing fallbacks keep their original protocol.
- Action-preparation signing records are returned explicitly instead of being read from public `CreateActionArgs`; caller-supplied `__pendingResolvedSpends` is ignored.
- Picks up `@1sat/client@0.2.4`, `@1sat/templates@0.1.5`, `@1sat/types@0.4.0`, `@1sat/utils@0.1.5` and `@1sat/wallet@0.1.8`.

### Removed
- BREAKING: `PENDING_RESOLVED_SPENDS_KEY` and `ArgsWithPendingSpends` from the public pipeline exports.

## 0.6.0

### Added
- `mineOpns`: mines every missing character with the user's wallet, parking one fee output per step, and returns progress and every broadcast mint. Intermediate names belong to the user. Supports abort and retry after a lost mining race.
- `@1sat/actions/opns-miner`: Zig/Wasm proof-of-work through `createMiner().work(pow, char, signal)), one character per call, with no wallet or transaction logic.
- `submitName` for submitting an already broadcast name transaction again.

### Fixed
- Purchases spend only purchase-tagged held funding, never coins parked for mining.
- Mining fee coins are sized for a fully claimed mine, so a retry after a rival mint can reuse them.

### Changed
- Picks up `@1sat/client@0.2.3` and `@1sat/wallet@0.1.7`.

## 0.5.1

### Fixed
- `listOpns` with `names` also finds a name whose output carries it only in customInstructions (after a register, a listing or a cancel).

## 0.5.0

### Changed
- BREAKING: `sendOpns` requires `opnsOverlay`, the root URL of the OpNS name instance (e.g. `https://1sat.name`). A name send is an ordinary broadcast: the sender's wallet broadcasts it, it is submitted to the name instance (the result's `overlay` carries what the instance answered), then the handle's `transaction-delivery` box is told. The recipient no longer publishes it. With a `txid`, an `error` of `delivery-failed: ...` means the name is sent and only the notice failed: hand `tx` and `tags`, with the handle, to `deliverOpns`.
- BREAKING: every name send carries the one label `opns send` (`OPNS_SEND_LABEL`), not `opns send <handle>`, and no `p nosend expiry never`. Its description, `Send OpNS <name> to <handle>`, is no longer cut at 50 characters.
- BREAKING: `deliverOpns` only sends the notice again, and requires `handle`. By `txid` it reads the transaction and its parents from `ctx.services`, not from the wallet's actions.
- Receiving a name (`syncTransactionInbox`, `internalizeTransactionDelivery`) makes one lookup at the name instance, after the submit, for the transaction's proof. With it the name is internalized as proven; without it the delivered BEEF is taken as before.

### Added
- `OPNS_SEND_LABEL`.

### Removed
- BREAKING: `OPNS_SEND_LABEL_PREFIX`; `handle` on `OpnsOperationResponse`; the `deliverOpns` errors `action-not-found`, `cannot-rebuild` and `handle-required`.

## 0.4.0

### Changed
- BREAKING: `registerOpns`, `deregisterOpns`, `sellOpns`, `sendOpns` and `cancelOpnsListing` write no `p opns input id <id>` label and use no permission module; they ignore `usePermissionModule` and `permissionScheme`. A wallet without the 1Sat permission module no longer refuses them.
- Picks up `@1sat/types@0.3.0`, `@1sat/client@0.2.2` and `@1sat/wallet@0.1.5`.

### Removed
- BREAKING: `'opns'` as a `permissionScheme`.

## 0.3.0

### Changed
- BREAKING: `sendOpns` sends to a BRC-169 handle only: `{ id, destination: { handle }, memo? }`. `counterparty` and `address` are gone. The transfer is not broadcast by the sender: it is delivered to the handle's `transaction-delivery` box, and the recipient publishes it. A failed delivery answers the error with `txid`, `tx`, `handle` and `tags`, to hand to `deliverOpns`.
- BREAKING: `registerOpns`, `deregisterOpns`, `sellOpns`, `cancelOpnsListing` and `buyOpns` require `opnsOverlay`, the root URL of the OpNS name instance (e.g. `https://1sat.name`). The wallet broadcasts, then the same transaction is submitted there; the result's `overlay` carries what the instance answered. A `note` or an `error` in it does not mean the transaction was not sent.
- BREAKING: `buyOpns` reads the listing's BEEF, name and origin from the name instance and builds nothing unless the listing is the name's current output there. `inputBEEF`, `name` and `origin` are gone.
- BREAKING: OpNS name keys derive under `[1,'opns name']`. Names held under an earlier protocol still spend. A name published by an earlier version must be published again for `@1sat/wallet-server` 0.2.0 to resolve it.
- BREAKING: `sweepOrdinals` sweeps an OpNS name only when `opnsOverlay` is given and the instance holds the name at that outpoint; otherwise the name stays and is reported in `left`. When every input is left there is no `txid`.
- `sellOpns` without `payAddress` pays the seller's own BRC-29 payout, taken into the wallet with `collectOpnsSales`.
- `internalizeOpns`: `protocolID` and `keyID` are optional; the default is `[1,'opns name']` with key ID = the minted name.
- A wallet failure in `sweepOrdinals` is answered as `error`, not as a result without a `txid`.
- An action funded by a `fundingProvider` answers `tx` beside `txid`.
- Picks up `@1sat/types@0.2.0`, `@1sat/client@0.2.1` and `@1sat/wallet@0.1.4`.

### Removed
- BREAKING: `OPNS_REGISTER_KEY_PREFIX`, `opnsRegisterKeyId`, and `deliveries` on `OpnsOperationResponse`.

### Added
- `deliverOpns`: delivers a built handle send again, the same signed transaction to the same recipient, from its Atomic BEEF or rebuilt from the wallet by `txid`.
- `collectOpnsSales`: takes the payouts of sold OpNS listings into the wallet.
- `syncTransactionInbox` takes `opnsOverlay` and receives OpNS names: each is checked with the name instance and submitted there before it is filed. Without it, name deliveries stay in the box (`overlay-required`). Receipts list `names`, and `alreadyHeld` for a copy of a delivery already taken in.
- `registerOpns` takes `outputs`: further outputs, appended after the publish output.
- `sweepOrdinals` answers `spentOutpoints`, `left` and `overlay`.
- `buyOrdinal` takes `protocolID`, the key-derivation protocol of the purchased output (default unchanged).
- `opnsPayoutDerivation` and `opnsPayoutAddress`; `OPNS_NAME_PROTOCOL` and `OPNS_PAYOUT_SUFFIX` are re-exported.

## 0.2.2

### Added
- The 1Color lifecycle after `deploy1Color`: `mint1Color`, `burn1Color`, `endAuthority1Color`, `transferAuthority1Color`, and the read `authorities1Color`.

### Changed
- A BRC-231 send answers `{ status }`, as BRC-33 does. `sendCborMessage` and `sendEnvelope` return `{ status }`; `messageId` is removed from `Send1ColorResult` and `SendBsvResponse`.

## 0.2.1

### Fixed
- Expose browser-safe entry points for Metanet, context, addresses, identity, inscriptions, and signing so browser bundles can import these modules without loading the OrdFS patch dependency.

## 0.0.235

### Changed
- Address strings follow `ctx.chain` (mainnet stays the default).
- Outpoint helpers come from `@1sat/types`; ordfs no longer re-exports wire helpers.

## 0.0.230

### Added
- `fundBsv21Overlay`: pays the overlay's funding template for a token and submits the transaction so indexing starts immediately. Returns `funding-not-needed` when the overlay needs no payment, and `funding-submit-failed` with the txid when the payment went out but the submission failed.

### Changed
- `sendBsv21`, `buyBsv21` and `sweepBsv21` check inputs with `getOutputStatus` and spend only outputs the overlay reports `valid`.
- `sendBsv21` returns `tokens-queued` when the valid outputs fall short but queued ones would cover the amount.
- `sweepBsv21` returns `unvalidated-inputs` when no input is valid and `overlay-validation-failed` when the overlay cannot be reached, instead of sweeping unverified inputs. Its response lists `spentOutpoints`.
- `dispatchPlainPayment` is exported.

## 0.0.229

### Fixed
- Signing helpers (`signP2PKH`, `signOrdinalInput`, pipeline unlocks) pass only `hashToDirectlySign` to `createSignature`. `@bsv/sdk` 2.8.11 rejects calls that also pass `data`.

## 0.0.228

### Removed
- `moveBasketOutputs`, `migrateLegacyP1SatBaskets` and the `LEGACY_P1SAT_BASKET_MIGRATIONS` re-export. Toolbox 2.14 rejects a basket insertion for an output that already has a basket, so outputs cannot be moved between baskets through the wallet interface.

## 0.0.226

### Fixed
- `sweepBsv21` and `sweepBsv20` label their actions `bsv21 <id>` / `bsv20 <tick>` instead of `p …` labels. The `p` labels routed the createAction to a permission module, which finished and signed the transaction without the sweep's legacy-key unlocking scripts.

## 0.0.221

### Changed
- `buyOrdinal`, `buyOpns` and `buyBsv21` submit the draft shape (listing input; receive, payout, fee outputs) and the new apply step `applyOrdLockV2Purchase` lays OrdLock v2 purchases out canonically after approval: front funding inputs first, then the listing, with the seller payout at the listing's index, the receive output next, and wallet fee inputs / change trailing. One prompt in the permission-module path. Front funding is a wallet-owned P2PKH output in the `1sat-deposit` basket under a `hold:` tag, reused when one covers the payout and otherwise created by a preparation createAction on the base wallet; the cushion returns to the basket under a fresh hold.
- `sweepDeposit` skips outputs whose `hold:` tag has not lapsed, so a sync tick cannot sweep prepared funding out from under a purchase, and reclaims it once the hold passes.
- `buyBsv21` accepts OrdLock v2 listings.
- `buyOrdinal` / `buyOpns` / `buyBsv21` return `ordlock-v2-purchase-with-funding-provider-unsupported` when a v2 listing is bought with a `fundingProvider`: the provider contract does not yet cover placing front funding ahead of the listing.
- The unlock pipeline passes the createAction's basketed 1-sat outputs to `OrdLockV2.purchaseListing` as approved delivery targets, so a purchase whose listed satoshi would land anywhere else is refused before signing (local pipeline and permission module).

### Added
- `applyOrdLockV2Purchase`, `hasUnpreparedOrdLockV2Purchase`, `loadHeldFunding`, `selectFrontFunding`, `ORDLOCK_FUNDING_HOLD_MS` (apply); `deliveryTargetsFromArgs` (pipeline).

## 0.0.220

### Added
- `bsv20SweepBatches`: listed BSV-20 outputs each sweep alone, unlisted share a spend (mirrors `bsv21SweepBatches`).

## 0.0.215

### Added
- `cancelTokenListing` returns a BSV-20/BSV-21 transfer inscription. `cancelOrdinalListing` and `buyOrdinal` refuse fungible-token listings.

### Changed
- `@bsv/sdk` `^2.6.0`.

## 0.0.214

### Fixed
- Improve legacy listing discovery and report incomplete address synchronization before continuing.

## 0.0.210

### Fixed
- `sendAllBsv` again uses the `maxPossibleSatoshis` sentinel so storage can size the sweep. Do not call it through `WalletPermissionsManager`; use the underlying Wallet.

## 0.0.208

### Fixed
- `sendAllBsv` lists the default basket and `createAction`s an exact amount from `Transaction.fee()` / `getFee()`, instead of the `maxPossibleSatoshis` sentinel that `WalletPermissionsManager` rejects.

## 0.0.207

### Added
- Counterparty ordinal and OpNS transfers now return the same transport-neutral delivery metadata, including the exact key needed by the recipient wallet.

### Changed
- Recipient wallets can internalize direct P1SAT transfers with the exact transfer key instead of reconstructing a derivation pair.

## 0.0.206

### Fixed
- Align the BSV-21 cosign documentation and conformance test with the standard `[0, "onesat"]` protocol identifier.

### Changed
- Picks up `@1sat/wallet@0.0.106`.

## 0.0.203

### Fixed
- `mintBsv21` can now permanently consume a matching mint authority without forcing a final token mint.
- Authority termination rejects a simultaneous authority destination, refuses inactive tokens, and emits neither BSV21 outputs nor an overlay-fee output.

## 0.0.202

### Fixed
- BSV21 authority deployment and minting now select the newly created authority by its transaction outpoint instead of assuming a fixed output position.
- Mint funding now counts every transaction output, including both overlay remittance outputs, so fee estimates no longer underfund one authority-mint path.

## 0.0.201

### Added
- `registry:base` and `registry:item`, matching the current shadcn/ui registry item vocabulary.
- `registry:asset`, a 1Sat MAP type for generic on-chain asset packages. It is package metadata, not a shadcn/ui registry item type.

## 0.0.199

### Changed
- Apply is the only `id:` stamp; `prepareP1SatArgs` is a no-op.
- View scopes: collection/app/creator force `tagQueryMode: all`; `id` leaves the caller mode.
- Sigma inscribe stamps `creator:<signing address>` from the SIGMA tape.

## 0.0.192

### Removed
- Deprecated ordinal/OpNS/BSV21 action aliases (`getOrdinals`, `listOrdinal`, `transferOrdinals`, `cancelListing`, `purchaseOrdinal`, and OpNS/token counterparts). Use the canonical names only.

### Changed
- Depends on `@1sat/wallet@0.0.98` (no boot backup race; BackupSync via monitor).

## 0.0.191

### Added
- `loadBasketOutput` / `loadBasketOutputBeef` / `ordinalSeedTags` helpers (id-first load + tag carry).
- `listLocks` (UTXO list with ids); `buyOpns` (file purchase into OPNS basket).
- `buyOrdinal` optional `inputBEEF` + `filing` override.
- `unlockBsv({ ids? })` — specific locks or all matured.

### Changed
- **Renames** (old names kept as deprecated aliases):
  - OpNS: `listOpns`, `registerOpns`, `deregisterOpns`, `sellOpns`, `sendOpns`, `cancelOpnsListing`
  - Ordinals: `listOrdinals`, `sendOrdinals`, `sellOrdinal`, `cancelOrdinalListing`, `buyOrdinal`
  - BSV21: `listBsv21`, `buyBsv21`
- `sellOpns` / `sellOrdinal`: optional `payAddress` (default P1SAT keyID `1sat 0`).
- `internalizeOpns` stamps `opns`, `type:application/op-ns`, `origin:`, `name:`, `id:`.
- OpNS/ordinals self-spends **carry tags** + fixed basket; no `resolveOrdinalTags` for owned filing.
- Sigma single inscribe: inscription is normal send + `sendWith` anchor (not noSend).
- `sendBsv21` baskets self destinations with token tags.
- List defaults: metadata/tags on; BEEF off unless requested.

### Removed
- `resolveBeef` and `extractIdTag`. `loadBasketOutputBeef(wallet, basket, id)` makes
  the same lookup from a bare id and returns the row with its BEEF; `readAssetIdTag`
  from `@1sat/types` reads the id off a tags array.

## 0.0.190

### Added
- `internalizeOpns` — file a foreign OpNS mint AtomicBEEF into the wallet with basket, `name:`, and `id:` tags.
- `getOpnsNames` supports listOutputs-shaped filters (`tags`, `tagQueryMode`, `names` sugar, `include*`).

### Changed
- `getOpnsNames` is metadata-only by default (no BEEF). Pass `include: 'entire transactions'` when batch BEEF is required.

## 0.0.184

### Added
- OrdFS multi-tx stream inscription path (`stream` / `streamChunkSize` on inscribe).
- Stream and inscription outputs tagged with content hash (`sha256:<hash>`).

### Changed
- Single-tx inscription cap follows `@1sat/types` `MAX_INSCRIPTION_BYTES` (50 MiB); larger content requires stream opt-in.

## 0.0.160

### Changed
- Republish to bundle `@1sat/types@0.0.30` (`buildInputAssetLabel` payload now strips `P1SAT_BASKET_PREFIX` so basket↔id parsing in the 1Sat permission module works for the P-prefixed asset baskets).

## 0.0.129

### Fixed
- `syncCosignDeliveries` now unwraps the messagebox-server's `{message: <inner>}` storage envelope and decrypts manually using `wallet.decrypt` with `protocolID: [1, 'messagebox']`, `keyID: '1'`, `counterparty: <sender>`. `MessageBoxClient.listMessages`'s built-in decryption only matches `encryptedMessage` at the top level of the parsed body, so the nested envelope was being passed through verbatim.

## 0.0.128

### Fixed
- `syncCosignDeliveries` now uses `@bsv/p2p` `MessageBoxClient` for `listMessages` / `acknowledgeMessage`. The raw `AuthFetch` calls in 0.0.126/0.0.127 returned the encrypted-body envelope (`{encryptedMessage}` ciphertext under BRC-2 ECDH/AES-256-GCM) verbatim, so parsing the cleartext fields failed. `MessageBoxClient` decrypts using the wallet, matching what the sender used to encrypt.

### Changed
- `@bsv/p2p` added as a runtime dependency.

## 0.0.127

### Fixed
- `syncCosignDeliveries`: defensive checks on the parsed message body. Logs the body's keys when a message arrives so unexpected/legacy messages in the inbox produce useful diagnostics instead of an opaque `Cannot read properties of undefined (reading 'slice')`.

## 0.0.126

### Added
- `syncCosignDeliveries` action — pulls cosign-wrapped BSV21 deliveries from a MessageBox slot (default: `cosign_token_inbox` on `messagebox.1sat.app`) and internalizes each into the wallet's `bsv21` basket using the supplied `customInstructions` verbatim. Intended for one-shot calls on UI mount or wallet init, not polling.

## 0.0.113

### Added
- `pickNewestAlias` helper under `src/identity/` for deterministic selection of the most recent BAP profile when multiple ALIAS outputs exist at the same address.

### Changed
- BAP profile selection in `updateProfile` / `getProfile` is now deterministic via a `publishedAt` MAP tag ordering rule, replacing the prior first-match behaviour that could return different profiles across runs.
- `completeSignedAction` inspects `sendWithResults` / `notDelayedResults` returned by `signAction` and surfaces broadcast failures instead of returning a txid when the server reports an unsuccessful outcome. The try/catch around the pre-signAction work remains (so script-verification / BEEF-build errors still abort), but the post-signAction catch was dropped — the server already transitions rejected txs to `failed`, so an extra abort just generated noise.

## 0.0.111

### Removed
- `sendBsv21` paymail recipient branch. The path always returned `paymail-not-yet-implemented`, and the standard paymail P2P destination flow returns P2PKH scripts for BSV sats — there is no ecosystem spec for paymail-delivered BSV21 token outputs. `SendBsv21Recipient.paymail` dropped from the input schema and interface.

## 0.0.109

### Changed
- Bump `@1sat/wallet` to 0.0.58 (immediate targeted re-sync after storage payment).

## 0.0.108

### Changed
- Bump `@1sat/wallet` to 0.0.57 (fire-and-forget storage payment on sync 507).

## 0.0.107

### Changed
- Bump `@1sat/wallet` to 0.0.56 (storage payment via `/account/payment` 402 flow).

## 0.0.106

### Changed
- Bump `@1sat/wallet` to 0.0.55 (storage-client 507 auto-retry for backup sync).

## 0.0.96

### Fixed
- BAP identity key rotation now matches the BAP protocol spec. `publishIdentity` now declares `identity-1` as the signing key (was incorrectly declaring `identity-0`). `rotateIdentity` now correctly declares `identity-N` at sequence N (was off-by-one, declaring `identity-(N-1)`).

### Changed
- `updateProfile` now handles first-time identity creation by publishing both ID and ALIAS outputs in a single transaction when no BAP ID exists. The ID is signed by `identity-0`, and the ALIAS is signed by the newly declared `identity-1`.
- Extracted shared `buildIdOutput` helper for creating BAP ID outputs, used by `publishIdentity`, `rotateIdentity`, and `updateProfile`.

## 0.0.90

### Changed
- `sweepBsv` now builds a raw transaction and internalizes it instead of using `createAction`. The source wallet funds the entire transaction including fees. The receiving wallet records the sweep as incoming (`isOutgoing: false`) via `internalizeAction`. Fixes sweep transactions showing as "Sent" in transaction history.

## 0.0.89

### Changed
- `sendBsv21` now accepts a `recipients` array for multi-recipient token transfers in a single transaction. Replaces the previous single-recipient interface (`amount`/`address`/`counterparty`/`paymail` as top-level fields). All callers (CLI, wallet-desktop, bsv-mcp) updated.

## 0.0.82

### Fixed
- `getAipMessageBuffer` now appends the trailing `|` separator to the signed message, matching every canonical AIP validator (go-templates `validateAip`, bmap, the `@1sat/templates` internal `validateAIP`, and pre-regression bsv-bap). BAP identity and profile transactions signed by `applyBapAip` were silently rejected by every overlay validator because the signed bytes were missing the final `0x7c` that the protocol spec requires. The bug was inherited from a May 2025 regression in bsv-bap (`b1dd05d`, "fix AIP OP_RETURN signing issue", which deleted the trailing-pipe append that had been in place since the library's 2021 initial commit and survived three refactors). Verified against a 2019-era on-chain BAP identity at block 590194 that validates under the corrected format.

## 0.0.69

### Fixed
- Sweep ordinals now passes name from ORDFS metadata to tag resolution
- `resolveOrdinalTags` handles bare `origin` tag (no outpoint suffix) by using the input outpoint as the origin

## 0.0.68

### Fixed
- All actions now route `signAction` through `completeSignedAction` for abort protection. Previously `createTrackedAction` called `signAction(spends: {})` directly, which broke actions with caller-signed inputs (sweep, ordinal transfer, cancel listing, etc.) and left funding UTXOs locked on failure.
- `createTrackedAction` no longer calls `signAction` — it only handles `createAction` + output tagging.
- `executeTrackedAction` now accepts optional `inputBEEF` and signing callback, wiring them through `completeSignedAction`.

### Changed
- Action response types return `tx: number[]` (AtomicBEEF) instead of `rawtx: string`. Matches `signAction` return type. Hex conversion done inline only where needed (P2P delivery, debug logging).
- `completeSignedAction` accepts optional `inputBEEF` for actions with no external inputs.

## 0.0.62

### Added
- `registry` module — shared infrastructure for building on-chain registry packages
- `buildPackageOutputs(files, metadata, privateKey)` — builds ordinal inscription outputs with ord-fs/json manifests, MAP metadata, and AIP signatures
- `detectContentType(filePath)` — MIME type detection from file extensions
- `PackageFile`, `PackageMapMetadata`, `PackageTxOutput`, `PackageTxResult`, `PackageBroadcastResult` types
- `REGISTRY_TYPES` constant with all registry types including `registry:font` (new)
- `RegistryType`, `REGISTRY_TYPE_SET`, `MANIFEST_CONTENT_TYPE` exports
- Supports nested `ord-fs/json` subdirectory manifests for packages with directory structure
- `PackageMapMetadata.app` is generic `string` — works for any publisher (clawnet, theme-token, etc.)
- Index signature on `PackageMapMetadata` for extra MAP fields (e.g. `font.family`, `font.variable`)

### Changed
- Renamed internal `registry.ts` to `action-registry.ts` to free `src/registry/` for the new module

## 0.0.53

### Changed
- Migrated template imports from `@bopen-io/templates` to `@1sat/templates`
- Internal deps now use workspace:* for consistent types across monorepo
