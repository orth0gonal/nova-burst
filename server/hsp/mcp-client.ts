/**
 * Client for HashKey's "HSP Agentic Payment" MCP server (Streamable HTTP,
 * JSON-RPC). The server signs `merchant_authorization` for hackathon teams and
 * attributes each order to the team via `merchant_name`, so no merchant app
 * key is needed. Wallet keys never leave this process; only signatures do.
 */

import type { CartMandateContents } from "./cart-mandate";

const PROTOCOL_VERSION = "2025-03-26";
const REQUEST_TIMEOUT_MS = 30_000;

/** EIP-712 typed data exactly as `prepare_payment` returns it. */
export interface McpTypedData {
  readonly domain: Record<string, unknown>;
  readonly types: Record<string, ReadonlyArray<{ name: string; type: string }>>;
  readonly primaryType: string;
  readonly message: Record<string, unknown>;
}

/** `create_order` result. */
export interface McpOrder {
  readonly flow_id: string;
  readonly payment_url: string;
  readonly payment_request_id: string;
  readonly [key: string]: unknown;
}

/** `prepare_payment` result: the data to sign plus the pieces finalize needs. */
export interface McpPrepared {
  readonly eip712: McpTypedData;
  readonly cart_hash: string;
  readonly token_total_raw: string;
  readonly quote_expires_at: string;
  readonly payment_payload: Record<string, unknown>;
  readonly payment_mandate_contents: Record<string, unknown>;
  readonly [key: string]: unknown;
}

/** `query_payment` result (fields we read). */
export interface McpPaymentStatus {
  readonly status: string;
  readonly merchant_name?: string;
  readonly attribution_verified?: boolean;
  readonly payment?: {
    readonly tx_signature?: string | null;
    readonly status_reason?: string | null;
    readonly pay_amount?: string;
    readonly gas_fee?: string;
  };
}

/** Error returned by an MCP tool (isError) or by JSON-RPC itself. */
export class HspMcpError extends Error {
  constructor(
    readonly tool: string,
    message: string,
  ) {
    super(`${tool}: ${message}`);
    this.name = "HspMcpError";
  }
}

/** Cart contents as `create_order` takes them (merchant_name is set by the server). */
export type McpCartMandate = { readonly contents: Omit<CartMandateContents, "merchant_name"> };

/** Minimal Streamable-HTTP MCP client for the HSP payment tools. */
export class HspMcpClient {
  private sessionId: string | undefined;
  private connecting: Promise<void> | undefined;
  private nextId = 1;

  constructor(
    private readonly url: string,
    private readonly merchantName: string,
  ) {}

  /** Register a one-time order; the server signs it for the team. */
  createOrder(payTo: `0x${string}`, cart: McpCartMandate): Promise<McpOrder> {
    return this.callTool<McpOrder>("create_order", {
      merchant_name: this.merchantName,
      pay_to: payTo,
      cart_mandate: cart,
    });
  }

  /** Lock a quote and get the EIP-712 data the payer must sign. */
  preparePayment(flowId: string, payer: `0x${string}`): Promise<McpPrepared> {
    return this.callTool<McpPrepared>("prepare_payment", { flow_id: flowId, payer, protocol: "eip3009" });
  }

  /** Wrap the wallet signature into a submittable PaymentMandate JSON string. */
  async finalizePayment(prepared: McpPrepared, signature: `0x${string}`): Promise<string> {
    const result = await this.callTool<{ payment_mandate_json: string | Record<string, unknown> }>(
      "finalize_payment",
      {
        signature,
        payment_payload: prepared.payment_payload,
        payment_mandate_contents: prepared.payment_mandate_contents,
        cart_hash: prepared.cart_hash,
      },
    );
    const json = result.payment_mandate_json;
    return typeof json === "string" ? json : JSON.stringify(json);
  }

  /** Hand the PaymentMandate to the gateway; it broadcasts the transfer. */
  submitPayment(paymentMandateJson: string): Promise<Record<string, unknown>> {
    return this.callTool("submit_payment", { payment_mandate_json: paymentMandateJson });
  }

  queryPayment(paymentRequestId: string): Promise<McpPaymentStatus> {
    return this.callTool<McpPaymentStatus>("query_payment", {
      payment_request_id: paymentRequestId,
      expected_merchant_name: this.merchantName,
    });
  }

  getChainConfig(): Promise<Record<string, unknown>> {
    return this.callTool("get_chain_config", {});
  }

  /** Call a tool and parse its JSON text result; reconnects once on a lost session. */
  async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.ensureSession();
      try {
        const result = (await this.rpc("tools/call", { name, arguments: args })) as {
          content?: ReadonlyArray<{ type: string; text?: string }>;
          structuredContent?: unknown;
          isError?: boolean;
        };
        const text = (result.content ?? [])
          .filter(c => c.type === "text")
          .map(c => c.text ?? "")
          .join("\n");
        if (result.isError) {
          throw new HspMcpError(name, text.slice(0, 500) || "tool error");
        }
        if (result.structuredContent !== undefined) {
          return result.structuredContent as T;
        }
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new HspMcpError(name, `non-JSON result: ${text.slice(0, 200)}`);
        }
      } catch (err) {
        if (attempt === 0 && err instanceof SessionLostError) {
          this.sessionId = undefined;
          continue;
        }
        throw err;
      }
    }
  }

  private async ensureSession(): Promise<void> {
    if (this.sessionId) {
      return;
    }
    this.connecting ??= this.initialize().finally(() => {
      this.connecting = undefined;
    });
    await this.connecting;
  }

  private async initialize(): Promise<void> {
    await this.rpc("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "nova-burst-settlement-agent", version: "0.1.0" },
    });
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  private async rpc(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    const message = await this.post({ jsonrpc: "2.0", id, method, params });
    if (!message) {
      throw new HspMcpError(method, "empty response");
    }
    if (message.error) {
      throw new HspMcpError(method, message.error.message ?? JSON.stringify(message.error));
    }
    return message.result;
  }

  private async post(body: Record<string, unknown>): Promise<JsonRpcMessage | undefined> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
    }
    const response = await fetch(this.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) {
      this.sessionId = session;
    }
    const text = await response.text();
    if (response.status === 404 && this.sessionId) {
      throw new SessionLostError();
    }
    if (!response.ok && response.status !== 202) {
      throw new HspMcpError(String(body.method), `HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    if (!("id" in body) || text.trim() === "") {
      return undefined;
    }
    return parseMessage(text, body.id as number);
  }
}

interface JsonRpcMessage {
  readonly id?: number;
  readonly result?: unknown;
  readonly error?: { message?: string };
}

class SessionLostError extends Error {}

/** Read the JSON-RPC response from a plain JSON body or an SSE stream. */
function parseMessage(text: string, id: number): JsonRpcMessage | undefined {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as JsonRpcMessage;
  }
  for (const line of trimmed.split("\n")) {
    if (!line.startsWith("data:")) {
      continue;
    }
    const message = JSON.parse(line.slice(5).trim()) as JsonRpcMessage;
    if (message.id === id) {
      return message;
    }
  }
  return undefined;
}
