# NovaSettlementRegistry

On-chain audit log for Nova Burst match settlements (HSK Chain Horizon, Track 2: agent payments).

## What it is

Our off-chain settlement agent pays out each match in USDC through **HSP (HashKey Settlement
Platform)** on a payment chain (Ethereum Sepolia, chain id `11155111`). After the payments land,
the agent calls `recordSettlement` on this contract (deployed on HSK Chain) to write an
append-only record: match id, winner, hash of the canonical JSON settlement plan, pot, loser
bonus, item spend, payment chain id and payment count. The HSP payment tx hashes are emitted in
the `MatchSettled` event only (not stored) to save gas.

- Only allowed `settlers` can record; the `owner` manages settlers via `setSettler`.
- Each `matchId` can be recorded once (`AlreadyRecorded`); a zero id reverts (`ZeroMatchId`).
- `settledAt` is always set by the contract to `block.timestamp`.

## Why it holds no funds

Money moves on the payment chain through HSP, not here. This contract has no payable functions,
no token transfers and no withdrawal path, so there is nothing to steal or lock. Its only job is a
tamper-evident, publicly verifiable receipt that anyone can cross-check against the payment
chain (`settlementHash` + the tx hashes in the event).

## Build and test

```bash
cd contracts
forge install foundry-rs/forge-std --no-git   # only if lib/ is missing (it is git-ignored)
forge build
forge test -vv
```

After changing the contract, regenerate `../server/registry-abi.ts` from
`out/NovaSettlementRegistry.sol/NovaSettlementRegistry.json`.

## Deploy

The deployer key comes from `SETTLEMENT_AGENT_KEY`; the deployer becomes both `owner` and the
initial settler. Foundry only auto-loads `contracts/.env`, so export the repo-root `.env` first:

```bash
cd contracts
set -a; source ../.env; set +a

# HSK testnet (chain 133)
forge script script/Deploy.s.sol --rpc-url https://testnet.hsk.xyz --broadcast --chain-id 133

# HSK mainnet (chain 177)
forge script script/Deploy.s.sol --rpc-url https://mainnet.hsk.xyz --broadcast --chain-id 177
```

If the RPC rejects EIP-1559 transactions, append `--legacy`. Drop `--broadcast` for a dry run.

---

# NovaMandate

One-signature USDC spending mandate for Nova Burst, deployed on **Ethereum Sepolia** against Circle
USDC (`0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`, EIP-2612).

## Flow

1. The player signs ONE gasless EIP-2612 `permit` (spender = NovaMandate, value = budget,
   deadline = mandate expiry). Anyone relays it via `openMandate(owner, budget, deadline, v, r, s)`.
2. The settler registers each match roster with `registerMatch(matchId, participants)`.
3. Mid-match the settler calls `pull(owner, to, amount, matchId, paymentId)`; no wallet pop-ups.
4. The player can exit any time with `revoke()` or a zero-value permit via `revokeWithPermit`.

## Trust model

The settler decides match outcomes (who wins a bonus) and registers rosters, but the contract
enforces that it can never:

- pull more than the signed budget (`spent + amount <= budget`), after `expiry`, or after revoke;
- send funds anywhere except `escrow`, `treasury`, or a registered participant of the same match
  (never back to the payer, and the payer must be in that match);
- reuse a `paymentId` (replay guard).

If the permit is front-run (submitted to USDC directly), `openMandate` still succeeds: it
re-verifies the owner's signature for the consumed nonce and checks the allowance. Each permit
signature can open a mandate only once, so a leftover allowance can never revive an expired or
revoked mandate.

## Deploy

`SETTLEMENT_AGENT_KEY` becomes admin, settler and escrow; the treasury is the address of
`TREASURY_AGENT_KEY`. From the repo root:

```bash
npm run mandate:deploy   # Sepolia; uses SEPOLIA_RPC or the publicnode default
```

After changing the contract, regenerate `../server/mandate-abi.ts` from
`out/NovaMandate.sol/NovaMandate.json`.
