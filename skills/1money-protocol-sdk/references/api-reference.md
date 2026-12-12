# API reference — read endpoints & response shapes

Every **read** method below (and every `legacyV1.*` write) returns the SDK
promise wrapper (see `client-and-errors.md`) — the value handed to
`.success(cb)` / resolved by `await` is the **decoded response body
directly**, exactly the shapes shown here. The native v2 **write** methods
listed under [Write endpoints (index)](#write-endpoints-index) are plain
`async` functions and return a native `Promise` instead — `await` them in a
`try/catch`, they have no `.success()`/`.error()`.

All addresses, hashes, and large numbers are hex/decimal **strings**. `U256`
amounts are decimal strings (base units); `B256`/address values are `0x…` hex.

## Table of contents
- [Client construction](#client-construction)
- [chain](#chain)
- [accounts](#accounts)
- [tokens (read)](#tokens-read)
- [transactions (read)](#transactions-read)
- [checkpoints](#checkpoints)
- [status](#status)
- [Write endpoints (index)](#write-endpoints-index)
- [Constants](#constants)

## Client construction

```typescript
import { api } from '@1money/protocol-ts-sdk';

const client = api(options?: {
  network?: 'testnet' | 'mainnet' | 'local'; // default 'mainnet'
  timeout?: number;                           // ms, default 10000
});
// → { accounts, checkpoints, tokens, transactions, chain, status }
```

**Reads stay on `/v1`.** Every read method below (and every method in this
file except the `status` endpoints, which sit outside any `/v1`/`/v2` prefix)
hits the node's `/v1` REST surface regardless of whether native writes are on
v1, v2, or both. `/v2` is a **write-only** surface — there is no `/v2` read
endpoint to switch to. See `references/transactions.md` for the write side.

Base URLs by network: mainnet `https://api.mainnet.1money.network`, testnet
`https://api.testnet.1money.network`, local `http://localhost:18555`.

## chain

```typescript
client.chain.getChainId() // → { chain_id: number }
```

## accounts

```typescript
client.accounts.getNonce(address: string)
// → { nonce: number }                  next nonce to use for this sender

client.accounts.getBbNonce(address: string)
// → { bbnonce: number }

client.accounts.getTokenAccount(address: string, token: string)
// → { balance: string /* U256 base units */, nonce: number }
```

`getTokenAccount` is how you read a wallet's balance of a specific token. To
compute the associated token-account address offline, use `deriveTokenAddress`
(see `client-and-errors.md` → Utilities).

## tokens (read)

```typescript
client.tokens.getTokenMetadata(token: string) // → MintInfo
```

`MintInfo` (token-wide config and authorities):

```typescript
interface MintInfo {
  symbol: string;
  master_authority: string;
  master_mint_burn_authority: string;
  mint_burn_authorities: { minter: string; allowance: string }[];
  pause_authorities: string[];
  list_authorities: string[];
  black_list: string[];
  white_list: string[];
  metadata_update_authorities: string[];
  bridge_mint_authorities: string[];
  supply: string;          // U256 base units
  decimals: number;
  is_paused: boolean;
  is_private: boolean;
  clawback_enabled: boolean;
  meta: {
    name: string;
    uri: string;
    additional_metadata: { key: string; value: string }[];
  };
}
```

## transactions (read)

```typescript
client.transactions.getByHash(hash: string)          // → Transaction
client.transactions.getReceiptByHash(hash: string)   // → TransactionReceipt
client.transactions.getFinalizedByHash(hash: string) // → FinalizedTransactionReceipt
client.transactions.getStatusByHash(hash: string)    // → { hash, status, checkpoint_number? }
client.transactions.estimateFee(from, to, value, token) // → { fee: string; plan?: string }
client.transactions.estimateBatchPaymentFee({
  from, token, operations,
}) // → { fee: string; plan?: string }
```

`estimateFee(from: string, to: string, value: string, token: string)` — note the
argument order is **from, to, value, token** (value before to in the URL, but the
function signature is from/to/value/token).

`estimateBatchPaymentFee(request)` is an unsigned promise-wrapper request to
`POST /v1/transactions/batch_payment/estimate_fee` with exactly:

```typescript
interface BatchFeeEstimateRequest {
  from: string;
  token: string;
  operations: Array<{ recipient: string; amount: string }>;
}
```

It returns the shared `EstimateFee` shape `{ fee: string; plan?: string }`.
`plan` is optional for both this method and the existing `estimateFee()` method;
it is not a Batch Payment-only response type. Both estimators are point-in-time
quotes, not signed fee caps or admission guarantees.

`getStatusByHash` reads `GET /v1/transactions/status/by_hash`. `status` is
`'pending' | 'finalized' | 'certified_pending_checkpoint' | 'checkpointed'`;
the last three report a certificate, which is final. A 404 does not prove the
transaction never existed. Read it through `authorityOperationState` or
`laneClawbackFate` (see the [token authority model](transactions.md#token-authority-model-settled-envelope-and-lane-clawback)).
Both helpers throw `AuthorityReadError` when a receipt or status lookup receives 404 headers and the body read fails.

`TransactionReceipt`:

```typescript
interface TransactionReceipt {
  success: boolean;            // did the tx succeed on-chain
  transaction_hash: string;
  transaction_index?: number;
  fee_used: string;            // decimal string; preserves full precision
  from: string;
  checkpoint_hash?: string;
  checkpoint_number?: number;
  recipient?: string | null;   // replaces the former `to` field
  token_address?: string | null;
  success_info?: {
    sender: string;
    receiver: string;
    is_private: boolean;
    message: string;
    bridge_info: {
      bbnonce: number;
      destination_chain_id: number;
      destination_address: string;
      bridge_param: string;
    } | null;
  };
  batch_info?: {
    batch_id: string | null;
    operations_hash: string | null;
    operations_count: number;
    total_amount: string;
    failure: {
      failed_operation_index: number;
      reason: string;
    } | null;
  };
  execution_events?: Array<
    | {
        event_type: 'BatchStarted' | 'BatchCompleted';
        batch_id: string | null;
        operations_count: number;
        total_amount: string;
        operations_hash: string | null;
      }
    | {
        event_type: 'PaymentExecuted';
        operation_index: number;
        recipient: string;
        amount: string;
      }
    | { event_type: 'SoftFail'; reason: SoftFailReason }   // failed at its checkpoint
    | { event_type: 'NoOp'; target: string | null }        // success that changed only the nonce
  >;
  warnings?: Array<{ type: 'no_op_revoke'; target: string }>; // show to the user
}
// FinalizedTransactionReceipt extends it with:
//   epoch: number; counter_signatures: { r; s; v }[]
```

`FinalizedTransactionReceipt` inherits every common receipt field above, so
callers of finalized reads must migrate `fee_used` from number to string and
`to` to `recipient` too. On a Batch Payment receipt,
`success_info.receiver` is the zero-address sentinel because there is no
singular recipient. Use `PaymentExecuted` entries in `execution_events` for
actual recipient addresses and amounts. `batch_info.failure` is currently
`null` in production-shaped responses and is not a terminal-failure signal. `execution_events` and `warnings` are
omitted when empty; tolerate an `event_type` you do not know.

`Transaction` is a **discriminated union** keyed by `transaction_type`
(`'TokenCreate' | 'TokenTransfer' | 'TokenMint' | 'TokenGrantAuthority' |
'BatchPayment' | 'TokenRevokeAuthority' | 'TokenBlacklistAccount' |
'TokenWhitelistAccount' |
'TokenBridgeAndMint' | 'TokenBurn' | 'TokenBurnAndBridge' | 'TokenClawback' |
'TokenCloseAccount' | 'TokenPause' | 'TokenUnpause' | 'TokenUpdateMetadata' |
'CreateMultiSig' | 'TokenAuthorityOperation' | 'TokenLaneClawback' | 'Raw'`).
A lane clawback also has `lane` (the holder), and its `nonce` is the holder's. All variants share `hash`, `chain_id`, `from`, `nonce`, `signature`,
plus optional `checkpoint_*`/`transaction_index` and an optional `memo` (present
only for V2/memo-bearing txs); each carries a `data` object specific to its type.
Narrow on `transaction_type` before reading `data`.

For `transaction_type: 'BatchPayment'`, `data` has the independently modeled
read shape `{ token, operations, operations_hash, batch_id, created_at }`; its
`operations` response entries are deliberately independent from write-side
`PaymentOperation` even though both currently serialize as recipient/amount.
It intentionally does not contain the removed `max_fee` field. The SDK exposes
only canonical v2 Batch Payment submission; use the estimator above followed by
the `TransactionBuilder.batchPayment` lifecycle in `transactions.md`.

## checkpoints

(1Money's term for blocks.)

```typescript
client.checkpoints.getNumber()                    // → { number: number }
client.checkpoints.getByHash(hash, full = false)  // → Checkpoint
client.checkpoints.getByNumber(number, full = false) // number: number | string → Checkpoint
client.checkpoints.getReceiptsByNumber(number: number | string) // → TransactionReceipt[]
```

`full` controls whether `transactions` comes back as full `Transaction[]`
(`true`) or just an array of hashes (`false`, default).

```typescript
interface Checkpoint {
  hash: string; parent_hash: string;
  state_root: string; transactions_root: string; receipts_root: string;
  number: number; timestamp: number;
  size?: number;
  transactions: Transaction[] | string[]; // hashes unless full=true
}
```

## status

Operational status endpoints. Not under the `/v1` (or `/v2`) prefix at all.

```typescript
client.status.getNativeWriteStatus()
// → GET /api/status
// → {
//     native_write_mode: 'v1_only' | 'dual' | 'v2_only';
//     read_only: boolean;              // true on an archive/read-only profile
//     activation_source: 'not_activated' | 'capability_full' | 'binary_release';
//     dual_activated_at_secs: number | null;
//     native_domain_separated_transactions: {
//       support_count: number; required_count: number; full_support: boolean;
//     };
//     envelope_mode?: 'upgrade_gap' | 'settled' | null; // missing on an older release
//   }

client.status.getEnvelopeMode()
// → GET /api/status, read as an EnvelopeMode. Never throws for a node answer.

client.status.getHealth()
// → GET /api/health — plain-text body (e.g. "UP"), not JSON.
```

Check `getNativeWriteStatus()` before switching between the v2 and `legacyV1`
surfaces — never probe by submitting under the other scheme, because a retry
under a different signing scheme is a *new* signed transaction, not a retry
of the same one, and can create a second transaction on the same nonce. The
capability counts are a recent observation, not an instantaneous one: a
validator that stops broadcasting can still be counted for roughly 150
seconds.

Read `envelope_mode` only through `getEnvelopeMode()` / `readEnvelopeMode()`:
a missing or null `envelope_mode`, an HTTP error or no answer reads as the
legacy envelopes, and a value this SDK does not know reads as `unrecognized`
(send nothing of the class; upgrade the SDK) (see the [token authority model](transactions.md#token-authority-model-settled-envelope-and-lane-clawback)).
`/api/status` is outside the partner API, and a gateway can hide it. The mode
then reads as legacy (`status_answered`), so name the envelope yourself once
the node is `settled`.

## Write endpoints (index)

These take an **`AuthorizedTxV2`** built via `TransactionBuilder.<op>(...)
.authorize(sig)` — see `transactions.md`. All sixteen native v2 operations,
listed here only so you pick the right one:

```typescript
client.transactions.payment(authorized)        // POST /v2/transactions/payment        → { hash }
client.transactions.batchPayment(authorized)   // POST /v2/transactions/batch_payment   → { hash }
client.tokens.issueToken(authorized)           // POST /v2/tokens/issue                 → { hash, token }
client.tokens.mintToken(authorized)            // POST /v2/tokens/mint                  → { hash }
client.tokens.burnToken(authorized)            // POST /v2/tokens/burn                  → { hash }
client.tokens.grantAuthority(authorized)       // POST /v2/tokens/grant_authority       → { hash }
client.tokens.manageBlacklist(authorized)      // POST /v2/tokens/manage_blacklist      → { hash }
client.tokens.manageWhitelist(authorized)      // POST /v2/tokens/manage_whitelist      → { hash }
client.tokens.pauseToken(authorized)           // POST /v2/tokens/pause                 → { hash }
client.tokens.updateMetadata(authorized)       // POST /v2/tokens/update_metadata       → { hash }
client.tokens.bridgeAndMint(authorized)        // POST /v2/tokens/bridge_and_mint       → { hash }
client.tokens.burnAndBridge(authorized)        // POST /v2/tokens/burn_and_bridge       → { hash }
client.tokens.clawbackToken(authorized)        // POST /v2/tokens/clawback              → { hash }
client.accounts.createMultisig(authorized)     // POST /v2/accounts/multisig            → { hash }
client.tokens.authorityOperation(authorized)   // POST /v2/tokens/authority_operation   → { hash }
client.tokens.laneClawback(authorized)         // POST /v2/tokens/lane_clawback         → { hash }
```

Each of the above (except `batchPayment`, `createMultisig`,
`authorityOperation` and `laneClawback`, which are v2-only) has a `legacyV1` counterpart that takes the old signed-payload shape
directly and posts to the matching `/v1` path, e.g.
`client.transactions.legacyV1.payment(payload)` →
`POST /v1/transactions/payment`, `client.tokens.legacyV1.manageBlacklist(payload)`
→ `POST /v1/tokens/manage_blacklist`. `accounts` has no `legacyV1` namespace.

`POST /v1/transactions/raw` — the endpoint legacy clients used for
account-type operations like multisig creation — is **retired**: it returns
410 on every node. There is no v1 replacement; use `accounts.createMultisig`.

## Constants

The chain ids are defined internally as `CHAIN_IDS` (mainnet `21210`, testnet
`1212101`, local `1212101`) but are **not re-exported** from any public entry
point (`.`, `/api`, `/client`, `/utils`). Don't try to import them — fetch the
live value at runtime:

```typescript
const { chain_id } = await client.chain.getChainId();
```

If you genuinely need a hardcoded id for an offline/test path, define your own
constant rather than relying on an unexported one.

### Submit nonce evidence

All submit errors expose `nonceUsed`. A value of `true` means a response to the
call confirms that an earlier transaction, possibly this one, used the nonce.
Never sign again at this nonce; look up this hash first. A value of `false`
means there is no such evidence. Settle errors also set the flag for
`endReason: 'nonce_used'` and retain it on a later abort. See the
[error contracts](client-and-errors.md) for details.
