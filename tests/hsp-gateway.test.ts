import { createHmac, generateKeyPairSync } from "node:crypto";

import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

import { canonicalJson, sha256Hex } from "../server/hsp/canonical";
import { createCartMandate } from "../server/hsp/cart-mandate";
import {
  AUTHORIZATION_TTL_SECONDS,
  buildPaymentMandate,
  buildPaymentPayload,
  decodePaymentPayload,
  flowIdFromPaymentUrl,
  gatewayAuthorization,
  paymentDetailsId,
} from "../server/hsp/payment-mandate";
import { authorizationTypedData, USDC_DEPLOYMENTS } from "../src/payment/eip3009";

const usdc = USDC_DEPLOYMENTS.sepolia;
const pem = generateKeyPairSync("ec", { namedCurve: "secp256k1" })
  .privateKey.export({ type: "sec1", format: "pem" })
  .toString();
const payer = privateKeyToAccount(`0x${"11".repeat(32)}`);
const payTo = "0x6f543c0b514d170f7474b724A9AfdBA6FbceCc20" as const;

function b64urlJson(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString()) as Record<string, unknown>;
}

describe("HSP gateway payment mandate (checkout format)", () => {
  const cart = createCartMandate(
    { cartMandateId: "CART-1", paymentRequestId: "PR-1", payTo, amount: 250_000n, label: "item", merchantName: "Nova Burst", usdc },
    pem,
  );

  it("takes the flow id from the last path segment of payment_url", () => {
    expect(flowIdFromPaymentUrl("https://hsp.hashkey.com/checkout/b660fdc3-ac04")).toBe("b660fdc3-ac04");
    expect(flowIdFromPaymentUrl("https://pay.hashkey.com/flow/xyz/")).toBe("xyz");
  });

  it("makes payment_details_id as yyyyMMddHHmmss plus six digits", () => {
    expect(paymentDetailsId(new Date(2026, 11, 3, 9, 5, 7))).toMatch(/^20261203090507\d{6}$/);
  });

  it("authorizes for five minutes from now with a random nonce", () => {
    const a = gatewayAuthorization(payer.address, payTo, 250_000n, 1_000);
    expect([a.validAfter, a.validBefore]).toEqual(["1000", String(1_000 + AUTHORIZATION_TTL_SECONDS)]);
    expect(a.nonce).toMatch(/^0x[0-9a-f]{64}$/);
    expect(gatewayAuthorization(payer.address, payTo, 1n).nonce).not.toBe(a.nonce);
  });

  it("builds an x402 v2 exact payload and a mandate the gateway can verify", async () => {
    const authorization = gatewayAuthorization(payer.address, payTo, 250_000n);
    const signature = await payer.signTypedData(authorizationTypedData(usdc, authorization));
    const payload = buildPaymentPayload({
      usdc,
      payTo,
      amount: 250_000n,
      authorization,
      signature,
      description: "Nova Burst",
      resourceUrl: "https://hsp.hashkey.com/checkout/flow-1",
    });
    const x = decodePaymentPayload(payload);
    expect(x.x402Version).toBe(2);
    expect(x.accepted).toMatchObject({
      scheme: "exact",
      network: "eip155:11155111",
      asset: usdc.address,
      amount: "250000",
      payTo,
      maxTimeoutSeconds: 3600,
      extra: { protocol: "eip3009", name: "USDC", version: "2" },
    });
    const signer = await recoverTypedDataAddress({ ...authorizationTypedData(usdc, x.payload.authorization), signature: x.payload.signature as `0x${string}` });
    expect(signer).toBe(payer.address);

    const mandate = buildPaymentMandate({ cartContents: cart.contents, payer: payer.address, paymentPayload: payload, totalValue: "0.25" });
    const c = mandate.payment_mandate_contents;
    expect(c).toMatchObject({
      payment_mandate_id: "PR-1",
      payment_details_total: { label: "Total", amount: { value: "0.25", currency: "USD" }, pending: false },
      payment_response: { request_id: "PR-1", method_name: "https://www.x402.org/", details: { payment_payload: payload } },
      merchant_agent: "HashkeyMerchant",
    });

    // user_authorization: HS256 keyed by the payer address, binding cart and mandate hashes.
    const [h, p, s] = mandate.user_authorization.split(".");
    expect(b64urlJson(h)).toEqual({ alg: "HS256" });
    const claims = b64urlJson(p);
    expect(claims).toMatchObject({ aud: "HashkeyMerchant", iss: payer.address });
    expect(claims.transaction_data).toEqual([sha256Hex(canonicalJson(cart.contents)), sha256Hex(canonicalJson(c))]);
    expect(claims.exp).toBe(Math.floor(new Date(cart.contents.cart_expiry).getTime() / 1000));
    const expected = createHmac("sha256", payer.address).update(`${h}.${p}`).digest("base64url");
    expect(s).toBe(expected);
  });
});
