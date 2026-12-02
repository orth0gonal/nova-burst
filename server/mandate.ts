import { keccak256, recoverTypedDataAddress, toHex } from "viem";

import { permitTypedData, type PermitFields } from "../src/payment/eip3009";
import { USDC_ABI, splitSignature, type NetworkClients, type Relayer } from "./chain";
import { NOVA_MANDATE_ABI } from "./mandate-abi";

/** NovaMandate ABI (generated from contracts/out; see contracts/src/NovaMandate.sol). */
export const MANDATE_ABI = NOVA_MANDATE_ABI;

/** How long a revoke signature stays valid. */
const REVOKE_TTL_SECONDS = 600n;

/** A player's spending mandate as the game shows it. */
export interface MandateView {
  readonly contract: `0x${string}`;
  readonly owner: `0x${string}`;
  readonly budget: string;
  readonly spent: string;
  readonly remaining: string;
  readonly expiry: number;
  readonly active: boolean;
  /** USDC allowance the owner gave the contract (0 after a revoke). */
  readonly allowance: string;
}

/** On-chain key for a match id (bytes32). */
export function matchKey(matchId: string): `0x${string}` {
  return keccak256(toHex(`nova-burst:match:${matchId}`));
}

/** On-chain key for an HSP payment id (bytes32, replay guard). */
export function paymentKey(paymentId: string): `0x${string}` {
  return keccak256(toHex(`nova-burst:payment:${paymentId}`));
}

/**
 * One-signature spending mandates: the player signs an EIP-2612 permit for
 * the NovaMandate contract once; the settlement agent then pulls each payment
 * within the budget, expiry and recipient rules the contract enforces.
 */
export class MandateService {
  constructor(
    private readonly net: NetworkClients,
    private readonly relayer: Relayer,
    readonly address: `0x${string}`,
  ) {}

  /** Permit fields the owner signs to open a mandate of `budget` for `ttlSeconds`. */
  async openTerms(owner: `0x${string}`, budget: bigint, ttlSeconds: bigint): Promise<PermitFields> {
    const nonce = await this.permitNonce(owner);
    const deadline = BigInt(Math.floor(Date.now() / 1000)) + ttlSeconds;
    return {
      owner,
      spender: this.address,
      value: budget.toString(),
      nonce: nonce.toString(),
      deadline: deadline.toString(),
    };
  }

  /** Permit fields (value 0) the owner signs to revoke without paying gas. */
  async revokeTerms(owner: `0x${string}`): Promise<PermitFields> {
    const nonce = await this.permitNonce(owner);
    const deadline = BigInt(Math.floor(Date.now() / 1000)) + REVOKE_TTL_SECONDS;
    return { owner, spender: this.address, value: "0", nonce: nonce.toString(), deadline: deadline.toString() };
  }

  /** Verify the owner's permit signature, then open the mandate on-chain. */
  async open(permit: PermitFields, signature: `0x${string}`): Promise<`0x${string}`> {
    await this.verify(permit, signature);
    const { v, r, s } = splitSignature(signature);
    const hash = await this.relayer.write(this.address, MANDATE_ABI, "openMandate", [
      permit.owner,
      BigInt(permit.value),
      BigInt(permit.deadline),
      v,
      r,
      s,
    ]);
    await this.confirm(hash);
    return hash;
  }

  /** Verify a value-0 permit and revoke the mandate on-chain. */
  async revoke(permit: PermitFields, signature: `0x${string}`): Promise<`0x${string}`> {
    if (permit.value !== "0") {
      throw new Error("revoke permit must have value 0");
    }
    await this.verify(permit, signature);
    const { v, r, s } = splitSignature(signature);
    const hash = await this.relayer.write(this.address, MANDATE_ABI, "revokeWithPermit", [
      permit.owner,
      BigInt(permit.deadline),
      v,
      r,
      s,
    ]);
    await this.confirm(hash);
    return hash;
  }

  async view(owner: `0x${string}`): Promise<MandateView> {
    const [mandate, remaining, allowance] = await Promise.all([
      this.net.publicClient.readContract({
        address: this.address,
        abi: MANDATE_ABI,
        functionName: "getMandate",
        args: [owner],
      }),
      this.net.publicClient.readContract({
        address: this.address,
        abi: MANDATE_ABI,
        functionName: "remaining",
        args: [owner],
      }),
      this.net.publicClient.readContract({
        address: this.net.usdc.address,
        abi: USDC_ABI,
        functionName: "allowance",
        args: [owner, this.address],
      }),
    ]);
    return {
      contract: this.address,
      owner,
      budget: mandate.budget.toString(),
      spent: mandate.spent.toString(),
      remaining: remaining.toString(),
      expiry: Number(mandate.expiry),
      active: mandate.active,
      allowance: allowance.toString(),
    };
  }

  /**
   * Allowlist a match's participants on-chain and wait until it is mined:
   * each pull is gas-estimated against the latest block, so a pull sent
   * before the roster lands would be rejected as "owner not participant".
   */
  async registerMatch(matchId: string, participants: readonly `0x${string}`[]): Promise<`0x${string}`> {
    const hash = await this.relayer.write(this.address, MANDATE_ABI, "registerMatch", [
      matchKey(matchId),
      participants,
    ]);
    await this.confirm(hash);
    return hash;
  }

  /** Pull one payment from an owner's wallet under their mandate. */
  pull(owner: `0x${string}`, to: `0x${string}`, amount: bigint, matchId: string, paymentId: string): Promise<`0x${string}`> {
    return this.relayer.write(this.address, MANDATE_ABI, "pull", [
      owner,
      to,
      amount,
      matchKey(matchId),
      paymentKey(paymentId),
    ]);
  }

  private async permitNonce(owner: `0x${string}`): Promise<bigint> {
    return this.net.publicClient.readContract({
      address: this.net.usdc.address,
      abi: USDC_ABI,
      functionName: "nonces",
      args: [owner],
    });
  }

  private async verify(permit: PermitFields, signature: `0x${string}`): Promise<void> {
    if (permit.spender.toLowerCase() !== this.address.toLowerCase()) {
      throw new Error("permit spender must be the NovaMandate contract");
    }
    const signer = await recoverTypedDataAddress({ ...permitTypedData(this.net.usdc, permit), signature });
    if (signer.toLowerCase() !== permit.owner.toLowerCase()) {
      throw new Error(`permit signed by ${signer}, expected ${permit.owner}`);
    }
  }

  private async confirm(hash: `0x${string}`): Promise<void> {
    const receipt = await this.net.publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (receipt.status !== "success") {
      throw new Error(`mandate transaction reverted (${hash})`);
    }
  }
}
