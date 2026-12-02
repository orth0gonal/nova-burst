/**
 * Local stand-in for the HSP QA gateway, for testing the gateway execution
 * path before credentials arrive. It implements the documented merchant API
 * (orders, payments query, HMAC) and the payer endpoints the official
 * checkout calls (estimate-fee, pay-mandate), checks every field the way the
 * real flow defines it, and broadcasts the EIP-3009 transfer itself.
 *
 *   MOCK_RPC=http://127.0.0.1:8545 npm run hsp:mock     # forks only
 *
 * The server then runs with HSP_GATEWAY_URL=http://127.0.0.1:8790,
 * HSP_APP_KEY=mock-key, HSP_APP_SECRET=mock-secret.
 */
import { createHmac, createPublicKey, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { createPublicClient, createWalletClient, http, parseSignature, recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import { authorizationTypedData, USDC_DEPLOYMENTS } from "../../src/payment/eip3009";
import { USDC_ABI } from "../chain";
import type { CartMandate } from "../hsp/cart-mandate";
import { canonicalJson, sha256Hex } from "../hsp/canonical";
import { decodePaymentPayload, MERCHANT_AGENT, type PaymentMandate, X402_METHOD } from "../hsp/payment-mandate";

const PORT = 8790;
const APP_KEY = "mock-key";
const APP_SECRET = "mock-secret";
const RPC = process.env.MOCK_RPC ?? "http://127.0.0.1:8545";
// anvil's first default account: only ever used against a local fork.
const RELAYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const usdc = USDC_DEPLOYMENTS.sepolia;

if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(RPC)) {
  throw new Error("mock gateway only runs against a local fork");
}

const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC) });
const relayer = privateKeyToAccount(RELAYER_KEY);
const wallet = createWalletClient({ account: relayer, chain: sepolia, transport: http(RPC) });
const merchantKey = createPublicKey(readFileSync(".secrets/merchant_public_key.pem", "utf8"));

interface Order {
  readonly cart: CartMandate;
  readonly flowId: string;
  readonly paymentRequestId: string;
  readonly payTo: string;
  readonly amount: bigint;
  status: string;
  statusReason: string | null;
  txHash: string | undefined;
  payer: string | undefined;
}

const orders = new Map<string, Order>();
const byFlow = new Map<string, Order>();

class Fail extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function reply(res: ServerResponse, code: number, msg: string, data?: unknown): void {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ code, msg, data }));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) {
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function checkHmac(req: IncomingMessage, path: string, query: string, body: string): void {
  const h = req.headers;
  if (h["x-app-key"] !== APP_KEY) {
    throw new Fail(10002, "invalid app key");
  }
  const ts = Number(h["x-timestamp"]);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) {
    throw new Fail(10003, "timestamp out of window");
  }
  const message = [req.method, path, query, body ? sha256Hex(body) : "", String(h["x-timestamp"]), String(h["x-nonce"])].join("\n");
  const expected = createHmac("sha256", APP_SECRET).update(message).digest();
  const got = Buffer.from(String(h["x-signature"] ?? ""), "hex");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    throw new Fail(10004, "invalid signature");
  }
}

function b64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function checkMerchantJwt(cart: CartMandate): void {
  const [h, p, sig] = cart.merchant_authorization.split(".");
  const header = JSON.parse(b64url(h).toString()) as { alg: string };
  const claims = JSON.parse(b64url(p).toString()) as { aud: string; cart_hash: string; exp: number };
  const ok = verify("sha256", Buffer.from(`${h}.${p}`), { key: merchantKey, dsaEncoding: "ieee-p1363" }, b64url(sig));
  if (header.alg !== "ES256K" || !ok) {
    throw new Fail(30001, "merchant_authorization signature invalid");
  }
  if (claims.aud !== MERCHANT_AGENT || claims.cart_hash !== sha256Hex(canonicalJson(cart.contents))) {
    throw new Fail(30001, "merchant_authorization claims do not match the cart");
  }
}

function usdToUnits(value: string): bigint {
  const [whole, frac = ""] = value.split(".");
  return BigInt(whole) * 1_000_000n + BigInt((frac + "000000").slice(0, 6));
}

function createOrder(body: { cart_mandate: CartMandate }): unknown {
  const cart = body.cart_mandate;
  checkMerchantJwt(cart);
  const method = cart.contents.payment_request.method_data[0];
  if (method?.supported_methods !== X402_METHOD || method.data.chain_id !== usdc.chainId) {
    throw new Fail(10001, "unsupported method_data");
  }
  if (orders.has(cart.contents.id)) {
    throw new Fail(40001, "duplicate cart_mandate_id");
  }
  const flowId = randomUUID();
  const order: Order = {
    cart,
    flowId,
    paymentRequestId: cart.contents.payment_request.details.id,
    payTo: method.data.pay_to.toLowerCase(),
    amount: usdToUnits(cart.contents.payment_request.details.total.amount.value),
    status: "payment-required",
    statusReason: null,
    txHash: undefined,
    payer: undefined,
  };
  orders.set(order.paymentRequestId, order);
  byFlow.set(flowId, order);
  return { payment_request_id: order.paymentRequestId, payment_url: `http://127.0.0.1:${PORT}/checkout/${flowId}`, multi_pay: false };
}

function estimateFee(body: { payment_payload: string; payment_request_id: string }): unknown {
  const order = orders.get(body.payment_request_id);
  if (!order) {
    throw new Fail(10001, "unknown payment_request_id");
  }
  decodePaymentPayload(body.payment_payload);
  return { chain_id: usdc.chainId, token_total_raw: order.amount.toString(), token_total: (Number(order.amount) / 1e6).toFixed(6) };
}

async function payMandate(body: { flow_id: string; payment_mandate: PaymentMandate }): Promise<unknown> {
  const order = byFlow.get(body.flow_id);
  if (!order) {
    throw new Fail(10001, "unknown flow_id");
  }
  if (order.status !== "payment-required") {
    throw new Fail(40002, "flow already paid");
  }
  const { payment_mandate_contents: c, user_authorization: ua } = body.payment_mandate;
  if (c.payment_mandate_id !== order.paymentRequestId || c.payment_response.request_id !== order.paymentRequestId) {
    throw new Fail(10001, "mandate does not reference this payment request");
  }
  if (c.merchant_agent !== MERCHANT_AGENT || c.payment_response.method_name !== X402_METHOD) {
    throw new Fail(10001, "mandate fields invalid");
  }
  const x = decodePaymentPayload(c.payment_response.details.payment_payload);
  const a = x.payload.authorization;
  if (x.x402Version !== 2 || x.accepted.scheme !== "exact" || x.accepted.network !== `eip155:${usdc.chainId}`) {
    throw new Fail(10001, "payment payload scheme/network invalid");
  }
  if (x.accepted.asset.toLowerCase() !== usdc.address.toLowerCase() || x.accepted.payTo.toLowerCase() !== order.payTo) {
    throw new Fail(10001, "payment payload asset/payTo invalid");
  }
  if (a.to.toLowerCase() !== order.payTo || BigInt(a.value) < order.amount) {
    throw new Fail(30001, "authorization does not pay the order");
  }
  const now = Math.floor(Date.now() / 1000);
  if (Number(a.validBefore) <= now) {
    throw new Fail(30043, "authorization expired, re-sign");
  }
  const signer = await recoverTypedDataAddress({
    ...authorizationTypedData(usdc, a),
    signature: x.payload.signature as `0x${string}`,
  });
  if (signer.toLowerCase() !== a.from.toLowerCase()) {
    throw new Fail(30001, "EIP-3009 signature does not match authorization.from");
  }
  // user_authorization: HS256 keyed by the payer address, binding cart and mandate.
  const [h, p, s] = ua.split(".");
  const expected = createHmac("sha256", a.from).update(`${h}.${p}`).digest();
  const claims = JSON.parse(b64url(p).toString()) as { aud: string; iss: string; exp: number; transaction_data: string[] };
  if (!timingSafeEqual(b64url(s), expected) || claims.aud !== MERCHANT_AGENT || claims.iss.toLowerCase() !== a.from.toLowerCase()) {
    throw new Fail(30001, "user_authorization invalid");
  }
  if (
    claims.transaction_data[0] !== sha256Hex(canonicalJson(order.cart.contents)) ||
    claims.transaction_data[1] !== sha256Hex(canonicalJson(c))
  ) {
    throw new Fail(30001, "user_authorization does not bind this cart and mandate");
  }
  order.payer = a.from;
  order.status = "payment-submitted";
  void settle(order, a, x.payload.signature as `0x${string}`);
  return { metadata: { status: "payment-submitted" } };
}

// One broadcaster: payments are sent strictly in order with an explicit nonce.
let queue: Promise<unknown> = Promise.resolve();

function settle(order: Order, a: ReturnType<typeof decodePaymentPayload>["payload"]["authorization"], signature: `0x${string}`): Promise<void> {
  order.status = "payment-verified";
  const run = (): Promise<void> => broadcast(order, a, signature);
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

async function broadcast(order: Order, a: ReturnType<typeof decodePaymentPayload>["payload"]["authorization"], signature: `0x${string}`): Promise<void> {
  try {
    // EIP-3009 needs block.timestamp > validAfter: wait for the chain clock.
    for (let i = 0; i < 30; i++) {
      const block = await publicClient.getBlock();
      if (block.timestamp > BigInt(a.validAfter)) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    const { v, r, s, yParity } = parseSignature(signature);
    const nonce = await publicClient.getTransactionCount({ address: relayer.address, blockTag: "pending" });
    const hash = await wallet.writeContract({
      nonce,
      address: usdc.address,
      abi: USDC_ABI,
      functionName: "transferWithAuthorization",
      args: [a.from, a.to, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce, Number(v ?? BigInt((yParity ?? 0) + 27)), r, s],
    });
    order.txHash = hash;
    order.status = "payment-processing";
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error("transaction reverted");
    }
    order.status = "payment-included";
    await publicClient.waitForTransactionReceipt({ hash, confirmations: 3 });
    order.status = "payment-safe";
  } catch (err) {
    order.status = "payment-failed";
    const e = err as Error & { shortMessage?: string; metaMessages?: string[] };
    order.statusReason = [e.shortMessage ?? e.message.split("\n")[0], ...(e.metaMessages ?? [])].join(" ").slice(0, 300);
    console.log(JSON.stringify({ level: "error", msg: "broadcast failed", id: order.paymentRequestId, reason: order.statusReason }));
  }
}

function paymentRecord(order: Order): unknown {
  return {
    payment_request_id: order.paymentRequestId,
    flow_id: order.flowId,
    content_id: order.cart.contents.id,
    status: order.status,
    status_reason: order.statusReason,
    tx_signature: order.txHash,
    payer_address: order.payer,
    to_pay_address: order.payTo,
    pay_amount: (Number(order.amount) / 1e6).toFixed(6),
    extra_protocol: "eip3009",
    chain: `eip155:${usdc.chainId}`,
    network: "sepolia",
  };
}

createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const body = req.method === "POST" ? await readBody(req) : "";
    try {
      if (req.method === "POST" && url.pathname === "/api/v1/merchant/orders") {
        checkHmac(req, url.pathname, url.search.slice(1), body);
        reply(res, 0, "success", createOrder(JSON.parse(body)));
      } else if (req.method === "GET" && url.pathname === "/api/v1/merchant/payments") {
        checkHmac(req, url.pathname, url.search.slice(1), "");
        const order = orders.get(url.searchParams.get("payment_request_id") ?? "");
        if (!order) {
          throw new Fail(10001, "unknown payment_request_id");
        }
        reply(res, 0, "success", paymentRecord(order));
      } else if (req.method === "POST" && url.pathname === "/api/v1/payment/estimate-fee") {
        reply(res, 0, "success", estimateFee(JSON.parse(body)));
      } else if (req.method === "POST" && url.pathname === "/api/v1/payment/pay-mandate") {
        reply(res, 0, "success", await payMandate(JSON.parse(body)));
      } else {
        res.writeHead(404).end();
      }
    } catch (err) {
      const code = err instanceof Fail ? err.code : 10005;
      console.log(JSON.stringify({ level: "warn", msg: "rejected", path: url.pathname, code, err: (err as Error).message }));
      reply(res, code, (err as Error).message);
    }
  })();
}).listen(PORT, "127.0.0.1", () => {
  console.log(JSON.stringify({ level: "info", msg: "mock HSP gateway", port: PORT, relayer: relayer.address, rpc: RPC }));
});
