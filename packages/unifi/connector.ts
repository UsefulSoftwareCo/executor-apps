// The fetch every UniFi router calls the API with. It sees each response before the framework
// reads it, so it can hide credentials in read results and reshape UniFi's error bodies.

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

/** Wraps `base` for one API's router, rewriting responses before the framework reads them. */
export const uniFiFetch =
  (base: typeof fetch, api: Api): typeof fetch =>
  async (input, init) => {
    const response = await base(input, init);
    if (!response.ok) return isJson(response) ? nestedError(response) : response;
    if (requestMethod(input, init) !== "GET") return response;
    const path = requestUrl(input).pathname;
    const rule = hiddenFields.find((r) => r.api === api && r.path.test(path));
    if (!rule || !isJson(response)) return response;
    return jsonResponse(hide(await response.json(), new Set(rule.keys)), response);
  };
