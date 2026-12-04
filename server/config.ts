import { readFileSync } from "node:fs";

import { z } from "zod";

import type { PaymentNetwork } from "../src/payment/eip3009";

const hexKey = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected 0x-prefixed 32-byte hex key");

const EnvSchema = z.object({
  SETTLEMENT_AGENT_KEY: hexKey,
  TREASURY_AGENT_KEY: hexKey,
  BOT1_KEY: hexKey,
  BOT2_KEY: hexKey,
  BOT3_KEY: hexKey,
  PAYMENT_CHAIN: z.enum(["sepolia", "hashkey-testnet"]).default("sepolia"),
  SEPOLIA_RPC: z.string().url().default("https://ethereum-sepolia-rpc.publicnode.com"),
  HSK_TESTNET_RPC: z.string().url().default("https://testnet.hsk.xyz"),
  HSP_GATEWAY_URL: z.string().url().default("https://merchant-qa.hashkeymerchant.com"),
  HSP_APP_KEY: z.string().default(""),
  HSP_APP_SECRET: z.string().default(""),
  HSP_MERCHANT_KEY_PATH: z.string().default(".secrets/merchant_private_key.pem"),
  HSP_MERCHANT_NAME: z.string().default("Nova Burst"),
  /** HSP Agentic Payment MCP server (signs orders for hackathon teams). */
  HSP_MCP_URL: z.string().url().default("https://mcp-qa.hashkeymerchant.com/"),
  /**
   * Who executes signed payments: `gateway` (HSP pay-mandate with our merchant
   * app key), `mcp` (HSP Agentic Payment MCP, no app key), `relay` (our
   * settlement agent) or `auto` (gateway when app key and secret are set,
   * otherwise mcp).
   */
  HSP_EXECUTION: z.enum(["auto", "gateway", "mcp", "relay"]).default("auto"),
  REGISTRY_ADDRESS: z
    .string()
    .regex(/^(0x[0-9a-fA-F]{40})?$/)
    .default(""),
  MANDATE_ADDRESS: z
    .string()
    .regex(/^(0x[0-9a-fA-F]{40})?$/)
    .default(""),
  SERVER_PORT: z.coerce.number().int().default(8787),
  /** Browser origins allowed to call the agent (the hosted game uses the local agent). */
  ALLOWED_ORIGINS: z.string().default("http://localhost:5173,http://127.0.0.1:5173,https://nova-burst-xi.vercel.app"),
});

/** Validated server configuration. */
export interface ServerConfig {
  readonly keys: {
    readonly settlement: `0x${string}`;
    readonly treasury: `0x${string}`;
    readonly bots: readonly `0x${string}`[];
  };
  readonly paymentNetwork: PaymentNetwork;
  readonly rpc: Record<PaymentNetwork, string>;
  readonly hsp: {
    readonly gatewayUrl: string;
    readonly appKey: string;
    readonly appSecret: string;
    readonly merchantName: string;
    readonly mcpUrl: string;
    /** PEM of the secp256k1 merchant key, if present. */
    readonly merchantKeyPem: string | undefined;
    /** True when gateway credentials are configured. */
    readonly live: boolean;
    /** Resolved executor for signed (EIP-3009) payments. */
    readonly execution: HspExecution;
  };
  readonly registryAddress: `0x${string}` | undefined;
  /** NovaMandate contract on the payment network (one-signature spending mandates). */
  readonly mandateAddress: `0x${string}` | undefined;
  readonly port: number;
  readonly allowedOrigins: readonly string[];
}

/** Executor for signed payments. */
export type HspExecution = "gateway" | "mcp" | "relay";

function resolveExecution(mode: "auto" | HspExecution, live: boolean): HspExecution {
  if (mode === "gateway" && !live) {
    throw new Error("HSP_EXECUTION=gateway needs HSP_APP_KEY and HSP_APP_SECRET");
  }
  return mode === "auto" ? (live ? "gateway" : "mcp") : mode;
}

/** Load `.env` (no dotenv dependency) and validate it. */
export function loadConfig(envPath = ".env"): ServerConfig {
  const fileVars: Record<string, string> = {};
  try {
    for (const line of readFileSync(envPath, "utf8").split("\n")) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match) {
        fileVars[match[1]] = match[2];
      }
    }
  } catch (err) {
    throw new Error(`Cannot read ${envPath}: ${(err as Error).message}`);
  }
  const env = EnvSchema.parse({ ...fileVars, ...process.env });
  let merchantKeyPem: string | undefined;
  try {
    merchantKeyPem = readFileSync(env.HSP_MERCHANT_KEY_PATH, "utf8");
  } catch {
    merchantKeyPem = undefined;
  }
  return {
    keys: {
      settlement: env.SETTLEMENT_AGENT_KEY as `0x${string}`,
      treasury: env.TREASURY_AGENT_KEY as `0x${string}`,
      bots: [env.BOT1_KEY, env.BOT2_KEY, env.BOT3_KEY] as `0x${string}`[],
    },
    paymentNetwork: env.PAYMENT_CHAIN,
    rpc: { sepolia: env.SEPOLIA_RPC, "hashkey-testnet": env.HSK_TESTNET_RPC },
    hsp: {
      gatewayUrl: env.HSP_GATEWAY_URL,
      appKey: env.HSP_APP_KEY,
      appSecret: env.HSP_APP_SECRET,
      merchantName: env.HSP_MERCHANT_NAME,
      mcpUrl: env.HSP_MCP_URL,
      merchantKeyPem,
      live: env.HSP_APP_KEY !== "" && env.HSP_APP_SECRET !== "",
      execution: resolveExecution(env.HSP_EXECUTION, env.HSP_APP_KEY !== "" && env.HSP_APP_SECRET !== ""),
    },
    registryAddress: env.REGISTRY_ADDRESS ? (env.REGISTRY_ADDRESS as `0x${string}`) : undefined,
    mandateAddress: env.MANDATE_ADDRESS ? (env.MANDATE_ADDRESS as `0x${string}`) : undefined,
    port: env.SERVER_PORT,
    allowedOrigins: env.ALLOWED_ORIGINS.split(",").map(o => o.trim().replace(/\/$/, "")).filter(Boolean),
  };
}
