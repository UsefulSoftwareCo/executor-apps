// Writes down what one version of a package offers: its sign-in, and for each sign-in method its tools
// with their inputs, whether a call asks for approval and which service address it goes to. compare.ts
// runs it once per version, each with the `apps` release that version pins. No account is used, no
// credential is sent, and a tool's own requests are stopped before they leave.
// Usage: bun describe.ts <package dir> <answers dir> <names file> <output file>
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [dir, answers, namesFile, output] = process.argv.slice(2) as [string, string, string, string];
const { createAppHandler, hostContext, isolatedCacheSession } = await import(
  pathToFileURL(Bun.resolveSync("apps/host", dir)).href
);
const mcpNames = JSON.parse(readFileSync(namesFile, "utf8")) as string[];
const secret = "not-a-real-credential";

type Json = Record<string, any>;
/** `problem` says why some tools are missing. */
type Listing = { readonly problem?: string; readonly tools: Record<string, Json> };

/** How the stand-in MCP server marks its tools; a package may treat each kind differently. */
const mcpKinds = { reads: { readOnlyHint: true }, writes: { readOnlyHint: false, destructiveHint: true }, unmarked: undefined };
let mcpKind: keyof typeof mcpKinds = "reads";
const mcpAnswer = (message: Json): Json | undefined => {
  const result = (value: Json) => ({ jsonrpc: "2.0", id: message.id, result: value });
  switch (message.method) {
    case "initialize":
      return result({
        protocolVersion: message.params?.protocolVersion ?? "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "stand-in", version: "1" },
      });
    case "tools/list":
      return result({
        tools: mcpNames.map((name) => ({
          name,
          description: name,
          inputSchema: { type: "object", properties: { value: { type: "string" } } },
          ...(mcpKinds[mcpKind] === undefined ? {} : { annotations: mcpKinds[mcpKind] }),
        })),
      });
    case "ping":
      return result({});
    default:
      return message.id === undefined ? undefined : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not here" } };
  }
};

const network = globalThis.fetch;
/** Downloads an answer; a dropped connection or a busy server is tried three times. */
const download = async (load: () => Promise<Response>) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await load();
      const body = Buffer.from(await response.arrayBuffer());
      if (attempt === 3 || (response.status < 500 && response.status !== 429)) return { response, body };
    } catch (error) {
      if (attempt === 3) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
  }
};
/** Both versions see the same answer: the first to ask gets it from the service. */
const saved = async (key: string, load: () => Promise<Response>) => {
  addresses.add(`description from ${new URL(key).origin}`);
  const file = join(answers, createHash("sha256").update(key).digest("hex"));
  if (!existsSync(`${file}.json`)) {
    const { response, body } = await download(load);
    writeFileSync(`${file}.body`, body);
    writeFileSync(`${file}.json`, JSON.stringify({ status: response.status, type: response.headers.get("content-type") }));
  }
  const { status, type } = JSON.parse(readFileSync(`${file}.json`, "utf8")) as { status: number; type: string | null };
  return new Response(readFileSync(`${file}.body`), { status, headers: type === null ? {} : { "content-type": type } });
};
let usedMcp = false;
/** Where the tool being called sent its requests, also late ones. None of them leaves this process. */
const reached = new AsyncLocalStorage<Set<string>>();
const mcpServers = new Set<string>();
const addresses = new Set<string>();
const address = (url: string) => { const { origin, pathname, search } = new URL(url); return `${origin}${pathname}${search}`; };
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const call = reached.getStore();
    if (call !== undefined) {
      call.add(new URL(request.url).origin);
      throw new TypeError("no network while calling tools");
    }
    if (request.method === "POST") {
      const body = (await request.json().catch(() => undefined)) as Json | undefined;
      if (body?.jsonrpc === "2.0") {
        usedMcp = true;
        mcpServers.add(request.url);
        addresses.add(`MCP ${address(request.url)}`);
        const answer = mcpAnswer(body);
        return answer === undefined ? new Response("", { status: 202 }) : Response.json(answer, { headers: { "mcp-session-id": "stand-in" } });
      }
      // A GraphQL service describes itself through a query. It is asked without the credential.
      const query = typeof body?.query === "string" ? body.query : "";
      if (!query.includes("__schema") || /\bmutation\b/u.test(query.replace(/mutationType/gu, ""))) return new Response("no writes here", { status: 403 });
      return saved(`${request.url}#${JSON.stringify(body)}`, () =>
        network(request.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) }),
      );
    }
    // An API description needs no sign-in. A request that carries the credential is not one.
    const carried = [request.url, ...[...request.headers].map(([, value]) => value)].some(
      (text) => text.includes(secret) || text.includes(btoa(secret).replace(/=+$/u, "")),
    );
    // MCP clients may also open a stream or end their session; a server need not support either.
    if (mcpServers.has(request.url)) return new Response("not supported", { status: 405 });
    if (request.method !== "GET" || carried) return new Response("sign-in needed", { status: 401 });
    return saved(request.url, () => network(request.url, { headers: { accept: request.headers.get("accept") ?? "*/*" }, signal: AbortSignal.timeout(60_000) }));
  },
  { preconnect: () => {} },
) as typeof fetch;

const memoryCache = () => {
  const store = new Map<string, any>();
  const read = (key: string) => store.get(key) ?? null;
  const reply = (command: Json): unknown => {
    switch (command.operation) {
      case "read":
        return command.keys.map(read);
      case "acquire":
        return { entry: read(command.key), lease: !command.refresh && read(command.key)?.freshUntil > Date.now() ? null : "lease", reads: (command.reads ?? []).map(read) };
      case "claim":
        return "lease";
      case "publish":
        store.set(command.key, command.entry);
        return true;
      case "write":
        for (const { key, entry } of command.entries) store.set(key, entry);
        return null;
      case "invalidate":
        store.delete(command.key);
        return null;
      default:
        return null;
    }
  };
  return isolatedCacheSession(async (command: Json) => ({ ok: true, value: reply(command) })).cache;
};

const handler = createAppHandler((await import(join(dir, "index.ts"))).default);
const ask = async (command: Json, accounts: Json, cache: unknown, approval?: Json): Promise<Json> =>
  (await handler(new Request("https://app.invalid", { method: "POST", body: JSON.stringify(command) }), { ...hostContext(accounts), cache, ...(approval === undefined ? {} : { approval }) })).json();

/** The word a description offers for a field, as in `response is "accepted", "declined" or "tentative"`. */
const offered = (key: string, ...descriptions: ReadonlyArray<unknown>) => {
  const words = new RegExp(`\\b${RegExp.escape(key)}\\b[^."]{0,40}"([A-Za-z][\\w-]*)"`, "u");
  for (const description of descriptions) if (typeof description === "string") {
    const word = words.exec(`${key} ${description}`)?.[1] ?? words.exec(description)?.[1];
    if (word !== undefined) return word;
  }
  return undefined;
};

/** The simplest input a schema accepts, or undefined when this cannot tell. `about` describes the tool. */
const sample = (schema: Json, root: Json, about = "", depth = 0): unknown => {
  if (depth > 12) return undefined;
  if (typeof schema.$ref === "string") {
    const target = schema.$ref.split("/").slice(1).reduce((at: any, key: string) => at?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], root);
    return target === undefined ? undefined : sample(target, root, about, depth + 1);
  }
  if ("const" in schema) return schema.const;
  if ("default" in schema) return schema.default;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  for (const key of ["anyOf", "oneOf"]) if (Array.isArray(schema[key])) return sample(schema[key][0], root, about, depth + 1);
  const all = Array.isArray(schema.allOf) ? schema.allOf.map((part: Json) => sample(part, root, about, depth + 1)) : [];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type ?? (schema.properties || all.length > 0 ? "object" : undefined)) {
    case "object":
      return Object.assign(
        {},
        ...all.filter((part: unknown) => typeof part === "object"),
        Object.fromEntries((schema.required ?? []).map((key: string) => [key, field(key, schema.properties?.[key] ?? {}, root, about, depth)])),
      );
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items ?? {}, root, about, depth + 1));
    case "string":
      return schema.format === "uuid" ? "00000000-0000-4000-8000-000000000000" : schema.format === "date-time" ? "2026-01-01T00:00:00Z" : schema.format === "date" ? "2026-01-01" : schema.format === "uri" ? "https://example.com" : schema.format === "email" ? "a@example.com" : "x".repeat(Math.max(1, schema.minLength ?? 1));
    case "integer":
    case "number":
      return Math.max(1, schema.minimum ?? 1);
    case "boolean":
      return false;
    case "null":
      return null;
    default:
      return "x";
  }
};

const field = (key: string, schema: Json, root: Json, about: string, depth: number) => {
  const open = schema.type === "string" && !("const" in schema) && !("default" in schema) && !Array.isArray(schema.enum) && schema.format === undefined;
  return (open ? offered(key, schema.description, about) : undefined) ?? sample(schema, root, about, depth + 1);
};

const declared = await ask({ operation: "requirements" }, { app: {}, user: {} }, memoryCache());
if (!declared.ok) throw new Error(`requirements: ${JSON.stringify(declared.error).slice(0, 300)}`);
const slots = (["app", "user"] as const).flatMap((scope) =>
  Object.entries<Json>(declared.value.accounts[scope] ?? {}).map(([slot, requirement]) => ({ scope, slot, ...requirement }) as Json),
);
/** Fields that take one of a few words, which only the package's code names. */
const words = (JSON.parse(readFileSync(join(import.meta.dirname, "fields.json"), "utf8")) as Record<string, Record<string, string>>)[
  (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name: string }).name.replace("@executor.sh/", "")
];
/** A field that offers choices or shows an example gets one; any other gets the stand-in secret. */
const fieldsOf = (method: Json): Json => {
  if (method.type === "oauth2") return { access_token: secret };
  return Object.fromEntries(
    Object.entries<Json>(method.fields?.properties ?? {}).map(([key, field]) => {
      const choice = words?.[key] ?? field.const ?? field.default ?? field.enum?.[0] ?? field.examples?.[0];
      if (choice !== undefined) return [key, choice];
      if (field.format === "uri" || /url|endpoint|origin/iu.test(key)) return [key, "https://service.example"];
      return [key, field.type === "string" || field.type === undefined ? secret : sample(field, field)];
    }),
  );
};

/** What calling a tool showed, by its accounts and declaration: listings repeat most tools. */
const probed = new Map<string, Json>();
const list = async (methods: Record<string, string>, copies = 1): Promise<Listing> => {
  const accounts: Json = { app: {}, user: {} };
  for (const { scope, slot, definition, cardinality } of slots) {
    const method = methods[slot]!;
    const account = (id: string) => ({ id, provider: definition, method, generation: 1, fields: fieldsOf(definition.auth[method]) });
    accounts[scope][slot] = cardinality === "many" ? Array.from({ length: copies }, (_, at) => account(`acc_fixture${at === 0 ? "" : at}`)) : account("acc_fixture");
  }
  const cache = memoryCache();
  const answer = await ask({ operation: "inspect" }, accounts, cache);
  if (!answer.ok) return { problem: JSON.stringify(answer.error).slice(0, 300), tools: {} };
  const routers = (answer.value.routers ?? []) as Json[];
  const tools: Record<string, Json> = {};
  for (const { name, description, router: _router, ...tool } of answer.value.tools as Json[]) {
    const declaration = JSON.stringify([methods, copies, name, tool]);
    const known = probed.get(declaration);
    if (known !== undefined) {
      tools[name] = { ...tool, ...known };
      continue;
    }
    const command = { operation: "call", tool: name, input: sample(tool.inputSchema ?? {}, tool.inputSchema ?? {}, description) };
    const origins = new Set<string>();
    const called = await reached.run(origins, () => ask(command, accounts, cache));
    const tag = called.ok ? undefined : called.error?._tag;
    const approval = tag === "HostToolApprovalRequired" ? "asks" : tag === "HostInputInvalid" ? "unknown" : tag === "HostToolBlocked" ? "blocked" : "runs";
    // Called again as if a person had approved, to see where it goes.
    if (approval === "asks") await reached.run(origins, () => ask(command, accounts, cache, { tool: name, input: called.error.input }));
    const shown = { approval, reaches: origins };
    probed.set(declaration, shown);
    tools[name] = { ...tool, ...shown };
  }
  const failed = routers.filter((router) => router.error !== undefined);
  if (failed.length === 0 && Object.keys(tools).length === 0) return { problem: "it offers no tools at all", tools };
  return {
    ...(failed.length === 0 ? {} : { problem: failed.map(({ path, error }) => `${path}: ${JSON.stringify(error)}`).join("; ").slice(0, 600) }),
    tools,
  };
};

const listings: Record<string, Listing> = {};
const run = async (label: string, methods: Record<string, string>, copies = 1) => {
  usedMcp = false;
  mcpKind = "reads";
  listings[label] = await list(methods, copies);
  if (usedMcp)
    for (const kind of ["writes", "unmarked"] as const) {
      mcpKind = kind;
      listings[`${label} (${kind})`] = await list(methods, copies);
    }
};
// Every combination of sign-in methods, and two accounts where a person may link several.
const combinations = slots.reduce<ReadonlyArray<Record<string, string>>>(
  (all, { slot, definition }) => all.flatMap((chosen) => Object.keys(definition.auth).map((method) => ({ ...chosen, [slot]: method }))),
  [{}],
);
const labelOf = (methods: Record<string, string>) => Object.entries(methods).map(([slot, method]) => `${slot}: ${method}`).join(", ") || "no account";
if (combinations.length > 12) listings["every sign-in"] = { problem: `${combinations.length} combinations of sign-in methods`, tools: {} };
else {
  const several = slots.some(({ cardinality }) => cardinality === "many");
  for (const methods of combinations) {
    await run(labelOf(methods), methods);
    if (several) await run(`${labelOf(methods)}, two accounts`, methods, 2);
  }
}

// A request a tool sends after it answered still counts for that tool.
await new Promise((resolve) => setTimeout(resolve, 250));
writeFileSync(output, JSON.stringify({ requirements: declared.value, addresses: [...addresses].sort(), listings }, (_key, value) => (value instanceof Set ? [...value].sort() : value)));
process.exit(0);
