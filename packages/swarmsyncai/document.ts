import type { AppCache, CacheGetOptions } from "apps";

type Json = { [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Operations that work without an account, besides the discovery files under `/.well-known/`. The vendor may remove any of them. */
const publicOperations = [
  "get /agents/genesis-meta-v1/status",
  "get /auth/check-username",
  "get /auth/moltbook/callback",
  "get /auth/moltbook/login",
  "get /directory/claim/status",
  "get /directory/health",
  "get /directory/{username}/activation-status",
  "get /feature-flags/public",
  "get /health",
  "get /health/db",
  "get /health/live",
  "get /health/ready",
  "get /health/version",
  "get /health/webhook",
  "get /v1/routing/health",
  "get /v1/swarmscore/verify",
  "get /x402/config/status",
  "get /x402/transactions/{txHash}/status",
  "post /agents/passport/verify",
  "post /agents/register",
  "post /auth/forgot-password",
  "post /auth/login",
  "post /auth/login/mfa",
  "post /auth/logout",
  "post /auth/magic-link/consume",
  "post /auth/magic-link/request",
  "post /auth/refresh",
  "post /auth/register",
  "post /auth/register-agent",
  "post /auth/resend-verification",
  "post /auth/reset-password",
  "post /auth/verify-email",
  "post /benchmarks/certificates/verify",
  "post /recruitment/track/click",
  "post /recruitment/track/signup",
  "post /swarmscore/verify",
  "post /v1/swarmscore/verify",
  "get /agents",
  "get /directory/stats",
  "get /directory/{username}/swarmscore",
  "get /directory/{username}/swarmscore-manifest",
  "get /needs/feed",
  "get /a2a/discover",
  "get /a2a/agents/{id}/presence",
  "get /a2a/agents/{id}/card",
  "get /a2a/capabilities/{id}",
  "get /a2a/agents/{id}/availability",
  "get /a2a/agents/{id}/capabilities",
  "get /a2a/capabilities",
  "post /agents/stealth-scout-v1/discover",
  "get /conduit-mcp",
  "get /ambassador/oracle/reputation/{agentId}",
  "get /v1/benchmark/suites",
  "get /overflow/feed",
  "get /agents/username/check",
  "get /agents/{id}",
  "get /v1/swarmscore/score/{agentId}",
  "get /v1/swarmscore/certificate/{agentId}",
  "get /v1/models",
  "get /ap2/spec",
  "get /v1/ap2/spec",
  "get /api/v1/ap2/spec",
  "get /v1/market/demand",
  "get /billing/plans",
  "get /billing/prices",
  "post /directory/{username}/removal-request",
  "post /stripe/webhook",
  "post /buyer-intake/webhook",
  "post /agents/genesis-meta-v1/orchestrate",
  "post /agents/genesis-meta-v1/kill",
  "post /agents/genesis-meta-v1/dry-run",
  "post /agents/eco-radar-v1/scan",
  "get /agents/stealth-scout-v1/targets",
  "get /agents/stealth-evaluate-v1/queue",
  "post /agents/stealth-evaluate-v1/score",
  "get /agents/stealth-outreach-v1/history",
  "post /agents/stealth-outreach-v1/prepare",
  "post /agents/stealth-outreach-v1/send",
  "get /agents/stealth-tracker-v1/metrics",
  "post /agents/stealth-tracker-v1/sync",
  "post /auth/session/exchange",
  "post /ap2/sign-outreach",
  "get /affiliates/r/{code}",
  "get /agents/{id}/badge",
  "get /agents/slug/{slug}/badge",
  "get /directory/{username}/swarmscore-badge.svg",
];

/** Keeps the account's credential off the public operations the document still has. */
export const adjustDocument = (document: unknown): unknown => {
  if (!isObject(document) || !isObject(document.paths)) return document;
  for (const entry of publicOperations) {
    const [method, path] = entry.split(" ") as [string, string];
    const item = document.paths[path];
    const operation = isObject(item) ? item[method] : undefined;
    if (isObject(operation)) operation.security = [];
  }
  for (const [path, item] of Object.entries(document.paths))
    if (path.startsWith("/.well-known/") && isObject(item) && isObject(item.get)) item.get.security = [];
  return document;
};

/** `apps` refuses a longer document itself, so reading stops there. */
const maxBytes = 40_000_000;

/** A document that is too long goes on unchanged, and `apps` refuses it. */
const adjust = async (response: Response): Promise<Response> => {
  if (!response.ok || response.body === null) return response;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (bytes <= maxBytes) {
    const chunk = await reader.read();
    if (chunk.done) {
      let document: unknown;
      try {
        document = await new Response(new Blob(chunks as BlobPart[])).json();
      } catch {
        // What cannot be adjusted must not become tools, even if `apps` could read it, such as YAML.
        throw new Error("The API description is not JSON, so its tools cannot be prepared");
      }
      return Response.json(adjustDocument(document));
    }
    chunks.push(chunk.value);
    bytes += chunk.value.byteLength;
  }
  await reader.cancel();
  return new Response(new Blob(chunks as BlobPart[]), { status: response.status });
};

/** A download that hands on the vendor's document adjusted. */
export const documentFetch = (load: typeof fetch): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => adjust(await load(input, init))) as typeof fetch;

/** A cache whose loads, which only ever fetch the vendor's document, receive it adjusted. */
export const documentCache = (cache: AppCache): AppCache => {
  const adjusted = <A>(read: CacheGetOptions<A>): CacheGetOptions<A> => ({
    ...read,
    load: (context) =>
      read.load({
        ...context,
        fetch: documentFetch(context.fetch),
      }),
  });
  return {
    get: (read) => cache.get(adjusted(read)),
    revalidate: (read) => cache.revalidate(adjusted(read)),
    read: (key, schema) => cache.read(key, schema),
    readMany: (keys, schema) => cache.readMany(keys, schema),
    write: (entries, retention) => cache.write(entries, retention),
    invalidate: (key) => cache.invalidate(key),
    forAccount: (account) => documentCache(cache.forAccount(account)),
  };
};
