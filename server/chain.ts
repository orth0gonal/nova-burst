import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
  parseSignature,
  type Abi,
  type Chain,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { USDC_DEPLOYMENTS, type PaymentNetwork, type TransferAuthorization, type UsdcDeployment } from "../src/payment/eip3009";

/** HashKey Chain testnet (chainId 133). */
export const hashkeyTestnet = defineChain({
  id: 133,
  name: "HashKey Chain Testnet",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet.hsk.xyz"] } },
  blockExplorers: { default: { name: "HSK Explorer", url: "https://testnet-explorer.hskchain.net" } },
});

export const USDC_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function nonces(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

const CHAINS: Record<PaymentNetwork, Chain> = {
  sepolia,
  "hashkey-testnet": hashkeyTestnet,
};

/** Clients for one network. */
export interface NetworkClients {
  readonly network: PaymentNetwork;
  readonly chain: Chain;
  readonly usdc: UsdcDeployment;
  readonly publicClient: PublicClient;
}

/** Build a read client for a payment network. */
export function networkClients(network: PaymentNetwork, rpcUrl: string): NetworkClients {
  const chain = CHAINS[network];
  return {
    network,
    chain,
    usdc: USDC_DEPLOYMENTS[network],
    publicClient: createPublicClient({ chain, transport: http(rpcUrl, { timeout: 20_000 }) }) as PublicClient,
  };
}

/** Read USDC balances (base units) for several addresses. */
export async function usdcBalances(
  net: NetworkClients,
  addresses: readonly `0x${string}`[],
): Promise<Record<string, string>> {
  const results = await Promise.allSettled(
    addresses.map(address =>
      net.publicClient.readContract({
        address: net.usdc.address,
        abi: USDC_ABI,
        functionName: "balanceOf",
        args: [address],
      }),
    ),
  );
  const out: Record<string, string> = {};
  addresses.forEach((address, i) => {
    const r = results[i];
    out[address.toLowerCase()] = r.status === "fulfilled" ? r.value.toString() : "0";
  });
  return out;
}

/**
 * Serial transaction sender for one account: tracks the nonce locally so many
 * relayed payments can be in flight without waiting for each to mine.
 */
export class Relayer {
  readonly account: PrivateKeyAccount;
  private nonce: number | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly net: NetworkClients,
    privateKey: `0x${string}`,
    private readonly rpcUrl: string,
  ) {
    this.account = privateKeyToAccount(privateKey);
  }

  /** Submit `transferWithAuthorization` for a signed authorization; resolves to the tx hash. */
  relayTransfer(auth: TransferAuthorization, signature: `0x${string}`): Promise<`0x${string}`> {
    const { v, r, s } = splitSignature(signature);
    return this.write(this.net.usdc.address, USDC_ABI, "transferWithAuthorization", [
      auth.from,
      auth.to,
      BigInt(auth.value),
      BigInt(auth.validAfter),
      BigInt(auth.validBefore),
      auth.nonce,
      v,
      r,
      s,
    ]);
  }

  /** Send any contract call from the relayer account, in nonce order; resolves to the tx hash. */
  write(
    address: `0x${string}`,
    abi: Abi,
    functionName: string,
    args: readonly unknown[],
  ): Promise<`0x${string}`> {
    const run = async (): Promise<`0x${string}`> => {
      const wallet = createWalletClient({
        account: this.account,
        chain: this.net.chain,
        transport: http(this.rpcUrl, { timeout: 20_000 }),
      });
      if (this.nonce === undefined) {
        this.nonce = await this.net.publicClient.getTransactionCount({
          address: this.account.address,
          blockTag: "pending",
        });
      }
      try {
        const hash = await wallet.writeContract({
          address,
          abi,
          functionName,
          args,
          nonce: this.nonce,
        } as Parameters<typeof wallet.writeContract>[0]);
        this.nonce += 1;
        return hash;
      } catch (err) {
        // Resync on any failure (e.g. a dropped tx or a revert during estimation).
        this.nonce = undefined;
        throw err;
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
}

/** Split a 65-byte signature into the `v, r, s` arguments contracts expect. */
export function splitSignature(signature: `0x${string}`): { v: number; r: `0x${string}`; s: `0x${string}` } {
  const { v, r, s, yParity } = parseSignature(signature);
  return { v: Number(v ?? BigInt((yParity ?? 0) + 27)), r, s };
}
