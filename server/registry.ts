import { createPublicClient, createWalletClient, http, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { hashkeyTestnet } from "./chain";
import { NOVA_SETTLEMENT_REGISTRY_ABI } from "./registry-abi";

/** Summary of a settled match, written to the HSK Chain registry. */
export interface MatchSummary {
  readonly matchId: string;
  readonly winner: `0x${string}` | undefined;
  /** Canonical JSON of the settlement plan; its keccak256 is stored on-chain. */
  readonly planJson: string;
  readonly pot: bigint;
  readonly bonus: bigint;
  readonly totalItemSpend: bigint;
  readonly paymentChainId: number;
  readonly paymentTxs: readonly `0x${string}`[];
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** Writes settlement proofs to NovaSettlementRegistry on HashKey Chain testnet. */
export class RegistryWriter {
  private readonly account;
  private readonly publicClient;
  private readonly walletClient;

  constructor(
    readonly address: `0x${string}`,
    settlerKey: `0x${string}`,
    rpcUrl: string,
  ) {
    this.account = privateKeyToAccount(settlerKey);
    const transport = http(rpcUrl, { timeout: 20_000 });
    this.publicClient = createPublicClient({ chain: hashkeyTestnet, transport });
    this.walletClient = createWalletClient({ account: this.account, chain: hashkeyTestnet, transport });
  }

  /** Record a match; resolves once the tx is mined. */
  async record(summary: MatchSummary): Promise<{ txHash: `0x${string}`; matchKey: `0x${string}` }> {
    const matchKey = keccak256(toHex(summary.matchId));
    const hash = await this.walletClient.writeContract({
      address: this.address,
      abi: NOVA_SETTLEMENT_REGISTRY_ABI,
      functionName: "recordSettlement",
      args: [
        {
          matchId: matchKey,
          winner: summary.winner ?? ZERO_ADDRESS,
          settlementHash: keccak256(toHex(summary.planJson)),
          pot: summary.pot,
          bonus: summary.bonus,
          totalItemSpend: summary.totalItemSpend,
          paymentChainId: BigInt(summary.paymentChainId),
          paymentCount: summary.paymentTxs.length,
          settledAt: 0n,
        },
        summary.paymentTxs,
      ],
    });
    await this.publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
    return { txHash: hash, matchKey };
  }
}
