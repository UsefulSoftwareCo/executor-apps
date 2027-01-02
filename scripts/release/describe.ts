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

import { decided } from "./decided.ts";
import { sample } from "./sample.ts";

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
/**
 * Where the tool being called sent its requests, also late ones. None of them leaves this process.
 * `acted` turns true with the first request that is the tool's own work: not the start of an MCP
 * session, not a question for a GraphQL schema, and nothing the package also asks for when it only
 * lists its tools.
 */
type Call = { readonly origins: Set<string>; acted: boolean };
const reached = new AsyncLocalStorage<Call>();
const askedToList = new Set<string>();
/** What a request says when it is JSON: an MCP message, or a GraphQL question. */
const messageOf = (text: string): Json | undefined => {
  try {
    return (JSON.parse(text) as Json | null) ?? undefined;
  } catch {
    return undefined;
  }
};
const asksForSchema = (message: Json | undefined) =>
  typeof message?.query === "string" && message.query.includes("__schema") && !/\bmutation\b/u.test(message.query.replace(/mutationType/gu, ""));
const mcpServers = new Set<string>();
const addresses = new Set<string>();
const address = (url: string) => { const { origin, pathname, search } = new URL(url); return `${origin}${pathname}${search}`; };
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    // An API description needs no sign-in. A request that carries the credential is not one.
    const carried = [request.url, ...[...request.headers].map(([, value]) => value)].some(
      (text) => text.includes(secret) || text.includes(btoa(secret).replace(/=+$/u, "")),
    );
    const text = request.body === null ? "" : await request.clone().text();
    const who = `${carried ? "signed in" : "anyone"}: ${request.method}`;
    const asked = `${who} ${request.url} ${text}`;
    const place = `${who} ${new URL(request.url).origin}${new URL(request.url).pathname}`;
    const message = messageOf(text);
    const call = reached.getStore();
    if (call === undefined) {
      askedToList.add(asked);
      if (request.method === "GET") askedToList.add(place);
    } else {
      call.origins.add(new URL(request.url).origin);
      // The address may differ from one request to the next, so a session's start shows by what it says.
      const session = message?.jsonrpc === "2.0" ? message.method !== "tools/call" : mcpServers.has(request.url) && request.method !== "POST";
      if (!session && !askedToList.has(asked)) {
        if (!askedToList.has(place) && !asksForSchema(message)) call.acted = true;
        throw new TypeError("no network while calling tools");
      }
    }
    if (request.method === "POST") {
      if (message?.jsonrpc === "2.0") {
        usedMcp = true;
        mcpServers.add(request.url);
        addresses.add(`MCP ${address(request.url)}`);
        const answer = mcpAnswer(message);
        return answer === undefined ? new Response("", { status: 202 }) : Response.json(answer, { headers: { "mcp-session-id": "stand-in" } });
      }
      // A GraphQL service describes itself through a query. It is asked without the credential.
      if (!asksForSchema(message)) return new Response("no writes here", { status: 403 });
      return saved(`${request.url}#${text}`, () =>
        network(request.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: text, signal: AbortSignal.timeout(60_000) }),
      );
    }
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

const declared = await ask({ operation: "requirements" }, { app: {}, user: {} }, memoryCache());
if (!declared.ok) throw new Error(`requirements: ${JSON.stringify(declared.error).slice(0, 300)}`);
const slots = (["app", "user"] as const).flatMap((scope) =>
  Object.entries<Json>(declared.value.accounts[scope] ?? {}).map(([slot, requirement]) => ({ scope, slot, ...requirement }) as Json),
);
const packageName = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name: string }).name.replace("@executor.sh/", "");
/** Fields that take one of a few words, which only the package's code names. */
const words = (JSON.parse(readFileSync(join(import.meta.dirname, "fields.json"), "utf8")) as Record<string, Record<string, string>>)[packageName];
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

/** Inputs written by hand, laid over the made-up one, for tools whose schema does not say all they ask for. */
const byHand = (JSON.parse(readFileSync(join(import.meta.dirname, "inputs.json"), "utf8")) as Record<string, Record<string, unknown>>)[packageName] ?? {};
const over = (made: unknown, own: unknown): unknown =>
  [made, own].every((value) => value !== null && typeof value === "object" && !Array.isArray(value))
    ? { ...(made as Json), ...Object.fromEntries(Object.entries(own as Json).map(([key, value]) => [key, over((made as Json)[key], value)])) }
    : own;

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
  let actsFirst = false;
  for (const { name, description, router: _router, ...tool } of answer.value.tools as Json[]) {
    const declaration = JSON.stringify([methods, copies, name, tool]);
    const known = probed.get(declaration);
    if (known !== undefined) {
      tools[name] = { ...tool, ...known };
      continue;
    }
    const made = sample(tool.inputSchema ?? {}, tool.inputSchema ?? {}, description);
    const command = { operation: "call", tool: name, input: Object.hasOwn(byHand, name) ? over(made, byHand[name]) : made };
    const call: Call = { origins: new Set(), acted: false };
    const called = await reached.run(call, () => ask(command, accounts, cache));
    const approval = decided(called, call.acted);
    if (approval === "asks" && call.acted) actsFirst = true;
    // Called again as if a person had approved, to see where it goes.
    if (approval === "asks") await reached.run(call, () => ask(command, accounts, cache, { tool: name, input: called.error.input }));
    const shown = { approval, reaches: call.origins };
    probed.set(declaration, shown);
    tools[name] = { ...tool, ...shown };
  }
  // A request before the decision proves nothing about it, here or in the tools beside this one.
  if (actsFirst) for (const tool of Object.values(tools)) tool.approval = "unknown";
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
