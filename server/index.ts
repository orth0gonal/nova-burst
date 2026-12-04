/**
 * Nova Burst settlement agent: an HTTP service the game talks to for every
 * HSP payment (terms → mandate → settlement) and for on-chain match records.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { z } from "zod";

import { networkClients, usdcBalances } from "./chain";
import { loadConfig } from "./config";
import { canonicalJson } from "./hsp/canonical";
import { PaymentEngine, type PaymentRecord } from "./payments";
import { RegistryWriter } from "./registry";

const config = loadConfig();
const net = networkClients(config.paymentNetwork, config.rpc[config.paymentNetwork]);
const engine = new PaymentEngine(config, net);
const registry = config.registryAddress
  ? new RegistryWriter(config.registryAddress, config.keys.settlement, net, config.rpc[net.network])
  : undefined;

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(a => a as `0x${string}`);
const amount = z.string().regex(/^\d+$/).transform(v => BigInt(v));
const purpose = z.enum(["stake", "item", "pot-payout", "bonus", "refund", "reward", "fund-agent", "withdraw"]);

const TermsBody = z.object({
  from: address,
  to: address,
  amount,
  purpose,
  memo: z.string().max(200),
  matchId: z.string().max(80).optional(),
});
const MandateBody = z.object({ signature: z.string().regex(/^0x[0-9a-fA-F]+$/).transform(s => s as `0x${string}`) });
const AgentPayBody = TermsBody.omit({ from: true }).extend({
  agent: z.string().regex(/^(settlement|treasury|bot[1-3])$/),
});
const PermitBody = z.object({
  owner: address,
  spender: address,
  value: z.string().regex(/^\d+$/),
  nonce: z.string().regex(/^\d+$/),
  deadline: z.string().regex(/^\d+$/),
});
const SignedPermitBody = z.object({
  permit: PermitBody,
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/).transform(s => s as `0x${string}`),
});
/** Spending mandate a player opens: at most 50 USDC for at most 24 hours. */
const MandateTermsBody = z.object({
  owner: address,
  budget: amount.refine(v => v > 0n && v <= 50_000_000n, "budget must be 0–50 USDC"),
  ttlSeconds: z.coerce.bigint().refine(v => v >= 300n && v <= 86_400n, "ttl must be 5 min – 24 h"),
});
const MandatePayBody = TermsBody.omit({ from: true }).extend({ owner: address, matchId: z.string().min(1).max(80) });
const MatchBody = z.object({ matchId: z.string().min(1).max(80), participants: z.array(address).max(8) });
const RecordBody = z.object({
  winner: address.optional(),
  plan: z.unknown(),
  pot: amount,
  bonus: amount,
  totalItemSpend: amount,
});

/** JSON view of a payment for the game client. */
function view(r: PaymentRecord): Record<string, unknown> {
  return {
    id: r.id,
    cartMandateId: r.cartMandateId,
    matchId: r.matchId,
    purpose: r.purpose,
    memo: r.memo,
    from: r.from,
    to: r.to,
    amount: r.amount,
    state: r.state,
    txHash: r.txHash,
    explorerUrl: r.txHash ? `${net.usdc.explorerTx}${r.txHash}` : undefined,
    error: r.error,
    executor: r.executor,
    gateway: r.gateway,
    cartMandate: r.cartMandate,
    kind: r.kind,
    authorization: r.authorization,
  };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 200_000) {
      throw new HttpError(413, "body too large");
    }
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(400, "invalid request", result.error.flatten());
  }
  return result.data;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text);
}

function requireMandates(): NonNullable<PaymentEngine["mandates"]> {
  if (!engine.mandates) {
    throw new HttpError(503, "spending mandates are not enabled (MANDATE_ADDRESS empty)");
  }
  return engine.mandates;
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;

  if (req.method === "GET" && path === "/api/config") {
    send(res, 200, {
      network: net.network,
      chainId: net.usdc.chainId,
      usdc: net.usdc,
      merchantName: config.hsp.merchantName,
      hspGateway: { url: config.hsp.gatewayUrl, live: config.hsp.live, execution: config.hsp.execution },
      agents: {
        escrow: engine.agents.settlement.address,
        treasury: engine.agents.treasury.address,
        bots: engine.agents.bots.map(b => b.address),
        relayer: engine.relayerAddress,
      },
      mandate: engine.mandates
        ? { address: engine.mandates.address, explorer: `${net.usdc.explorerAddress}${engine.mandates.address}` }
        : undefined,
      registry: registry
        ? { address: registry.address, chainId: net.usdc.chainId, explorer: `${net.usdc.explorerAddress}${registry.address}` }
        : undefined,
    });
    return;
  }
  if (req.method === "GET" && path === "/api/balances") {
    const list = (url.searchParams.get("addresses") ?? "").split(",").filter(Boolean);
    const addrs = parse(z.array(address).max(16), list);
    send(res, 200, { balances: await usdcBalances(net, addrs) });
    return;
  }
  if (req.method === "GET" && path === "/api/payments") {
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).slice(0, 100);
    send(res, 200, { payments: engine.getRecords(ids).map(view) });
    return;
  }
  if (req.method === "POST" && path === "/api/matches") {
    const body = parse(MatchBody, await readJson(req));
    await engine.openMatch(body.matchId, body.participants);
    send(res, 200, { ok: true });
    return;
  }
  const mandateRead = /^\/api\/mandates\/(0x[0-9a-fA-F]{40})$/.exec(path);
  if (req.method === "GET" && mandateRead) {
    send(res, 200, await requireMandates().view(mandateRead[1] as `0x${string}`));
    return;
  }
  if (req.method === "POST" && path === "/api/mandates/terms") {
    const body = parse(MandateTermsBody, await readJson(req));
    send(res, 200, { permit: await requireMandates().openTerms(body.owner, body.budget, body.ttlSeconds) });
    return;
  }
  if (req.method === "POST" && path === "/api/mandates/revoke-terms") {
    const body = parse(z.object({ owner: address }), await readJson(req));
    send(res, 200, { permit: await requireMandates().revokeTerms(body.owner) });
    return;
  }
  if (req.method === "POST" && (path === "/api/mandates" || path === "/api/mandates/revoke")) {
    const body = parse(SignedPermitBody, await readJson(req));
    const service = requireMandates();
    try {
      const txHash =
        path === "/api/mandates"
          ? await service.open(body.permit, body.signature)
          : await service.revoke(body.permit, body.signature);
      const mandate = await service.view(body.permit.owner);
      send(res, 200, { txHash, explorerUrl: `${net.usdc.explorerTx}${txHash}`, mandate });
    } catch (err) {
      throw new HttpError(422, (err as Error).message);
    }
    return;
  }
  if (req.method === "POST" && path === "/api/mandates/pay") {
    const body = parse(MandatePayBody, await readJson(req));
    try {
      send(res, 200, view(await engine.mandatePay(body)));
    } catch (err) {
      throw new HttpError(422, (err as Error).message);
    }
    return;
  }
  if (req.method === "POST" && path === "/api/terms") {
    const body = parse(TermsBody, await readJson(req));
    send(res, 200, view(await engine.issueTerms(body)));
    return;
  }
  const mandate = /^\/api\/payments\/([\w-]+)\/mandate$/.exec(path);
  if (req.method === "POST" && mandate) {
    const body = parse(MandateBody, await readJson(req));
    send(res, 200, view(await engine.submitMandate(mandate[1], body.signature)));
    return;
  }
  if (req.method === "POST" && path === "/api/agents/pay") {
    const body = parse(AgentPayBody, await readJson(req));
    try {
      send(res, 200, view(await engine.agentPay({ ...body, agent: body.agent as "settlement" })));
    } catch (err) {
      throw new HttpError(422, (err as Error).message);
    }
    return;
  }
  const rec = /^\/api\/matches\/([\w-]+)\/record$/.exec(path);
  if (req.method === "POST" && rec) {
    if (!registry) {
      throw new HttpError(503, "registry not deployed (REGISTRY_ADDRESS empty)");
    }
    const body = parse(RecordBody, await readJson(req));
    const matchId = rec[1];
    await engine.awaitBroadcast(matchId);
    const txs = engine
      .getRecords(engine.matchPaymentIds(matchId))
      .map(r => r.txHash)
      .filter((h): h is `0x${string}` => h !== undefined);
    const result = await registry.record({
      matchId,
      winner: body.winner,
      planJson: canonicalJson(body.plan),
      pot: body.pot,
      bonus: body.bonus,
      totalItemSpend: body.totalItemSpend,
      paymentChainId: net.usdc.chainId,
      paymentTxs: txs,
    });
    send(res, 200, {
      ...result,
      paymentTxCount: txs.length,
      explorerUrl: `${net.usdc.explorerTx}${result.txHash}`,
    });
    return;
  }
  throw new HttpError(404, "not found");
}

/**
 * CORS for the hosted game: an https page on an allowed origin may call this
 * agent on localhost. Chrome's Private Network Access asks a public page for
 * explicit consent (`Access-Control-Allow-Private-Network`) before reaching
 * a loopback address.
 */
function applyCors(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = req.headers.origin;
  if (origin && config.allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type");
    res.setHeader("Access-Control-Max-Age", "600");
    if (req.headers["access-control-request-private-network"] === "true") {
      res.setHeader("Access-Control-Allow-Private-Network", "true");
    }
  }
  if (req.method === "OPTIONS") {
    res.writeHead(origin && config.allowedOrigins.includes(origin) ? 204 : 403);
    res.end();
    return true;
  }
  return false;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Refuse requests a hostile page could forge from the operator's browser:
 * - a Host other than loopback (DNS rebinding),
 * - an Origin that is not allowed (browsers send Origin on cross-site POSTs,
 *   including "simple" ones that skip the CORS preflight),
 * - a POST that is not JSON (forces the preflight for any cross-site POST).
 */
function rejectForged(req: IncomingMessage, res: ServerResponse): boolean {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  const origin = req.headers.origin;
  const contentType = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  let reason: string | undefined;
  if (!LOCAL_HOSTS.has(host)) {
    reason = "host not allowed";
  } else if (origin && !config.allowedOrigins.includes(origin)) {
    reason = "origin not allowed";
  } else if (req.method === "POST" && contentType !== "application/json") {
    reason = "content-type must be application/json";
  }
  if (!reason) {
    return false;
  }
  console.warn(JSON.stringify({ level: "warn", msg: "request refused", reason, host, origin, path: req.url }));
  send(res, 403, { error: reason });
  return true;
}

const server = createServer((req, res) => {
  if (rejectForged(req, res) || applyCors(req, res)) {
    return;
  }
  route(req, res).catch((err: unknown) => {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
    if (status >= 500) {
      console.error(JSON.stringify({ level: "error", msg: "request failed", path: req.url, err: message }));
    }
    send(res, status, { error: message, details: err instanceof HttpError ? err.details : undefined });
  });
});

server.listen(config.port, "127.0.0.1", () => {
  console.log(
    JSON.stringify({
      level: "info",
      msg: "settlement agent listening",
      port: config.port,
      network: net.network,
      hspGatewayLive: config.hsp.live,
      hspExecution: config.hsp.execution,
      registry: config.registryAddress ?? null,
      mandate: config.mandateAddress ?? null,
      escrow: engine.agents.settlement.address,
    }),
  );
});
