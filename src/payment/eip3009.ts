/**
 * EIP-3009 `TransferWithAuthorization` typed data — the signature a payment
 * agent produces as its HSP Payment Mandate. HSP's x402 method uses EIP-3009
 * for USDC, so the same signature can be executed by the HSP gateway or, in
 * direct mode, relayed by our settlement agent. Shared by browser and server.
 */

/** Payment networks the game can settle on (HSP QA testnets). */
export type PaymentNetwork = "sepolia" | "hashkey-testnet";

export interface UsdcDeployment {
  readonly network: PaymentNetwork;
  readonly chainId: number;
  readonly address: `0x${string}`;
  /** EIP-712 domain name/version read from the token contract. */
  readonly domainName: string;
  readonly domainVersion: string;
  readonly explorerTx: string;
  readonly explorerAddress: string;
}

/** USDC deployments listed in the HSP merchant docs (both EIP-3009). */
export const USDC_DEPLOYMENTS: Record<PaymentNetwork, UsdcDeployment> = {
  sepolia: {
    network: "sepolia",
    chainId: 11155111,
    address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    domainName: "USDC",
    domainVersion: "2",
    explorerTx: "https://sepolia.etherscan.io/tx/",
    explorerAddress: "https://sepolia.etherscan.io/address/",
  },
  "hashkey-testnet": {
    network: "hashkey-testnet",
    chainId: 133,
    address: "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6",
    domainName: "USD Coin",
    domainVersion: "2",
    explorerTx: "https://testnet-explorer.hskchain.net/tx/",
    explorerAddress: "https://testnet-explorer.hskchain.net/address/",
  },
};

export const TRANSFER_WITH_AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** The authorization fields the payer signs. */
export interface TransferAuthorization {
  readonly from: `0x${string}`;
  readonly to: `0x${string}`;
  /** USDC base units (6 decimals) as a decimal string, JSON-safe. */
  readonly value: string;
  readonly validAfter: string;
  readonly validBefore: string;
  readonly nonce: `0x${string}`;
}

/** Typed-data payload for `signTypedData` (viem) / `eth_signTypedData_v4`. */
export function authorizationTypedData(usdc: UsdcDeployment, auth: TransferAuthorization) {
  return {
    domain: {
      name: usdc.domainName,
      version: usdc.domainVersion,
      chainId: usdc.chainId,
      verifyingContract: usdc.address,
    },
    types: TRANSFER_WITH_AUTHORIZATION_TYPES,
    primaryType: "TransferWithAuthorization" as const,
    message: {
      from: auth.from,
      to: auth.to,
      value: BigInt(auth.value),
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce,
    },
  };
}

/** EIP-2612 `Permit` type (USDC implements it alongside EIP-3009). */
export const PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

/** Fields of a spending-mandate permit, JSON-safe (decimal strings). */
export interface PermitFields {
  readonly owner: `0x${string}`;
  readonly spender: `0x${string}`;
  readonly value: string;
  readonly nonce: string;
  readonly deadline: string;
}

/**
 * Typed data the player signs once to open a spending mandate: an EIP-2612
 * permit letting the NovaMandate contract pull up to `value` until `deadline`.
 */
export function permitTypedData(usdc: UsdcDeployment, permit: PermitFields) {
  return {
    domain: {
      name: usdc.domainName,
      version: usdc.domainVersion,
      chainId: usdc.chainId,
      verifyingContract: usdc.address,
    },
    types: PERMIT_TYPES,
    primaryType: "Permit" as const,
    message: {
      owner: permit.owner,
      spender: permit.spender,
      value: BigInt(permit.value),
      nonce: BigInt(permit.nonce),
      deadline: BigInt(permit.deadline),
    },
  };
}

/** HSP payment lifecycle states (merchant gateway state machine). */
export type HspPaymentState =
  | "payment-required"
  | "payment-submitted"
  | "payment-verified"
  | "payment-processing"
  | "payment-included"
  | "payment-safe"
  | "payment-finalized"
  | "payment-failed";
