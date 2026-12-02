import { createHmac, randomBytes } from "node:crypto";

import type { CartMandate } from "./cart-mandate";
import { canonicalJson, sha256Hex } from "./canonical";

/** HSP merchant gateway envelope. */
interface Envelope<T> {
  readonly code: number;
  readonly msg: string;
  readonly data?: T;
}

/** Response of `POST /api/v1/merchant/orders`. */
export interface CreateOrderResult {
  readonly payment_request_id: string;
  readonly payment_url: string;
  readonly multi_pay: boolean;
}

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Client for the HSP (HashKey Merchant) gateway: HMAC-SHA256 signed requests
 * per the official authentication spec.
 */
export class HspMerchantClient {
  constructor(
    private readonly baseUrl: string,
    private readonly appKey: string,
    private readonly appSecret: string,
  ) {}

  /** Register a Cart Mandate (one-time order) with the gateway. */
  async createOrder(cartMandate: CartMandate): Promise<CreateOrderResult> {
    return this.request<CreateOrderResult>("POST", "/api/v1/merchant/orders", "", {
      cart_mandate: cartMandate,
    });
  }

  /** Query payment records for a payment request. */
  async queryPayment(paymentRequestId: string): Promise<unknown> {
    return this.request("GET", "/api/v1/merchant/payments", `payment_request_id=${encodeURIComponent(paymentRequestId)}`);
  }

  private async request<T>(method: "GET" | "POST", path: string, query: string, body?: unknown): Promise<T> {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = randomBytes(16).toString("hex");
    const bodyText = body === undefined ? "" : canonicalJson(body);
    const bodyHash = body === undefined ? "" : sha256Hex(bodyText);
    const message = [method, path, query, bodyHash, timestamp, nonce].join("\n");
    const signature = createHmac("sha256", this.appSecret).update(message).digest("hex");
    const url = `${this.baseUrl}${path}${query ? `?${query}` : ""}`;
    const response = await fetch(url, {
      method,
      headers: {
        "content-type": "application/json",
        "X-App-Key": this.appKey,
        "X-Signature": signature,
        "X-Timestamp": timestamp,
        "X-Nonce": nonce,
      },
      body: body === undefined ? undefined : bodyText,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let envelope: Envelope<T>;
    try {
      envelope = JSON.parse(text) as Envelope<T>;
    } catch {
      throw new Error(`HSP gateway HTTP ${response.status}: non-JSON response (${text.slice(0, 80)})`);
    }
    if (envelope.code !== 0 || envelope.data === undefined) {
      throw new Error(`HSP gateway error ${envelope.code}: ${envelope.msg}`);
    }
    return envelope.data;
  }
}
