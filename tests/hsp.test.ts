import { createHmac, createPublicKey, generateKeyPairSync, verify } from "node:crypto";

import { privateKeyToAccount } from "viem/accounts";
import { recoverTypedDataAddress } from "viem";
import { describe, expect, it } from "vitest";

import { authorizationTypedData, USDC_DEPLOYMENTS } from "../src/payment/eip3009";
import { canonicalJson, sha256Hex } from "../server/hsp/canonical";
import { buildCartContents, createCartMandate, formatUsd } from "../server/hsp/cart-mandate";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "secp256k1" });
const pem = privateKey.export({ type: "sec1", format: "pem" }).toString();
const usdc = USDC_DEPLOYMENTS.sepolia;

describe("HSP canonical JSON", () => {
  it("matches the example in the HSP merchant docs", () => {
    const input = { merchant_name: "My Store", id: "cart-123", cart_expiry: "2024-03-01T12:00:00Z" };
    expect(canonicalJson(input)).toBe('{"cart_expiry":"2024-03-01T12:00:00Z","id":"cart-123","merchant_name":"My Store"}');
    expect(canonicalJson({ b: 2, a: 1, nested: { z: "last", m: "middle" } })).toBe(
      '{"a":1,"b":2,"nested":{"m":"middle","z":"last"}}',
    );
  });

  it("builds the HMAC message exactly as the auth spec describes", () => {
    const body = { cart_mandate: { contents: { id: "X" } } };
    const message = ["POST", "/api/v1/merchant/orders", "", sha256Hex(canonicalJson(body)), "1709123456", "a3f1b2c4d5e6"].join("\n");
    expect(message.split("\n")).toHaveLength(6);
    expect(createHmac("sha256", "secret").update(message).digest("hex")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("Cart Mandate (receiving agent's payment terms)", () => {
  const input = {
    cartMandateId: "CART-1",
    paymentRequestId: "PAY-1",
    payTo: "0x6f543c0b514d170f7474b724A9AfdBA6FbceCc20" as const,
    amount: 250_000n,
    label: "item: 탈출 핀",
    merchantName: "Nova Burst",
    usdc,
  };

  it("fills x402 method data and totals per the spec", () => {
    const contents = buildCartContents(input);
    expect(contents.payment_request.method_data[0].data).toMatchObject({
      x402Version: 2,
      network: "sepolia",
      chain_id: 11155111,
      pay_to: input.payTo,
      coin: "USDC",
    });
    expect(contents.payment_request.details.total.amount.value).toBe("0.25");
    expect(contents.cart_expiry).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(formatUsd(1_000_000n)).toBe("1.00");
    expect(formatUsd(50_000n)).toBe("0.05");
  });

  it("signs an ES256K merchant_authorization JWT bound to the cart hash", () => {
    const mandate = createCartMandate(input, pem);
    const [h, p, s] = mandate.merchant_authorization.split(".");
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(header).toEqual({ alg: "ES256K", typ: "JWT" });
    expect(claims.aud).toBe("HashkeyMerchant");
    expect(claims.cart_hash).toBe(sha256Hex(canonicalJson(mandate.contents)));
    const publicKey = createPublicKey(privateKey);
    const ok = verify(
      "sha256",
      Buffer.from(`${h}.${p}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(s, "base64url"),
    );
    expect(ok).toBe(true);
  });
});

describe("EIP-3009 Payment Mandate", () => {
  it("is recoverable to the paying agent", async () => {
    const agent = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const typed = authorizationTypedData(usdc, {
      from: agent.address,
      to: "0x6f543c0b514d170f7474b724A9AfdBA6FbceCc20",
      value: "100000",
      validAfter: "0",
      validBefore: "1999999999",
      nonce: `0x${"ab".repeat(32)}`,
    });
    const signature = await agent.signTypedData(typed);
    expect(await recoverTypedDataAddress({ ...typed, signature })).toBe(agent.address);
  });
});
