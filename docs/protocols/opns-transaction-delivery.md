# OpNS names over BRC-232 transaction delivery (adapter) — DRAFT

> **DRAFT.** Not posted anywhere and not final. The name overlay's outpoint
> route (section 6) is pending review on the OpNS side: its path and member
> names may change.

BRC-232 lets "other asset systems" use its basket map "only through an
explicitly supported adapter that specifies script/control validation,
evidence, exact remittance, publication and receipt semantics"
(BRC-232, the basket map). This document is that adapter for OpNS names
delivered into the basket `opns`.

Sender: `sendOpns` with `destination: { handle }` in `@1sat/actions`. Receiver:
`syncTransactionInbox` with `opnsOverlay` in `@1sat/actions`.

## 1. Script/control validation

The delivered output is a name's 1-satoshi output:

- **Script:** P2PKH.
- **Key:** BRC-42 protocol `[1, 'opns name']`; key ID = `<txid>.<vout>` of
  the input the name's satoshi comes from (the BRC-159 count over the input
  values: the input whose satoshi range starts at the output's first satoshi
  and holds exactly 1 satoshi); counterparty = the envelope's sender (the
  sender derives with counterparty = the recipient).
- **Value:** exactly 1 satoshi.

The receiver derives
`getPublicKey({ protocolID: [1, 'opns name'], keyID: <spent outpoint>,
counterparty: <sender>, forSelf: true })` and requires the output script to
be P2PKH to that key's hash.

## 2. Evidence

The body's `beef` only, with the source transactions of the subject's
inputs (the input values for the count). No `profileData` is used. There is
no chain of proofs back to the name's origin in the wallet: the receiver
trusts the name overlay it is configured with (section 5).

## 3. Exact remittance

One `basket insertion` entry per delivered name:

```
{ outputIndex: <the name output>,
  protocol: "basket insertion",
  insertionRemittance: {
    basket: "opns",
    customInstructions: "",
    tags: [ <the tags that carry over with the name> ] } }
```

- `customInstructions` is the empty string: no key details travel. The
  receiver builds its own (section 5).
- `tags` are the tags that carry over with the name: the carried ordinal
  tags (`origin:`, `type:application/op-ns`, …), `opns`, and `name:`. The
  sender's `id:` is not sent. They are an annotation the receiver MAY show
  and MUST NOT treat as authority: the overlays the receiver trusts are the
  authority.

The body's `lifecycles` is `[]`.

## 4. Publication

The receiver publishes: it submits the transaction to the topic `tm_opns`
at its name overlay. The sender does not broadcast (BRC-232, publication).
The sender's action carries the BRC-177 label `p nosend expiry never`.

Known gap: BRC-232 asks for the lifecycle objects of every unresolved
protected root, "including `never` roots", and says an empty array means no
such records supplied, never a promise of no reclamation; the SDK sends an
empty `lifecycles` because it has no code that fetches the wallet's BRC-177
statements.

## 5. Receipt semantics

In order; any failure leaves the message unacknowledged and stores nothing:

1. Open the envelope (signature, decryption, `contentHash`) and decode the
   body.
2. Find the input the name's satoshi comes from (section 1); none → skip.
3. Ask the name overlay's outpoint route for that outpoint (section 6). The
   overlay must know it as a name's: a 404 → skip.
4. Check 1 satoshi and the derived key (section 1).
5. Submit the transaction to `tm_opns` at the name overlay.
6. The STEAK must admit the output (`tm_opns.outputsToAdmit` includes its
   index).
7. Internalize it, in the same `internalizeAction` as the body's other
   entries:
   - basket `opns`;
   - tags `opns`, `type:application/op-ns`, `name:<name>` and
     `origin:<origin>` (both from the overlay's answer), and the receiver's
     own `id:`;
   - customInstructions
     `{ protocolID: [1, 'opns name'], keyID: <spent outpoint>,
     counterparty: <sender identity key>, origin, name }`.
8. Acknowledge the message.

The message's `tags` are never read, compared or warned on.

### Re-delivery

The same transaction may be delivered more than once. The sender's action is
a `never` action and cannot be aborted, so a delivery that failed is made
again with the same signed transaction to the same recipient, never a second
transaction (`deliverOpns`; the action keeps the label
`opns send <handle>`). A re-delivery's `tags` are what its caller passes, or
none. A receiver acknowledges a copy of what it already took in: after step
4, when every name output of the body is already held in its `opns` basket,
it acknowledges the message without submitting or filing it again.

## 6. What a name overlay must serve

The receiver is configured with the name instance's root URL
(`opnsOverlay`):

- BRC-22 submit for `tm_opns` at `<root>/overlay/submit`;
- `GET <root>/opns/output/<txid>.<vout>` → `200 { "name": …, "origin":
  "<txid>.<vout>" }` for an outpoint a name was at (also after the name has
  moved on), or 404 for an outpoint that was never a name's.

The route's path and member names are pending review on the OpNS side.
