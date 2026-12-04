# Nova Burst

<div align="center">

<img src="docs/brand/nova-burst-icon-512.png" alt="Nova Burst logo" width="120" />

<img src="docs/images/gameplay.gif" alt="Nova Burst gameplay: players and AI agents buy items with USDC while the payment feed updates" width="720" />

A space bomb-arena where players and AI agents pay each other in USDC during the match.
Every stake, item, coin and bonus follows the HSP payment flow, and every match settlement is recorded on-chain.

[![Three.js](https://img.shields.io/badge/Three.js-0.170-black?logo=three.js&logoColor=white)](https://threejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![viem](https://img.shields.io/badge/viem-2.21-FFC517)](https://viem.sh/)
[![Solidity](https://img.shields.io/badge/Solidity-0.8.24-363636?logo=solidity&logoColor=white)](https://soliditylang.org/)
[![Foundry](https://img.shields.io/badge/Foundry-34_tests-DE4B2F)](https://book.getfoundry.sh/)

[![CI](https://github.com/orth0gonal/nova-burst/actions/workflows/ci.yml/badge.svg)](https://github.com/orth0gonal/nova-burst/actions/workflows/ci.yml)
[![Play online](https://img.shields.io/badge/Play_online-nova--burst--xi.vercel.app-000000?logo=vercel&logoColor=white)](https://nova-burst-xi.vercel.app/)
[![Demo video](https://img.shields.io/badge/Demo_video-YouTube-FF0000?logo=youtube&logoColor=white)](https://youtu.be/U3ZMQk9iHcY)
[![Hackathon](https://img.shields.io/badge/HSK_Chain_Horizon_Hackathon-Track_2:_HSP-F58220)](https://dorahacks.io/hackathon/hskchainseoul/detail)
[![Payments](https://img.shields.io/badge/Payments-Sepolia_USDC-2775CA)](https://sepolia.etherscan.io/address/0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238)
[![Settlement record](https://img.shields.io/badge/Settlement_record-Sepolia-627EEA)](https://sepolia.etherscan.io/address/0x75B251A8D3D4276dd2C19b903Fafc0a6c401B1c6)
[![Mainnet target](https://img.shields.io/badge/Mainnet_target-HashKey_Chain-5B3FD6)](https://hskchain.net/)

### Deployed contracts and agents

<!-- deployments:start -->
| Contract / agent | Network | Address |
|---|---|---|
| NovaMandate | sepolia (11155111) | [`0x8f0b139b9e0D1ACCA40450E3817757Dc3792A4DF`](https://sepolia.etherscan.io/address/0x8f0b139b9e0d1acca40450e3817757dc3792a4df) |
| NovaSettlementRegistry | sepolia (11155111) | [`0x75B251A8D3D4276dd2C19b903Fafc0a6c401B1c6`](https://sepolia.etherscan.io/address/0x75b251a8d3d4276dd2c19b903fafc0a6c401b1c6) |
| NovaMandate (HSK testnet) | hashkey-testnet (133) | [`0xe51b3a174761CEe4E05d0692e0676c7377Ae9564`](https://testnet-explorer.hskchain.net/address/0xe51b3a174761cee4e05d0692e0676c7377ae9564) |
| NovaSettlementRegistry (HSK testnet) | hashkey-testnet (133) | [`0x081318a25da54B0Ccd1E4Ad142312bE67F3aEB70`](https://testnet-explorer.hskchain.net/address/0x081318a25da54b0ccd1e4ad142312be67f3aeb70) |
| Settlement / escrow agent | Sepolia | `0x6c36Cd2b24c186Ddf2B2b96451e6ABb8bB053E3d` |
| Treasury agent | Sepolia | `0x6f543c0b514d170f7474b724A9AfdBA6FbceCc20` |
| Bot agent α | Sepolia | `0x54c834B5C29a3f20083aa7064F3e87bE7bd636D2` |
| Bot agent β | Sepolia | `0x07651D9BE727445B772F5b704624ca0bC126A91a` |
| Bot agent γ | Sepolia | `0x5cCeA06a8740b48Be6f3B3f7bcCE46d1135b1003` |
| Player 1 (test wallet) | Sepolia | `0x7eEa3930C2Ed8f3D43Cd20cE029bbC9fDe307982` |
<!-- deployments:end -->

Addresses come from [`deployments.json`](deployments.json), which `npm run addresses:sync` regenerates after every deploy.

</div>

Team Nova Burst, HSK Chain Horizon Hackathon Seoul, Track 2: Agent Payments & A2A Settlement (HSP).

## About

Players drop stars, chain star bursts and trap rivals in stasis bubbles. The last one standing wins. Around that game runs a payment loop between a human player and three AI agents:

1. Before the match, the player connects OKX Wallet and signs one spending mandate, for example "up to 5 USDC for 2 hours".
2. At the start, every player pays a stake into escrow.
3. During the match, players buy items with USDC micropayments and pick up USDC coins. The AI agents decide on their own when to buy.
4. At the end, the winner takes all stakes plus a bonus of twice the total item spend. The losers pay the bonus straight to the winner.
5. The settlement plan and the hash of every payment are written to a registry contract on the same chain.

Each transfer follows the HSP flow. The receiving agent issues a Cart Mandate with its payment terms, the paying agent authorizes the payment, the settlement agent checks it, and the USDC moves on-chain. Until HSP gateway credentials arrive, our settlement agent does the checking and execution; see [HSP integration status](#hsp-integration-status).

## Networks

During the hackathon everything runs on Ethereum Sepolia: USDC payments, the `NovaMandate` contract and the `NovaSettlementRegistry`. This follows the organizers' testnet guide, which points teams to Circle's official test USDC on Sepolia and allows contract deployment there for the hackathon. Keeping payments, mandates and settlement records on one chain means every record can be checked against its payments on the same explorer.

After the hackathon the plan is to migrate all three to HashKey Chain mainnet (chain 177) with HashKey Chain USDC. The payment network is a setting (`PAYMENT_CHAIN`), and the contracts deploy unchanged. Both contracts are already deployed on HashKey Chain testnet against its HSP-listed USDC (`0x8FE3...53c6`) as a migration check; the two "(HSK testnet)" rows in the table above. `npm run mandate:deploy:hsk` and `npm run registry:deploy:hsk` redeploy them.

## Why a game

Agent payments are frequent, small and conditional, and they happen between parties that do not trust each other. A competitive match produces exactly these payments. In Nova Burst you can watch AI agents decide to spend, see each payment move through its HSP states, and open every transfer on a block explorer.

## Play it

Play in the browser at **https://nova-burst-xi.vercel.app/**. The offline mock rail works right away. For on-chain mode with real Sepolia USDC, run the settlement agent locally (`npm run server`, see [Run it](#run-it)) and the hosted game connects to it.

## Demo video

[![Nova Burst demo video](https://img.youtube.com/vi/U3ZMQk9iHcY/maxresdefault.jpg)](https://youtu.be/U3ZMQk9iHcY)

One minute, recorded on Sepolia with OKX Wallet: one mandate signature, a match against two AI agents with no wallet pop-ups, the settlement report, and both the registry record and a mandate pull opened on Etherscan.

## Screenshots

| Title and wallet | Spending mandate |
|---|---|
| <img src="docs/images/title.png" alt="Title screen" /> | <img src="docs/images/wallet-mandate.png" alt="Connected OKX wallet with an active spending mandate" /> |
| **Character select** | **Bright map: Solaris Dock** |
| <img src="docs/images/setup.png" alt="Character and stake setup" /> | <img src="docs/images/gameplay-solaris.png" alt="Gameplay on the Solaris Dock map" /> |
| **Match with live payment feed** | **Settlement report with on-chain proof** |
| <img src="docs/images/gameplay.png" alt="Match HUD, shop and A2A payment feed" /> | <img src="docs/images/result-onchain.png" alt="Result screen with match P&L, 12 HSP payments and the registry record" /> |

## How the money moves in one match

| Moment | Money flow | Who pays | HSP objects |
|---|---|---|---|
| Match start | each player → escrow agent: stake | player's payment agent (under the mandate) or bot agent | Cart Mandate with `pay_to` = escrow, then a mandate pull or an EIP-3009 Payment Mandate |
| Shop | player → treasury agent: 0.10 to 0.50 USDC per item | player's payment agent, no wallet pop-up | one Cart Mandate per item |
| Coin pickup | treasury → player: 0.05 USDC | treasury agent | same |
| Match end, pot | escrow → winner: all stakes | escrow agent, limited to stakes this match deposited on-chain | same |
| Match end, A2A bonus | each loser → winner: 2 × total item spend, split equally | the loser's own agent, against the winner's payment terms | same |
| Proof | plan hash and payment tx hashes → NovaSettlementRegistry (Sepolia) | settlement agent | `MatchSettled` event |

The settlement rule is a pure function in `src/payment/settlement.ts`. **The winner receives the sum of all stakes plus 2 × the total item spend, and the losers pay the bonus.** A draw refunds the stakes. A loser is never charged more than its balance; the shortfall is recorded instead. Each player's match P&L equals the change in its wallet balance, and `tests/settlement.test.ts` checks this against the live match below.

## Agents

- **Bot agents α, β and γ.** Server-held wallets that decide when to buy: an upgrade when they can afford it, an escape pin when trapped (Hard bots buy one 95% of the time). A SpendGuard-style policy, modelled on `@hsp/mcp`, caps each payment and each match and allows only this match's participants, escrow and treasury as recipients.
- **Player and payment agent.** The player connects OKX Wallet with Connect Wallet (top right) and signs one gasless EIP-2612 permit for the `NovaMandate` contract. After that the payment agent pays stakes, items and bonuses without pop-ups. `NovaMandate` checks on-chain that each pull stays within the budget, happens before the expiry, and goes only to escrow, treasury or a registered match participant. Unused budget stays in the wallet, winnings go straight to it, and a second gasless signature revokes the mandate. The mandate plays the role of the intent mandate in HSP's agent payment model: the user signs the spending terms once and the agent pays within them. The game also keeps the per-payment path, where the wallet signs an EIP-3009 Payment Mandate for each payment (used when `MANDATE_ADDRESS` is empty); that path is the one the HSP gateway executes. The game creates and stores no keys. The same button switches the wallet to the payment network and opens the test USDC faucet.
- **Escrow and settlement agent.** Receives stakes, pays out the pot, relays payments and writes the settlement record. It starts a match only after every stake is mined.
- **Treasury agent.** Receives item payments and pays small, capped coin rewards.

## Architecture

```mermaid
sequenceDiagram
    participant W as Player OKX Wallet
    participant S as Settlement agent<br/>(server/, HSP merchant "Nova Burst")
    participant G as HSP Gateway (QA)
    participant M as NovaMandate (Sepolia)
    participant C as Sepolia USDC
    participant R as NovaSettlementRegistry<br/>(Sepolia)
    W->>S: once: EIP-2612 permit (budget, expiry)
    S->>M: openMandate(permit)
    Note over S: match start: registerMatch(participants), wait for the block
    S->>S: per payment: Cart Mandate (pay_to = receiver)<br/>ES256K merchant_authorization over cart_hash
    S-->>G: POST /api/v1/merchant/orders (HMAC), when credentials are set
    alt player payment
        S->>M: pull(owner, to, amount, matchId, paymentId)
        M->>C: transferFrom within budget, expiry and allowlist
    else bot agent payment
        S->>S: bot signs EIP-3009 Payment Mandate, SpendGuard check
        S->>C: transferWithAuthorization (gasless for the bot)
    end
    C-->>S: receipt: payment-included, then payment-safe
    Note over S: match end: computeSettlement()
    S->>R: recordSettlement(plan hash, pot, bonus, item spend, tx hashes)
```

| Path | Contents |
|---|---|
| `src/game/` | deterministic simulation, AI bots (danger map, BFS, difficulty profiles, shopping decisions), match loop |
| `src/payment/settlement.ts` | settlement rule, pure and tested |
| `src/payment/match-economy.ts` | per-match payments: stakes, items, rewards, settlement, registry record |
| `src/payment/chain-wallets.ts` | on-chain rail: mandate pulls for players, EIP-3009 for agents, live status polling |
| `server/hsp/` | Cart Mandate builder, canonical JSON, ES256K merchant JWT, HMAC-SHA256 merchant API client |
| `server/payments.ts` | payment engine: terms, verification, relay, HSP state machine, SpendGuard, escrow limits |
| `server/mandate.ts` · `contracts/src/NovaMandate.sol` | one-signature spending mandates (25 Foundry tests) |
| `server/registry.ts` · `contracts/src/NovaSettlementRegistry.sol` | append-only settlement record that holds no funds (9 Foundry tests) |

In-game payment states follow the HSP gateway state machine: `payment-required`, `submitted`, `verified`, `processing`, `included`, `safe`, then `finalized` or `failed`.

## HSP integration status

| Part | Status |
|---|---|
| Cart Mandate per the HSP merchant spec (x402 v2 method data, `pay_to`, totals, RFC 3339 expiry) | implemented and tested |
| `merchant_authorization` ES256K JWT (`aud=HashkeyMerchant`, `cart_hash` over canonical JSON) | implemented; tests verify the signature |
| HMAC-SHA256 request signing (`X-App-Key`, `X-Signature`, `X-Timestamp`, `X-Nonce`) and `POST /merchant/orders` | implemented; live calls need gateway credentials |
| Player spending mandate (EIP-2612 permit for `NovaMandate`: budget, expiry, match allowlist, replay guard) | signed once in OKX Wallet with `eth_signTypedData_v4`; each payment is a Cart Mandate plus an on-chain `pull` |
| Agent Payment Mandate (EIP-712 `TransferWithAuthorization` on EIP-3009 USDC, the x402 "exact" scheme HSP uses) | bot, escrow and treasury agents sign it under SpendGuard limits |
| Execution | agent relay: the settlement agent submits pulls and authorizations, so payers need no gas |
| HSP gateway order registration | runs once `HSP_APP_KEY` and `HSP_APP_SECRET` are set. On `main` our merchant credentials had not arrived at submission time. The `hsp-gateway` branch pays through HSP's Agentic Payment MCP instead (see below) |

### HSP execution (`hsp-gateway` branch)

On this branch HSP executes every signed payment instead of our relay. The default path is HashKey's **HSP Agentic Payment** MCP server (`mcp-qa.hashkeymerchant.com`). It signs the Cart Mandate for the team named in `merchant_name` ("Nova Burst"), so no merchant app key is needed. For each payment the settlement agent:

1. calls `create_order` with the receiver as `pay_to` (escrow, treasury, or a player or agent of the match, never any other address);
2. calls `prepare_payment` for the payer, which locks a five-minute quote and returns the EIP-3009 `TransferWithAuthorization` to sign. The agent checks that payer, payee and amount match the order and that the fee is under 0.10 USDC;
3. has the payer sign that message: bots, escrow and treasury with server-held keys, Player 1 in OKX Wallet for stakes and bonuses. Mid-match items stay on the spending mandate so play has no pop-ups;
4. passes the signature to `finalize_payment` and `submit_payment`. HSP builds the AP2 payment mandate and broadcasts the transfer;
5. follows `query_payment` until `payment-safe`.

Private keys never leave the agent; only signatures go to HSP.

#### Live run on Sepolia (2026-12-04)

| Payment | Flow | USDC | Sepolia tx | HSP state |
|---|---|---|---|---|
| Stake | Agent α → escrow | 0.05 | [`0xfd2e1cce...`](https://sepolia.etherscan.io/tx/0xfd2e1ccefbe5b516e2bec9be92a2a8e84b89509e5234b61e977606a1a06d030d) | payment-safe |
| Stake | Agent β → escrow | 0.05 | [`0x06f3c3f8...`](https://sepolia.etherscan.io/tx/0x06f3c3f81514fdc4b8a59806780819cbf1ebed91fd5962cf4da8712fec53e81b) | payment-safe |
| Item | Agent α → treasury | 0.01 | [`0x6abe1042...`](https://sepolia.etherscan.io/tx/0x6abe1042ec81bdf23deb6288ebcdaccc98bd14015a0be2e14253be9635c96cee) | payment-safe |
| Stake | Player 1 → escrow (wallet signature) | 0.05 | [`0x97f2aafd...`](https://sepolia.etherscan.io/tx/0x97f2aafd4df245684107d682dcdb535bd7991df55f6ec16810292cae79207724) | payment-safe |
| Pot payout | escrow → Player 1 | 0.15 | [`0x65b8e5c0...`](https://sepolia.etherscan.io/tx/0x65b8e5c033c8972957a439e5e1c4624c95a9034d4d56dafed7666a62fc46ccc0) | payment-safe |

HSP added a network fee of about 0.0001 USDC per payment (for example 50098 raw for a 0.05 stake), paid by the payer. All four stakes were in a block 47 seconds after the first order; `payment-safe` took about three more minutes.

`HSP_EXECUTION` selects the executor: `mcp` (default when no app key is set), `gateway` (direct merchant API with `HSP_APP_KEY` and `HSP_APP_SECRET`, using the format of the official HashKey Checkout), or `relay`. `npm run hsp:mock` starts a local stand-in for the direct gateway on a Sepolia fork. `npx tsx server/scripts/hsp-mcp-probe.ts` creates one 0.01 USDC order and prints the prepared data; `--submit` also pays it.

## Live testnet match (2026-12-02)

The match in the demo video, on Sepolia USDC, recorded in the Sepolia registry by [this `recordSettlement` transaction](https://sepolia.etherscan.io/tx/0xfdefe347e2b4452e90b4a2c5674e73b612d9393db7371f724a218bb4d25bcefd). Agent β won against Player 1 and Agent α. The pot was 3.00 USDC and the bonus 1.10 (2 × 0.55 of item spend), over 12 payments. Player 1 signed one 5 USDC mandate in OKX Wallet before the match; its five payments during the match (stake, three items, bonus share) were pulled under that mandate with no wallet pop-up.

Player 1's wallet went from 26.916666 to 24.866666 USDC, a change of −2.05. That equals its P&L: −1 stake − 0.55 items − 0.55 bonus share + 0.05 coin. The mandate shows 2.90 of 5.00 left (5 − 1 − 0.55 − 0.55).

| Purpose | Flow | USDC | Sepolia tx |
|---|---|---|---|
| Stake | Player 1 → escrow (mandate pull) | 1.00 | [`0x5cf49516...`](https://sepolia.etherscan.io/tx/0x5cf49516a0ec1973d86b1f16dbab53db8893afecbb6aea591594b918b903a0b5) |
| Stake | Agent α → escrow | 1.00 | [`0x62b4b6c2...`](https://sepolia.etherscan.io/tx/0x62b4b6c2f6e32fc4c76561caa6f8e425fdc91d9bdfe647c478b096e5212a5514) |
| Stake | Agent β → escrow | 1.00 | [`0xdb9c1823...`](https://sepolia.etherscan.io/tx/0xdb9c1823cd9cde289440a4997a88b01d1cbd2df7159b85ae3c3bf61a4fe93ac4) |
| Coin reward | treasury → Agent β | 0.05 | [`0x6198aadb...`](https://sepolia.etherscan.io/tx/0x6198aadb67e166f24fcd5b139a0c3575d560315b3b4f2f24fd89030a20ff6732) |
| Item (Flare Core) | Player 1 → treasury (mandate pull) | 0.10 | [`0xd1da7d71...`](https://sepolia.etherscan.io/tx/0xd1da7d71cfab93d2f72cb31f18d7256e6f89d9379f122016c524ed9280a485bf) |
| Item (Kick Boots) | Player 1 → treasury (mandate pull) | 0.20 | [`0x7ec81fc9...`](https://sepolia.etherscan.io/tx/0x7ec81fc9734c3016590ce94691a14c22d5fcd7ef5dab3cfb578e1bd53d4c5dee) |
| Coin reward | treasury → Player 1 | 0.05 | [`0xf9cebc12...`](https://sepolia.etherscan.io/tx/0xf9cebc1291069221053e4122f28f1cd270142c9073019ab01f0dbb6639f154eb) |
| Coin reward | treasury → Agent α | 0.05 | [`0xd95ca129...`](https://sepolia.etherscan.io/tx/0xd95ca1299ce06a57676b57427451aa50b8ce7789a321a3d4e2717a9bb02abbdc) |
| Item (Escape Pin) | Player 1 → treasury (mandate pull) | 0.25 | [`0xba62aef4...`](https://sepolia.etherscan.io/tx/0xba62aef4b9c5f00fdd7693c55ff640852fa3e49f4f3d75bfdfe07d2c658095de) |
| Pot payout | escrow → Agent β (winner) | 3.00 | [`0x7501aa87...`](https://sepolia.etherscan.io/tx/0x7501aa87504dbd84ff4aea3a816705be1259866357417da430c282572558fdd9) |
| A2A bonus | Player 1 → Agent β (mandate pull) | 0.55 | [`0x74e24b25...`](https://sepolia.etherscan.io/tx/0x74e24b25eb5d20808869335344a2ebbfff1c953457b91c8ff1175cc6caeca518) |
| A2A bonus | Agent α → Agent β | 0.55 | [`0x16c5c7aa...`](https://sepolia.etherscan.io/tx/0x16c5c7aafbb1d6d98cd06d2929488f27bc8bdbf676702132a1695fe5221ea44d) |

An earlier live match (Player 1 won, 13 payments) is recorded in the first registry on HashKey Chain testnet: [`recordSettlement` tx](https://testnet-explorer.hskchain.net/tx/0x0e7bb1087fcc5ec2aceeb1558d04f6076f94dc53847043f0d431b09ace164f81).

Before going live we ran full matches on local forks of Sepolia (with the real Circle USDC contract). One fork match made 6 HSP payments that all reached `payment-safe`; balances matched to the micro-unit, and the registry stored one `MatchSettled` record with all 6 hashes. A second fork run with 12-second blocks, Sepolia's block time, confirmed that a match starts only after every stake is mined.

## Run it

```bash
npm install
npm run dev                      # game at http://localhost:5173, runs offline on the mock rail
```

On-chain mode reads `.env` in the project root. Use fresh testnet keys only, for example from `cast wallet new`.

| Variable | Purpose |
|---|---|
| `SETTLEMENT_AGENT_KEY` | escrow, relayer and registry settler; needs Sepolia ETH for gas |
| `TREASURY_AGENT_KEY` | receives item payments, pays coin rewards |
| `BOT1_KEY`, `BOT2_KEY`, `BOT3_KEY` | wallets of Agent α, β and γ |
| `PAYMENT_CHAIN` | `sepolia` (default) or `hashkey-testnet` |
| `SEPOLIA_RPC`, `HSK_TESTNET_RPC` | RPC URLs, public endpoints by default; the HashKey Chain one is used only when `PAYMENT_CHAIN=hashkey-testnet` |
| `MANDATE_ADDRESS`, `REGISTRY_ADDRESS` | contract addresses; the deploy scripts fill them in |
| `HSP_GATEWAY_URL`, `HSP_APP_KEY`, `HSP_APP_SECRET`, `HSP_MERCHANT_NAME` | HSP merchant gateway; leave key and secret empty to use the agent relay |
| `HSP_MERCHANT_KEY_PATH` | secp256k1 merchant key (PEM) that signs Cart Mandates, default `.secrets/merchant_private_key.pem` |
| `SERVER_PORT` | settlement agent port, default 8787 |

```bash
openssl ecparam -name secp256k1 -genkey -noout -out .secrets/merchant_private_key.pem
npm run server                   # settlement agent on :8787 (Vite proxies /api)
npm run mandate:deploy           # deploy NovaMandate to Sepolia
npm run registry:deploy          # deploy NovaSettlementRegistry to Sepolia
npm run agents:fund -- 3         # top each bot up to 3 USDC from the settlement agent
```

Both deploy scripts update `deployments.json`, `.env` and the address table at the top of this file.

Funding: send Sepolia ETH (gas for relaying and registry writes) to the settlement agent. Get Sepolia USDC from the [Circle faucet](https://faucet.circle.com) for the settlement agent, which funds the bots, and for your OKX wallet.

In the game, click Connect Wallet (top right). This switches to the on-chain rail and connects OKX Wallet. Use Switch network if asked and Faucet for test USDC. Sign the spending mandate once, then play.

```bash
npm test                         # 28 tests: settlement rule, economy, simulation, AI, HSP mandate, JWT, HMAC, EIP-3009
cd contracts && forge install foundry-rs/forge-std --no-git   # once after cloning
forge test                       # 34 tests: NovaMandate (25) and registry (9)
```

## Deployment and CI

- **Hosting:** the game is a static Vite build on Vercel. After CI passes, the `deploy` job in `.github/workflows/ci.yml` builds and deploys it with the Vercel CLI: production for pushes to `main`, a preview for pull requests. It needs the `VERCEL_TOKEN` secret and the `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` variables. The hosted build runs on the offline mock rail.
- **On-chain mode:** needs the settlement agent, which holds the agent keys and payment state, so it runs on the player's machine (`npm run server`). The hosted game calls it at `http://localhost:8787`; the agent allows the hosted origin through CORS (`ALLOWED_ORIGINS`) and answers Chrome's Private Network Access preflight. Without a local agent the game explains this and offers the demo video. `VITE_API_BASE` can point a build at a deployed agent instead.
- **CI:** GitHub Actions (`.github/workflows/ci.yml`) runs the typecheck, the 28 unit tests and the production build, and in parallel the 34 Foundry tests, on every push and pull request.

## The game

- Five original characters with different star capacity, burst range and speed.
- Eight items plus USDC coin drops; each item shows its effect above the character when picked up.
- Two maps with their own music: the dark Orion Station and the bright Solaris Dock.
- Single player against AI agents at Easy, Medium or Hard.
- Procedural art, sound and music, with no third-party assets.
- Korean and English UI, switched on the title screen.

Controls: arrow keys or WASD to move, Space or Enter to drop a star, F to use an escape pin, 1 to 7 to buy, Esc to pause, M to mute music.

## Roadmap

1. HSP gateway execution (`pay-mandate`) and `@hsp/mcp` for bot agents once credentials arrive, with the HSP verifier result shown for each payment.
2. Migrate payments, `NovaMandate` and `NovaSettlementRegistry` to HashKey Chain mainnet (chain 177) with HashKey Chain USDC. On one chain, the registry could also check each listed payment itself instead of storing hashes the settlement agent reports.
3. Online multiplayer for up to 4 players, one browser and one wallet each. The settlement agent runs the deterministic `GameSim`; clients send inputs over WebSocket and render 20 Hz snapshots, and Agent α, β and γ fill empty seats. The server then decides the winner itself, so mandate pulls and settlement no longer depend on any client.
4. Per-item limits inside the player mandate (for example at most 0.5 USDC per item) and HSP gateway verification of each pull.
