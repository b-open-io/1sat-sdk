---
name: opns
description: "This skill should be used when working with OpNS decentralized names on BSV — claiming or buying a name at 1sat.name, publishing or removing its wallet identity binding, listing or transferring an owned name, looking up resolution, or managing the OpNS wallet basket. Triggers on 'OpNS', '1sat.name', 'claim name', 'buy name', 'register name', 'decentralized domain', 'name service', 'on-chain DNS', 'identity binding', 'name resolution', 'name profile', 'publish release to name', 'list name', 'transfer name', or 'deregister name'. Uses 1sat.name for acquisition and @1sat/actions for the owned-name lifecycle."
---

# OpNS Names

Claim OpNS names through [1sat.name](https://1sat.name), then publish and manage
the owned name with `@1sat/actions`.

## Distinguish Acquisition from Identity Registration

- **Claim or acquire a name**: mine or buy at [1sat.name](https://1sat.name), or `buyOpns` / `internalizeOpns`.
- **Publish an identity binding**: `registerOpns` on an OpNS UTXO already in the wallet (`id`).

Never pass a bare name string to `registerOpns` as if it creates the name.

## What is OpNS?

- Names are ordinal inscriptions (1-sat) with content type `application/op-ns`
- Name keys: BRC-42 protocol `[1, 'opns name']` (`OPNS_NAME_PROTOCOL`), key ID = the name for a mint receipt, else the outpoint the name was spent from
- The wallet broadcasts a name's spend as an ordinary action; right after, the same action submits that transaction to `tm_opns` at the name instance the caller names (`opnsOverlay`, its root URL; `<root>/overlay/submit`) and answers what it said as `overlay` (below)
- Published names are locked in the plain signed PushDrop whose fields are key/value pairs: `identity` (pubkey) + `profile` (DAG-CBOR `{ domain, name?, avatar? }`), optionally followed by an inscription. Field codecs are in `@1sat/utils` (`encodeProfile`/`decodeProfile`, `isIdentityKey`, `fieldPairs`); `registerOpns` owns the layout — spec: `docs/protocols/opns-paymail-bind.md`
- Overlay tracks the mine tree; ORDFS resolves ordinal-level state
- Genesis: `58b7558ea379f24266c7e2f5fe321992ad9a724fd7a87423ba412677179ccb25`

## Actions (id-first)

Wallet-owned spends take **`id`** only. Action loads row + BEEF from the OPNS basket.
External buys take **`outpoint`**; the listing is read from the name overlay.
Every spend the wallet broadcasts takes **`opnsOverlay`** (required).

| Action | Description |
|--------|-------------|
| `listOpns` | List owned names (metadata/tags default; optional BEEF) |
| `internalizeOpns` | File foreign mint AtomicBEEF → OPNS basket + full tags |
| `registerOpns` | Publish identity + profile fields (`{ id, profile: { domain, name?, avatar? }, inscription?, outputs?, opnsOverlay }`) |
| `deregisterOpns` | Clear identity bind (`{ id, opnsOverlay }`) |
| `sellOpns` | List for sale; pays the BRC-29 payout unless `payAddress` (`{ id, price, payAddress?, opnsOverlay }`) |
| `sendOpns` | Send to a BRC-169 handle (`{ id, destination: { handle }, memo? }`) |
| `cancelOpnsListing` | Cancel listing back into OPNS basket (`{ id, opnsOverlay }`) |
| `buyOpns` | Buy external listing → file OPNS basket (`{ outpoint, opnsOverlay, marketplaceAddress?, marketplaceRate? }`) |
| `collectOpnsSales` | Take in sold listings' payouts: one spender query to the name instance (`{ opnsOverlay }`) |
| `deliverOpns` | Deliver a built handle send again: the same transaction (`{ tx, handle }` or `{ txid }`, `memo?`, `tags?`) |

### What the overlay said

`registerOpns`, `deregisterOpns`, `sellOpns`, `cancelOpnsListing` and `buyOpns` answer
`{ txid, tx, overlay }`:

| What happened | `overlay` |
|---|---|
| Taken | `{ admitted: [0], steak }` |
| It does not hold the state the transaction spends | `{ admitted: [], steak, note: "the overlay does not hold this name's current state" }` |
| The host has no `tm_opns` | `{ admitted: [], steak, note: 'this overlay does not host tm_opns' }` |
| Unreachable, or refused | `{ admitted: [], error }` |

In all four the transaction is on the chain (the top-level `error` is not set): do not
do the action again. The same `tx` can be submitted again at any time, by anyone:
`` new OverlayClient(`${root}/overlay`).submitBrc22(tx, ['tm_opns']) `` (`@1sat/client`).
When the wallet's own send fails the answer is `{ error }` and nothing is submitted.

Receiving a name sent to a handle: `syncTransactionInbox({ opnsOverlay })` (section below).


## Claim or Buy at 1sat.name

1. Connect a funded BRC-100 wallet.
2. Search normalized name (1–64 letters, digits, hyphens).
3. Available → paid PoW claim; job id is the BRC-105 payment tx.
4. Track job until mint is internalized into the `opns` basket.
5. Listed → buy via site or `buyOpns` with listing outpoint.
6. **My Names**: register/deregister, sell/cancel, send.

Do not hardcode claim price; use site `GET /price` / job response.

## Register Identity

```typescript
import { createContext, listOpns, registerOpns } from '@1sat/actions'

const ctx = createContext(wallet, { services })

const { outputs } = await listOpns.execute(ctx, { names: ['alice'] })
const row = outputs[0]
if (!row) throw new Error('not owned')

const id = row.tags?.find((t) => t.startsWith('id:'))?.slice(3)
if (!id) throw new Error('missing id: tag')

const result = await registerOpns.execute(ctx, {
  id,
  opnsOverlay: 'https://1sat.name', // name instance the transaction is submitted to
  profile: {
    domain: '1sat.name',   // required: BRC-169 domain, stored as given
    name: 'Alice',         // optional presentation name
    avatar: 'txid_0',      // optional image ordinal origin (stored as 36 bytes)
  },
})
```

The PushDrop fields are `["identity", <identity key>, "profile", <dag-cbor>, <sig>]`.
Unset optionals are absent from the CBOR map (no placeholders). `profile`
field names are provisional.

### Publish content on the name (optional inscription)

`inscription: { contentType, content }` appends a standard 1-sat inscription
envelope after the PushDrop; ORDFS serves it as the name's latest rev
(`/<origin>:-1`). The action does not interpret the content. A release or
state is an `ordfs/dir` whose `"."` entry points at the root outpoint:

```typescript
import { DIR_CONTENT_TYPE, DIR_VERSION, dirEncode, registerOpns } from '@1sat/actions'

await registerOpns.execute(ctx, {
  id,
  opnsOverlay: 'https://1sat.name',
  profile: { domain: '1sat.name' },
  inscription: {
    contentType: DIR_CONTENT_TYPE, // 'ordfs/dir'
    content: dirEncode({
      version: DIR_VERSION,
      entries: [{
        name: new TextEncoder().encode('.'),
        isDir: true,
        ref: { kind: 'outpoint', txid: rootTxid, vout: 0 },
      }],
    }),
  },
})
```

Self-moves: `id` → one `loadBasketOutputBeef` → `ordinalSeedTags` + domain tags (`opns`, `opns:published`, listing markers). Stay in OPNS basket. Do **not** use `resolveOrdinalTags` for owned filing.

## Sell / Send / Cancel

```typescript
import { sellOpns, sendOpns, cancelOpnsListing } from '@1sat/actions'

// Pays the seller's BRC-29 payout: prefix = the listed outpoint (36 bytes,
// base64), suffix = 'payout' (base64), counterparty self. payAddress
// overrides it (such a sale is not collected by collectOpnsSales).
await sellOpns.execute(ctx, { id, price: 100_000, opnsOverlay })

await sendOpns.execute(ctx, { id, destination: { handle: 'bob@1sat.name' }, memo: 'yours' })

await cancelOpnsListing.execute(ctx, { id, opnsOverlay })
```

A send is not broadcast: the action is built `noSend` with the
label `p nosend expiry never` and the transaction is delivered as a BRC-232
body to the handle's `transaction-delivery` box (`delivered: 'envelope'`).
The recipient publishes it and submits it to the name overlay, so `sendOpns`
takes no `opnsOverlay`. The action keeps the label
`opns send <handle>`. A `never` action cannot be aborted: when the delivery
fails (`{ txid, tx, error: 'delivery-failed: …', handle, tags }`: the
canonical handle and the tags the body carried) deliver the SAME
transaction again, when the caller chooses:

```typescript
import { deliverOpns } from '@1sat/actions'

const { tx, handle, tags } = failed                    // the failed sendOpns answer
await deliverOpns.execute(ctx, { tx, handle, tags })   // the same body again
await deliverOpns.execute(ctx, { txid })                         // after a reload: rebuilt from the wallet
```

It resolves the handle again and refuses (`recipient-key-mismatch`) unless the
name output pays the key derived for that identity. Tags are the caller's
(none when not given). The output pays
`[1,'opns name']` / key ID = the spent outpoint / counterparty = the
recipient. Adapter (draft):
`docs/protocols/opns-transaction-delivery.md`.

### Receive a name sent to a handle

```typescript
import { syncTransactionInbox } from '@1sat/actions'

await syncTransactionInbox.execute(ctx, { opnsOverlay: 'https://<name instance>' })
```

For each delivered name: find the input its satoshi comes from, ask
`GET <root>/opns/output/<txid>.<vout>` (404 → skipped), check 1 satoshi and
the derived key, submit to `tm_opns` at `<root>/overlay`, then file into
`opns` with the overlay's name and origin. The message's tags are never
read. Without `opnsOverlay` name deliveries stay in the box
(`overlay-required`). A copy of a name this wallet already holds in `opns`
is acknowledged (`alreadyHeld: true`), not submitted or filed again.

### Collect sales

```typescript
import { collectOpnsSales } from '@1sat/actions'

const { collected, cancelled, skipped, error } =
  await collectOpnsSales.execute(ctx, { opnsOverlay: 'https://<name instance>' })
```

One `ls_opns` `spender` query for every listing paid to the derived
payout; a purchase's payout is internalized as a `wallet payment` (sender =
own identity key). Call it when the user opens the page, or from the CLI
(`opns collect`); not from a poller.

Use **`cancelOpnsListing`**, not generic `cancelOrdinalListing`, so filing stays in OPNS.

## Buy External Listing

```typescript
import { buyOpns } from '@1sat/actions'

await buyOpns.execute(ctx, {
  outpoint: 'txid_0',
  opnsOverlay: 'https://1sat.name',
})
```

The listing must be the name's current output at the overlay; its BEEF, name and
origin come from there. Otherwise the answer is an `error` and nothing is built.

## Deregister

```typescript
await deregisterOpns.execute(ctx, { id, opnsOverlay })
```

## Lookup (resolve a name to its identity + profile)

The fields live in the locking script of the name's **current** UTXO: origin
→ ORDFS tip (`-1`) → BEEF → script → decode.

```typescript
import { BeefClient, OpnsClient, OrdfsClient } from '@1sat/client'
import { pushDropDecode } from '@1sat/actions'
import {
  IDENTITY_FIELD,
  PROFILE_FIELD,
  formatOutpoint,
  outpointFromWire,
  parseOutpoint,
} from '@1sat/types'
import { decodeProfile, fieldPairs, isIdentityKey } from '@1sat/utils'
import { Transaction, Utils } from '@bsv/sdk'

const base = 'https://api.1sat.app'
const { outpoint: origin } = await new OpnsClient(base).getOrigin('alice')
const tip = await new OrdfsClient(base).getMetadata(origin, -1)
const { txid, vout } = parseOutpoint(tip.outpoint)
const tx = Transaction.fromBEEF(Array.from(await new BeefClient(base).getBeef(txid)))
const { fields } = pushDropDecode(tx.outputs[vout].lockingScript)
let identityKey: string | undefined
let profile
for (const [key, value] of fieldPairs(fields.slice(0, -1))) { // drop signature
  if (key === IDENTITY_FIELD && isIdentityKey(value)) identityKey = Utils.toHex(value)
  else if (key === PROFILE_FIELD) profile = decodeProfile(value) // unknown keys skipped
}
const avatar = profile?.avatar && outpointFromWire(profile.avatar)
const avatarOrigin = avatar && formatOutpoint(avatar.txid, avatar.vout)
```

Decoding does not verify the signature. To trust the result, re-derive the
lock key and verify the field signature as in
`docs/protocols/opns-paymail-bind.md` (`resolvePaymailBind` in
`@1sat/wallet-server` does both). Pre-#83 positional binds do not decode —
treat them as unbound.

## Tags

| Tag | Meaning |
|-----|---------|
| `opns` | OpNS asset |
| `type:application/op-ns` | Content type |
| `opns:published` | Identity currently bound |
| `origin:{outpoint}` | Mint origin |
| `name:{value}` | Name string |
| `id:{…}` | Basket tracking id (required for spends) |
| `ordlock` / `price:{n}` | Listed for sale |

## Requirements

```bash
bun add @1sat/actions @1sat/wallet @bsv/sdk
```
