// The fetch every UniFi router calls the API with. It sees each response before the framework
// reads it, so it can hide credentials in read results and reshape UniFi's error bodies.
import { declaredErrorStatuses } from "./document.ts";

/** The UniFi APIs this app mounts. */
export type Api = "siteManager" | "network" | "protect" | "innerspace" | "mobility";

/**
 * Credentials that read results hide: a GET whose path matches gets each listed key, at any depth,
 * set to "<hidden>". Writes that create a credential return it, because the caller asked for it.
 */
const hiddenFields: readonly { api: Api; path: RegExp; keys: readonly string[] }[] = [
  { api: "network", path: /\/wifi\/broadcasts(\/|$)/, keys: ["passphrase"] },
  { api: "network", path: /\/hotspot\/guests(\/|$)/, keys: ["password"] },
  { api: "network", path: /\/hotspot\/vouchers(\/|$)/, keys: ["code"] },
  { api: "protect", path: /\/cameras\/[^/]+\/rtsps-stream$/, keys: ["high", "medium", "low", "package"] },
];

const hide = (value: unknown, keys: ReadonlySet<string>): unknown => {
  if (Array.isArray(value)) return value.map((item) => hide(item, keys));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      keys.has(key) && item !== null && typeof item !== "object" ? "<hidden>" : hide(item, keys),
    ]),
  );
};

const requestUrl = (input: string | URL | Request) =>
  new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
const requestMethod = (input: string | URL | Request, init?: RequestInit) =>
  (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();

const isJson = (response: Response) => /^application\/(?:[\w.-]+\+)?json\b/i.test(response.headers.get("content-type") ?? "");
const jsonResponse = (body: unknown, response: Response, status = response.status) => {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status, statusText: response.statusText, headers });
};

/**
 * UniFi answers errors as { code, message, ... }. The framework adds an error's detail to its message
 * only in the { error: { code, message } } shape, so a 403 would otherwise read "could not identify
 * the cause".
 */
const nestedError = async (response: Response) => {
  const text = await response.text();
  try {
    const body = JSON.parse(text) as { code?: unknown; message?: unknown };
    if (typeof body.code === "string" && body.code !== "")
      return jsonResponse({ error: { code: body.code, ...(typeof body.message === "string" ? { message: body.message } : {}) } }, response);
  } catch {}
  return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
};

const connectorApis: readonly Api[] = ["network", "protect", "innerspace"];

/** Seconds to wait before retrying a 429: Retry-After in seconds or as a date, else the body's "retry after 5.37s". */
const retryAfterSeconds = (response: Response, message: string | undefined, now: number) => {
  const header = response.headers.get("retry-after")?.trim();
  if (header !== undefined && /^\d+$/.test(header)) return Math.max(1, Number(header));
  const date = header === undefined ? NaN : Date.parse(header);
  if (Number.isFinite(date)) return Math.max(1, Math.ceil((date - now) / 1000));
  const stated = message?.match(/retry after\s+(\d+(?:\.\d+)?)\s*s/i);
  return stated ? Math.max(1, Math.ceil(Number(stated[1]))) : undefined;
};

/**
 * The message for a UniFi error response on a declared status. Network answers
 * { statusCode, statusName, code, message, ... }, api.ui.com answers { code, message, httpStatusCode },
 * and the connector answers a bare text/plain 404 when the application isn't installed or running.
 */
export const uniFiMessage = async (response: Response, api: Api, now = Date.now()): Promise<string> => {
  const text = await response.text();
  let body: { message?: unknown; code?: unknown; statusName?: unknown } | undefined;
  if (isJson(response))
    try {
      body = JSON.parse(text);
    } catch {}
  const stated = typeof body?.message === "string" && body.message !== "" ? body.message : undefined;
  const code = [body?.statusName, body?.code].filter((part): part is string => typeof part === "string" && part !== "").join(", ");
  const reason = stated === undefined ? undefined : code === "" ? stated : `${stated} (${code})`;
  const connector = connectorApis.includes(api);
  if (response.status === 429) {
    const seconds = retryAfterSeconds(response, stated, now);
    const limit = connector ? "The Cloud Connector allows 100 requests a minute per console" : "UniFi's Site Manager API limits requests per minute";
    return `${reason ?? "Rate limit exceeded (rate_limit)"}. ${limit}; retry after ${seconds === undefined ? "about a minute" : `${seconds} second${seconds === 1 ? "" : "s"}`}.`;
  }
  if (response.status === 408)
    return `${reason ?? "Device connection timeout"}. The console didn't answer within the Cloud Connector's 25 seconds; check that it is online in siteManager.hostsSites.listHosts, then retry.`;
  if (reason !== undefined) return reason;
  if (connector && response.status === 404 && (response.headers.get("content-type") ?? "").startsWith("text/plain"))
    return `${api} isn't installed or running on this console (the Cloud Connector answered 404). siteManager.hostsSites.listHosts shows each console's applications under reportedState.controllers.`;
  return `UniFi answered HTTP ${response.status} without a readable error message.`;
};

/** Wraps `base` for one API's router, rewriting responses before the framework reads them. */
export const uniFiFetch =
  (base: typeof fetch, api: Api): typeof fetch =>
  async (input, init) => {
    const response = await base(input, init);
    // document.ts declares these statuses as UniFiError on every operation, so Executor shows the message.
    if (declaredErrorStatuses.includes(response.status))
      return jsonResponse({ _tag: "UniFiError", message: await uniFiMessage(response, api) }, response);
    if (!response.ok) return isJson(response) ? nestedError(response) : response;
    if (requestMethod(input, init) !== "GET") {
      // Network answers its deletes with 200, a JSON content type and an empty body, which the
      // framework can't parse. An empty success body means there is nothing to return.
      if (response.status === 204) return response;
      const text = await response.text();
      if (text.trim() === "") return new Response(null, { status: 204, statusText: response.statusText, headers: response.headers });
      return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
    }
    const path = requestUrl(input).pathname;
    const rule = hiddenFields.find((r) => r.api === api && r.path.test(path));
    if (!rule || !isJson(response)) return response;
    return jsonResponse(hide(await response.json(), new Set(rule.keys)), response);
  };
