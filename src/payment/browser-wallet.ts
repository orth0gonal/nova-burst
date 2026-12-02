import { tr } from "@/i18n";

import type { UsdcDeployment } from "./eip3009";

/** Minimal EIP-1193 provider surface. */
interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

declare global {
  interface Window {
    okxwallet?: Eip1193Provider;
    ethereum?: Eip1193Provider;
  }
}

/** `wallet_addEthereumChain` parameters for the payment chains. */
const CHAIN_PARAMS: Record<number, Record<string, unknown>> = {
  11155111: {
    chainName: "Sepolia",
    nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: ["https://ethereum-sepolia-rpc.publicnode.com"],
    blockExplorerUrls: ["https://sepolia.etherscan.io"],
  },
  133: {
    chainName: "HashKey Chain Testnet",
    nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
    rpcUrls: ["https://testnet.hsk.xyz"],
    blockExplorerUrls: ["https://testnet-explorer.hskchain.net"],
  },
};

/** The player's own wallet (OKX Wallet preferred, any injected EIP-1193 wallet otherwise). */
export class BrowserWallet {
  private constructor(
    private readonly provider: Eip1193Provider,
    readonly address: `0x${string}`,
    readonly label: string,
  ) {}

  static isAvailable(): boolean {
    return typeof window !== "undefined" && Boolean(window.okxwallet ?? window.ethereum);
  }

  private static provider(): Eip1193Provider | undefined {
    return typeof window === "undefined" ? undefined : window.okxwallet ?? window.ethereum;
  }

  /** Reuse an account the site is already authorized for, without a pop-up. */
  static async restore(): Promise<BrowserWallet | undefined> {
    const provider = BrowserWallet.provider();
    if (!provider) {
      return undefined;
    }
    const accounts = (await provider.request({ method: "eth_accounts" })) as string[];
    return accounts[0]
      ? new BrowserWallet(provider, accounts[0] as `0x${string}`, window.okxwallet ? "OKX Wallet" : "Browser wallet")
      : undefined;
  }

  /** Request accounts and switch to the payment chain. */
  static async connect(usdc: UsdcDeployment): Promise<BrowserWallet> {
    const provider = BrowserWallet.provider();
    if (!provider) {
      throw new Error(tr("OKX Wallet(또는 EIP-1193 지갑) 확장이 필요합니다.", "The OKX Wallet (or another EIP-1193 wallet) extension is required."));
    }
    const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
    if (!accounts[0]) {
      throw new Error(tr("지갑 계정을 가져오지 못했습니다.", "Could not read a wallet account."));
    }
    const chainHex = `0x${usdc.chainId.toString(16)}`;
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] });
    } catch (err) {
      console.warn("Chain switch failed; signing still works since EIP-712 carries the chainId", err);
    }
    return new BrowserWallet(provider, accounts[0] as `0x${string}`, window.okxwallet ? "OKX Wallet" : "Browser wallet");
  }

  /** Chain the wallet is currently on. */
  async chainId(): Promise<number> {
    const hex = (await this.provider.request({ method: "eth_chainId" })) as string;
    return Number.parseInt(hex, 16);
  }

  /** Switch the wallet to the payment chain, adding it first if unknown. */
  async switchChain(usdc: UsdcDeployment): Promise<void> {
    const params = CHAIN_PARAMS[usdc.chainId];
    const chainId = `0x${usdc.chainId.toString(16)}`;
    try {
      await this.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    } catch (err) {
      // 4902: the wallet does not know this chain yet.
      if ((err as { code?: number }).code !== 4902 || !params) {
        throw err;
      }
      await this.provider.request({ method: "wallet_addEthereumChain", params: [{ chainId, ...params }] });
    }
  }

  /** Sign typed data with `eth_signTypedData_v4` (bigints serialized as strings). */
  async signTypedData(typed: {
    domain: Record<string, unknown>;
    types: Record<string, ReadonlyArray<{ name: string; type: string }>>;
    primaryType: string;
    message: Record<string, unknown>;
  }): Promise<`0x${string}`> {
    const payload = JSON.stringify(
      {
        ...typed,
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          ...typed.types,
        },
      },
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    );
    return (await this.provider.request({
      method: "eth_signTypedData_v4",
      params: [this.address, payload],
    })) as `0x${string}`;
  }
}
