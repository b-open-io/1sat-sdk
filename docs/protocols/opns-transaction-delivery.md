# OpNS names sent to a handle: the notice — DRAFT

> **DRAFT.** Not posted anywhere and not final. The name overlay's outpoint
> route (section 6) is pending review on the OpNS side: its path and member
> names may change.

A name sent to a BRC-169 handle is an ordinary transaction: the sender's
wallet broadcasts it, the sender submits it to the name overlay, and then
the recipient is told by a notice. The notice uses the BRC-232 message
format and the `transaction-delivery` box. It is not a BRC-232 delivery:
BRC-232 as written does not allow the sending application to publish the
transaction, and here it does (section 4).

This document says what the notice holds and what a receiver does with it.

Sender: `sendOpns` (and `deliverOpns`, the notice again) in `@1sat/actions`.
Receiver: `syncTransactionInbox` with `opnsOverlay` in `@1sat/actions`.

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

The body's `lifecycles` is `[]`: the transaction is already broadcast, and no
output is held back.

## 4. Publication

The sender publishes. In order:

1. the sender's wallet signs and broadcasts the transaction, as an ordinary
   action with the one label `opns send`;
2. the sender submits it to the topic `tm_opns` at its name overlay;
3. the notice goes to the handle's `transaction-delivery` box, whatever the
   overlay answered.

A broadcast that fails ends the send: nothing is submitted and no notice
goes out.

**Departure from BRC-232.** BRC-232 says the sending application must not
publish the transaction. A name send does publish it and submits it to the
name overlay. Only the message format and the box are BRC-232's.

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
   index). A transaction the overlay already holds, as the sender's submit
   leaves it, is answered the same as the first time, also when its output
   has been spent since.
7. Ask the name overlay once for the transaction that spent the outpoint of
   step 2 (section 6, `spender`). When the answer is the delivered
   transaction with its proof, that BEEF is internalized in step 8, and the
   wallet broadcasts nothing. Otherwise (no proof yet, another transaction,
   no answer, a failed lookup) the delivered BEEF is.
8. Internalize it, in the same `internalizeAction` as the body's other
   entries:
   - basket `opns`;
   - tags `opns`, `type:application/op-ns`, `name:<name>` and
     `origin:<origin>` (both from the overlay's answer), and the receiver's
     own `id:`;
   - customInstructions
     `{ protocolID: [1, 'opns name'], keyID: <spent outpoint>,
     counterparty: <sender identity key>, origin, name }`.
9. Acknowledge the message.

The message's `tags` are never read, compared or warned on.

### The notice again

The same transaction may be told more than once. A notice that failed, or
that the recipient lost, is sent again with the same transaction to the same
recipient, never a second transaction (`deliverOpns`, with the transaction's
Atomic BEEF or its txid, and the handle, which the caller gives). The handle
is resolved, and nothing is sent unless the name output pays the key of
section 1 for that identity. The `tags` are what the caller passes, or none.
A receiver acknowledges a copy of what it already took in: after step
4, when every name output of the body is already held in its `opns` basket,
it acknowledges the message without submitting or filing it again.

## 6. What a name overlay must serve

The receiver is configured with the name instance's root URL
(`opnsOverlay`):

- BRC-22 submit for `tm_opns` at `<root>/overlay/submit`;
- `GET <root>/opns/output/<txid>.<vout>` → `200 { "name": …, "origin":
  "<txid>.<vout>" }` for an outpoint a name was at (also after the name has
  moved on), or 404 for an outpoint that was never a name's;
- BRC-24 lookup at `<root>/overlay/lookup`, service `ls_opns`, query
  `{ "type": "spender", "outpoints": ["<txid>.<vout>"] }` → the transaction
  that spent the outpoint, with its proof once the overlay holds it.

The route's path and member names are pending review on the OpNS side.
