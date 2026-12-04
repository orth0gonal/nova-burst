import { hashTypedData } from "viem";
import { describe, expect, it } from "vitest";

import type { McpPrepared } from "../server/hsp/mcp-client";
import { checkPrepared } from "../server/payments";
import { authorizationTypedData, USDC_DEPLOYMENTS } from "../src/payment/eip3009";

const payer = "0x54c834B5C29a3f20083aa7064F3e87bE7bd636D2" as const;
const payTo = "0x6c36Cd2b24c186Ddf2B2b96451e6ABb8bB053E3d" as const;

/** Shape of a real prepare_payment result from the QA MCP (2026-12-04). */
function prepared(overrides: Record<string, string> = {}, total = "10080"): McpPrepared {
  const message = {
    from: payer,
    to: payTo,
    value: total,
    validAfter: "0",
    validBefore: "1796379966",
    nonce: "0x45a55f2b044c90fa216547b6754b01918ff73d736d42602e0566cc20c38c72ca",
    ...overrides,
  };
  return {
    eip712: {
      domain: { chainId: "0xaa36a7", name: "USDC", verifyingContract: USDC_DEPLOYMENTS.sepolia.address, version: "2" },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message,
    },
    cart_hash: "1306f2c8",
    token_total_raw: total,
    quote_expires_at: "2026-12-04T09:31:06Z",
    payment_payload: {},
    payment_mandate_contents: {},
  };
}

describe("HSP Agentic Payment MCP quotes", () => {
  it("turns the prepared message into the authorization our wallets sign", () => {
    const p = prepared();
    const auth = checkPrepared(p, payer, payTo, 10_000n);
    expect(auth.value).toBe("10080");
    // Signing our typed data must equal signing exactly what HSP returned.
    const ours = hashTypedData(authorizationTypedData(USDC_DEPLOYMENTS.sepolia, auth));
    const theirs = hashTypedData({
      domain: { ...p.eip712.domain, chainId: Number(p.eip712.domain.chainId) },
      types: p.eip712.types,
      primaryType: "TransferWithAuthorization",
      message: p.eip712.message,
    } as Parameters<typeof hashTypedData>[0]);
    expect(ours).toBe(theirs);
  });

  it("rejects a quote that pays someone else or charges too much", () => {
    expect(() => checkPrepared(prepared({ to: payer }), payer, payTo, 10_000n)).toThrow(/does not match/);
    expect(() => checkPrepared(prepared({ value: "999" }), payer, payTo, 10_000n)).toThrow(/does not match/);
    expect(() => checkPrepared(prepared({}, "9000"), payer, payTo, 10_000n)).toThrow(/outside/);
    expect(() => checkPrepared(prepared({}, "210000"), payer, payTo, 10_000n)).toThrow(/outside/);
  });
});
