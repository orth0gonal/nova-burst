/**
 * Keep `deployments.json` — the single source of truth for Nova Burst's
 * wallet and contract addresses — in sync. Runs automatically after every
 * deploy script (`npm run addresses:sync` to run it by hand):
 *   - agent addresses are derived from the keys in `.env` (keys never leave it)
 *   - contract addresses come from the latest successful forge broadcast
 *   - `.env` (MANDATE_ADDRESS / REGISTRY_ADDRESS) and the README table follow
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { USDC_DEPLOYMENTS } from "../../src/payment/eip3009";
import { loadConfig } from "../config";

const OUT = "deployments.json";
const README = "README.md";
const ENV = ".env";

interface ContractEntry {
  readonly network: string;
  readonly chainId: number;
  readonly address: string;
  readonly deployTx: string;
  readonly deployedAt: string;
  readonly explorer: string;
  /** `.env` variable the settlement server reads it from (live deployments only). */
  readonly envVar?: string;
}

interface ContractSource {
  /** Key in deployments.json and the README table. */
  readonly key: string;
  readonly name: string;
  readonly script: string;
  readonly chainId: number;
  readonly network: string;
  readonly explorer: string;
  readonly envVar?: string;
}

const CONTRACTS: readonly ContractSource[] = [
  {
    key: "NovaMandate",
    name: "NovaMandate",
    script: "DeployMandate.s.sol",
    chainId: 11155111,
    network: "sepolia",
    explorer: "https://sepolia.etherscan.io",
    envVar: "MANDATE_ADDRESS",
  },
  {
    key: "NovaSettlementRegistry",
    name: "NovaSettlementRegistry",
    script: "Deploy.s.sol",
    chainId: 11155111,
    network: "sepolia",
    explorer: "https://sepolia.etherscan.io",
    envVar: "REGISTRY_ADDRESS",
  },
  // HashKey Chain testnet copies: mainnet-migration readiness, not used live.
  {
    key: "NovaMandate (HSK testnet)",
    name: "NovaMandate",
    script: "DeployMandate.s.sol",
    chainId: 133,
    network: "hashkey-testnet",
    explorer: "https://testnet-explorer.hskchain.net",
  },
  {
    key: "NovaSettlementRegistry (HSK testnet)",
    name: "NovaSettlementRegistry",
    script: "Deploy.s.sol",
    chainId: 133,
    network: "hashkey-testnet",
    explorer: "https://testnet-explorer.hskchain.net",
  },
];

/** Latest successful CREATE of a contract in a forge broadcast file. */
function fromBroadcast(source: ContractSource): ContractEntry | undefined {
  const file = `contracts/broadcast/${source.script}/${source.chainId}/run-latest.json`;
  if (!existsSync(file)) {
    return undefined;
  }
  const run = JSON.parse(readFileSync(file, "utf8")) as {
    transactions: Array<{ transactionType: string; contractName: string; contractAddress: string; hash: string }>;
    receipts: Array<{ transactionHash: string; status: string }>;
    timestamp: number;
  };
  const tx = run.transactions.find(t => t.transactionType === "CREATE" && t.contractName === source.name);
  const receipt = tx ? run.receipts.find(r => r.transactionHash === tx.hash) : undefined;
  if (!tx || receipt?.status !== "0x1") {
    return undefined;
  }
  return {
    network: source.network,
    chainId: source.chainId,
    address: getAddress(tx.contractAddress),
    deployTx: tx.hash,
    deployedAt: new Date(run.timestamp).toISOString(),
    explorer: `${source.explorer}/address/${tx.contractAddress}`,
    ...(source.envVar ? { envVar: source.envVar } : {}),
  };
}

function readEnvVar(name: string): string | undefined {
  const match = new RegExp(`^${name}=(.*)$`, "m").exec(readFileSync(ENV, "utf8"));
  return match?.[1]?.trim() || undefined;
}

function writeEnvVar(name: string, value: string): void {
  const text = readFileSync(ENV, "utf8");
  const line = `${name}=${value}`;
  const next = new RegExp(`^${name}=.*$`, "m").test(text)
    ? text.replace(new RegExp(`^${name}=.*$`, "m"), line)
    : `${text.replace(/\n*$/, "\n")}${line}\n`;
  if (next !== text) {
    writeFileSync(ENV, next, { mode: 0o600 });
    console.log(`.env ${name} → ${value}`);
  }
}

function readmeTable(contracts: Record<string, ContractEntry>, agents: Record<string, string>): string {
  const rows = [
    "| Contract / agent | Network | Address |",
    "|---|---|---|",
    ...Object.entries(contracts).map(
      ([name, c]) => `| ${name} | ${c.network} (${c.chainId}) | [\`${c.address}\`](${c.explorer}) |`,
    ),
    ...Object.entries(agents).map(([name, address]) => `| ${name} | Sepolia | \`${address}\` |`),
  ];
  return rows.join("\n");
}

function main(): void {
  const config = loadConfig();
  const previous = existsSync(OUT)
    ? (JSON.parse(readFileSync(OUT, "utf8")) as { contracts?: Record<string, ContractEntry> })
    : {};
  const contracts: Record<string, ContractEntry> = { ...(previous.contracts ?? {}) };
  for (const source of CONTRACTS) {
    const fresh = fromBroadcast(source);
    if (fresh) {
      contracts[source.key] = fresh;
    }
  }

  const agents: Record<string, string> = {
    "Settlement / escrow agent": privateKeyToAccount(config.keys.settlement).address,
    "Treasury agent": privateKeyToAccount(config.keys.treasury).address,
    ...Object.fromEntries(
      config.keys.bots.map((k, i) => [`Bot agent ${"αβγ"[i] ?? i + 1}`, privateKeyToAccount(k).address]),
    ),
  };
  const playerKey = readEnvVar("PLAYER1_KEY");
  const players: Record<string, string> = playerKey
    ? { "Player 1 (test wallet)": privateKeyToAccount(playerKey as `0x${string}`).address }
    : {};

  const doc = {
    $comment: "Generated by server/scripts/sync-addresses.ts after each deploy. Public addresses only — keys stay in .env.",
    updatedAt: new Date().toISOString(),
    contracts,
    agents,
    players,
    tokens: {
      "USDC (Sepolia)": USDC_DEPLOYMENTS.sepolia.address,
      "USDC (HashKey Chain testnet)": USDC_DEPLOYMENTS["hashkey-testnet"].address,
    },
  };
  writeFileSync(OUT, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`${OUT} updated (${Object.keys(contracts).join(", ") || "no contracts"})`);

  for (const entry of Object.values(contracts)) {
    if (entry.envVar && readEnvVar(entry.envVar)?.toLowerCase() !== entry.address.toLowerCase()) {
      writeEnvVar(entry.envVar, entry.address);
    }
  }

  const readme = readFileSync(README, "utf8");
  const block = /<!-- deployments:start -->[\s\S]*?<!-- deployments:end -->/;
  if (block.test(readme)) {
    const table = readmeTable(contracts, { ...agents, ...players });
    writeFileSync(README, readme.replace(block, `<!-- deployments:start -->\n${table}\n<!-- deployments:end -->`));
  }
}

main();
