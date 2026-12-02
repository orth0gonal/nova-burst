import { createPrivateKey, randomBytes, sign } from "node:crypto";

import type { UsdcDeployment } from "../../src/payment/eip3009";

import { canonicalJson, sha256Hex } from "./canonical";

/** HSP Cart Mandate `contents` (one-time order, x402 / EIP-3009 USDC). */
export interface CartMandateContents {
  readonly id: string;
  readonly user_cart_confirmation_required: boolean;
  readonly payment_request: {
    readonly method_data: ReadonlyArray<{
      readonly supported_methods: "https://www.x402.org/";
      readonly data: {
        readonly x402Version: 2;
        readonly network: string;
        readonly chain_id: number;
        readonly contract_address: string;
        readonly pay_to: string;
        readonly coin: "USDC";
      };
    }>;
    readonly details: {
      readonly id: string;
      readonly display_items: ReadonlyArray<{ label: string; amount: { currency: "USD"; value: string } }>;
      readonly total: { label: string; amount: { currency: "USD"; value: string } };
    };
  };
  readonly cart_expiry: string;
  readonly merchant_name: string;
}

/** Signed Cart Mandate: the receiving agent's payment terms. */
export interface CartMandate {
  readonly contents: CartMandateContents;
  readonly merchant_authorization: string;
}

/** Terms a receiving agent publishes before being paid. */
export interface PaymentTermsInput {
  readonly cartMandateId: string;
  readonly paymentRequestId: string;
  readonly payTo: `0x${string}`;
  /** USDC base units (6 decimals). */
  readonly amount: bigint;
  readonly label: string;
  readonly merchantName: string;
  readonly usdc: UsdcDeployment;
  readonly ttlSeconds?: number;
}

/** Format base units as a 2+ decimal USD string, e.g. 250000n → "0.25". */
export function formatUsd(amount: bigint): string {
  const whole = amount / 1_000_000n;
  const frac = (amount % 1_000_000n).toString().padStart(6, "0").replace(/0{1,4}$/, "");
  return `${whole}.${frac.padEnd(2, "0")}`;
}

/** Build the Cart Mandate contents exactly as the HSP merchant docs specify. */
export function buildCartContents(input: PaymentTermsInput): CartMandateContents {
  const value = formatUsd(input.amount);
  const expiry = new Date(Date.now() + (input.ttlSeconds ?? 2 * 3600) * 1000);
  return {
    id: input.cartMandateId,
    user_cart_confirmation_required: false,
    payment_request: {
      method_data: [
        {
          supported_methods: "https://www.x402.org/",
          data: {
            x402Version: 2,
            network: input.usdc.network,
            chain_id: input.usdc.chainId,
            contract_address: input.usdc.address,
            pay_to: input.payTo,
            coin: "USDC",
          },
        },
      ],
      details: {
        id: input.paymentRequestId,
        display_items: [{ label: input.label, amount: { currency: "USD", value } }],
        total: { label: "Total", amount: { currency: "USD", value } },
      },
    },
    cart_expiry: expiry.toISOString().replace(/\.\d{3}Z$/, "Z"),
    merchant_name: input.merchantName,
  };
}

function base64url(data: Buffer | string): string {
  return Buffer.from(data).toString("base64url");
}

/**
 * ES256K `merchant_authorization` JWT over the canonical cart hash
 * (claims iss, sub, aud="HashkeyMerchant", iat, exp, jti, cart_hash).
 */
export function signMerchantAuthorization(
  contents: CartMandateContents,
  merchantName: string,
  merchantKeyPem: string,
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "ES256K", typ: "JWT" };
  const claims = {
    iss: merchantName,
    sub: merchantName,
    aud: "HashkeyMerchant",
    iat: now,
    exp: now + 3600,
    jti: `JWT-${now}-${randomBytes(6).toString("hex")}`,
    cart_hash: sha256Hex(canonicalJson(contents)),
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  // JOSE requires the raw r||s form, not DER.
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: createPrivateKey(merchantKeyPem),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${base64url(signature)}`;
}

/** Build and sign a Cart Mandate. */
export function createCartMandate(input: PaymentTermsInput, merchantKeyPem: string): CartMandate {
  const contents = buildCartContents(input);
  return {
    contents,
    merchant_authorization: signMerchantAuthorization(contents, input.merchantName, merchantKeyPem),
  };
}
