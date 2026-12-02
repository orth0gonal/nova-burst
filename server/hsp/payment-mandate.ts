/**
 * HSP Payment Mandate, built exactly like the official HashKey Checkout does
 * before it calls `POST /api/v1/payment/pay-mandate` (AP2 payment mandate
 * wrapping an x402 v2 "exact" payload with an EIP-3009 authorization).
 *
 * The merchant API docs cover orders and queries only; the payer side was
 * read from the public checkout bundle (hsp.hashkey.com/checkout).
 */
import { createHmac, randomBytes } from "node:crypto";

import type { TransferAuthorization, UsdcDeployment } from "../../src/payment/eip3009";

import type { CartMandateContents } from "./cart-mandate";
import { canonicalJson, sha256Hex } from "./canonical";

/** `method_name` the checkout reports for x402 payments. */
export const X402_METHOD = "https://www.x402.org/";
/** Audience HSP expects in the user authorization and mandate. */
export const MERCHANT_AGENT = "HashkeyMerchant";
/** EIP-3009 authorizations the checkout signs are valid for five minutes. */
export const AUTHORIZATION_TTL_SECONDS = 300;

/** Payment mandate body for `pay-mandate`. */
export interface PaymentMandate {
  readonly payment_mandate_contents: PaymentMandateContents;
  readonly user_authorization: string;
}

export interface PaymentMandateContents {
  readonly payment_mandate_id: string;
  readonly payment_details_id: string;
  readonly payment_details_total: {
    readonly label: string;
    readonly amount: { readonly value: string; readonly currency: string };
    readonly pending: boolean;
  };
  readonly payment_response: {
    readonly request_id: string;
    readonly method_name: string;
    readonly details: { readonly payment_payload: string };
    readonly shipping_address: null;
    readonly shipping_option: null;
    readonly payer_name: null;
    readonly payer_email: null;
    readonly payer_phone: null;
  };
  readonly merchant_agent: string;
  readonly timestamp: string;
}

/** Decoded x402 v2 payment payload (base64 JSON in the mandate). */
export interface X402Payload {
  readonly x402Version: number;
  readonly payload: { readonly signature: string; readonly authorization: TransferAuthorization };
  readonly accepted: {
    readonly scheme: "exact";
    readonly network: string;
    readonly asset: string;
    readonly amount: string;
    readonly payTo: string;
    readonly maxTimeoutSeconds: number;
    readonly extra: { readonly protocol: "eip3009"; readonly name: string; readonly version: string };
  };
  readonly resource: { readonly url: string; readonly description: string; readonly mimeType: string };
}

/** The checkout's flow id is the last path segment of `payment_url`. */
export function flowIdFromPaymentUrl(paymentUrl: string): string {
  const path = new URL(paymentUrl).pathname;
  const parts = path.split("/").filter(Boolean);
  const id = (parts[parts.length - 1] ?? "").trim();
  if (!id) {
    throw new Error(`no flow id in payment_url ${paymentUrl}`);
  }
  return id;
}

/** `payment_details_id`: local yyyyMMddHHmmss plus six random digits, as the checkout makes it. */
export function paymentDetailsId(now = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  const stamp = [now.getFullYear(), p(now.getMonth() + 1), p(now.getDate()), p(now.getHours()), p(now.getMinutes()), p(now.getSeconds())].join("");
  return `${stamp}${String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, "0")}`;
}

/** Random bytes32 nonce for EIP-3009, as the checkout uses. */
export function randomNonce(): `0x${string}` {
  return `0x${randomBytes(32).toString("hex")}`;
}

/** EIP-3009 authorization in the checkout's shape: valid from now for five minutes. */
export function gatewayAuthorization(
  from: `0x${string}`,
  payTo: `0x${string}`,
  value: bigint,
  nowSeconds = Math.floor(Date.now() / 1000),
): TransferAuthorization {
  return {
    from,
    to: payTo,
    value: value.toString(),
    validAfter: String(nowSeconds),
    validBefore: String(nowSeconds + AUTHORIZATION_TTL_SECONDS),
    nonce: randomNonce(),
  };
}

/** Base64 x402 v2 payload; `signature` is empty when quoting fees. */
export function buildPaymentPayload(input: {
  readonly usdc: UsdcDeployment;
  readonly payTo: string;
  readonly amount: bigint;
  readonly authorization: TransferAuthorization;
  readonly signature: string;
  readonly description: string;
  readonly resourceUrl: string;
}): string {
  const payload: X402Payload = {
    x402Version: 2,
    payload: { signature: input.signature, authorization: input.authorization },
    accepted: {
      scheme: "exact",
      network: `eip155:${input.usdc.chainId}`,
      asset: input.usdc.address,
      amount: input.amount.toString(),
      payTo: input.payTo,
      maxTimeoutSeconds: 3600,
      extra: { protocol: "eip3009", name: input.usdc.domainName, version: input.usdc.domainVersion },
    },
    resource: { url: input.resourceUrl, description: input.description, mimeType: "application/json" },
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

/** Decode a base64 x402 payload. */
export function decodePaymentPayload(payload: string): X402Payload {
  return JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as X402Payload;
}

function base64url(data: Buffer | string): string {
  return Buffer.from(data).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * `user_authorization`: an HS256 JWT keyed with the payer address (as the
 * checkout does) binding the cart and the mandate contents by SHA-256 of
 * their canonical JSON.
 */
export function userAuthorizationJwt(input: {
  readonly payer: string;
  readonly cartContents: CartMandateContents;
  readonly mandateContents: PaymentMandateContents;
  readonly exp: number;
  readonly nowSeconds?: number;
}): string {
  const claims = {
    aud: MERCHANT_AGENT,
    nonce: randomNonce(),
    iat: input.nowSeconds ?? Math.floor(Date.now() / 1000),
    exp: input.exp,
    iss: input.payer,
    transaction_data: [sha256Hex(canonicalJson(input.cartContents)), sha256Hex(canonicalJson(input.mandateContents))],
  };
  const signingInput = `${base64url(JSON.stringify({ alg: "HS256" }))}.${base64url(JSON.stringify(claims))}`;
  const signature = createHmac("sha256", input.payer).update(signingInput).digest();
  return `${signingInput}.${base64url(signature)}`;
}

/** Assemble the full payment mandate for one cart. */
export function buildPaymentMandate(input: {
  readonly cartContents: CartMandateContents;
  readonly payer: string;
  readonly paymentPayload: string;
  readonly totalValue: string;
  readonly now?: Date;
}): PaymentMandate {
  const { details } = input.cartContents.payment_request;
  const contents: PaymentMandateContents = {
    payment_mandate_id: details.id,
    payment_details_id: paymentDetailsId(input.now),
    payment_details_total: {
      label: details.total.label,
      amount: { value: input.totalValue, currency: details.total.amount.currency },
      pending: false,
    },
    payment_response: {
      request_id: details.id,
      method_name: X402_METHOD,
      details: { payment_payload: input.paymentPayload },
      shipping_address: null,
      shipping_option: null,
      payer_name: null,
      payer_email: null,
      payer_phone: null,
    },
    merchant_agent: MERCHANT_AGENT,
    timestamp: (input.now ?? new Date()).toISOString(),
  };
  const exp = Math.floor(new Date(input.cartContents.cart_expiry).getTime() / 1000);
  return {
    payment_mandate_contents: contents,
    user_authorization: userAuthorizationJwt({
      payer: input.payer,
      cartContents: input.cartContents,
      mandateContents: contents,
      exp,
    }),
  };
}
