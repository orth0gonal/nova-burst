import { createHmac, randomBytes } from "node:crypto";

import type { CartMandate } from "./cart-mandate";
import { canonicalJson, sha256Hex } from "./canonical";
import type { PaymentMandate } from "./payment-mandate";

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

/** Fee quote from `POST /api/v1/payment/estimate-fee`. */
export interface FeeQuote {
  readonly chain_id?: number;
  /** Amount to authorize, in token base units, including any fees. */
  readonly token_total_raw: string;
  readonly token_total?: string;
}

/** Response of `POST /api/v1/payment/pay-mandate`. */
export interface PayMandateResult {
  readonly metadata?: { readonly status?: string };
}

/** Payment record of `GET /api/v1/merchant/payments` (subset we use). */
export interface GatewayPayment {
  readonly payment_request_id: string;
  readonly flow_id?: string;
  readonly status: string;
  readonly status_reason?: string | null;
  readonly tx_signature?: string;
  readonly payer_address?: string;
  readonly to_pay_address?: string;
  readonly pay_amount?: string;
}

/** Gateway error with its numeric code (e.g. 30043 = quote expired). */
export class HspGatewayError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(`HSP gateway error ${code}: ${message}`);
  }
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

  /** Query the payment record of a payment request. */
  async queryPayment(paymentRequestId: string): Promise<GatewayPayment> {
    return this.request<GatewayPayment>(
      "GET",
      "/api/v1/merchant/payments",
      `payment_request_id=${encodeURIComponent(paymentRequestId)}`,
    );
  }

  /** Payer side: quote the amount to authorize for a payment payload (signature may be empty). */
  async estimateFee(paymentPayload: string, paymentRequestId: string): Promise<FeeQuote> {
    return this.payerRequest<FeeQuote>("/api/v1/payment/estimate-fee", {
      payment_payload: paymentPayload,
      payment_request_id: paymentRequestId,
    });
  }

  /** Payer side: submit a signed payment mandate; the gateway verifies and broadcasts it. */
  async payMandate(flowId: string, paymentMandate: PaymentMandate): Promise<PayMandateResult> {
    return this.payerRequest<PayMandateResult>("/api/v1/payment/pay-mandate", {
      flow_id: flowId,
      payment_mandate: paymentMandate,
    });
  }

  /**
   * Payer-side endpoints, as the official checkout calls them: plain JSON,
   * no HMAC (the payment mandate itself carries the authorization).
   */
  private async payerRequest<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return this.unwrap<T>(response);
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
    return this.unwrap<T>(response);
  }

  private async unwrap<T>(response: Response): Promise<T> {
    const text = await response.text();
    let envelope: Envelope<T>;
    try {
      envelope = JSON.parse(text) as Envelope<T>;
    } catch {
      throw new Error(`HSP gateway HTTP ${response.status}: non-JSON response (${text.slice(0, 80)})`);
    }
    if (envelope.code !== 0) {
      throw new HspGatewayError(envelope.code, envelope.msg);
    }
    if (envelope.data === undefined) {
      return {} as T;
    }
    return envelope.data;
  }
}
