/**
 * One small payment through the HSP Agentic Payment MCP server, step by step:
 * Agent α (bot1) pays the escrow 0.01 USDC. Without --submit it stops after
 * prepare_payment and prints what would be signed.
 */

import { privateKeyToAccount } from "viem/accounts";

import { USDC_DEPLOYMENTS } from "../../src/payment/eip3009";
import { loadConfig } from "../config";
import { buildCartContents } from "../hsp/cart-mandate";
import { HspMcpClient } from "../hsp/mcp-client";

const submit = process.argv.includes("--submit");
const config = loadConfig();
const usdc = USDC_DEPLOYMENTS[config.paymentNetwork];
const payer = privateKeyToAccount(config.keys.bots[0]);
const payTo = privateKeyToAccount(config.keys.settlement).address;
const client = new HspMcpClient(config.hsp.mcpUrl, config.hsp.merchantName);

const id = `NB-PROBE-${Date.now()}`;
const { merchant_name: _ignored, ...contents } = buildCartContents({
  cartMandateId: `CART-${id}`,
  paymentRequestId: id,
  payTo,
  amount: 10_000n,
  label: "probe: Agent α -> escrow",
  merchantName: config.hsp.merchantName,
  usdc,
});

const order = await client.createOrder(payTo, { contents });
console.log("create_order", JSON.stringify(order, null, 2));
const prepared = await client.preparePayment(order.flow_id, payer.address);
console.log("prepare_payment", JSON.stringify(prepared, null, 2));
if (!submit) {
  process.exit(0);
}
const typed = prepared.eip712;
const signature = await payer.signTypedData({
  domain: { ...typed.domain, chainId: Number(typed.domain.chainId) },
  types: typed.types,
  primaryType: typed.primaryType,
  message: typed.message,
} as Parameters<typeof payer.signTypedData>[0]);
const mandateJson = await client.finalizePayment(prepared, signature);
console.log("finalize_payment", mandateJson.slice(0, 400));
console.log("submit_payment", JSON.stringify(await client.submitPayment(mandateJson), null, 2));
for (let i = 0; i < 60; i++) {
  await new Promise(resolve => setTimeout(resolve, 3000));
  const status = await client.queryPayment(order.payment_request_id ?? id);
  console.log("query_payment", JSON.stringify(status));
  if (["payment-safe", "payment-finalized", "payment-failed"].includes(status.status)) {
    break;
  }
}
