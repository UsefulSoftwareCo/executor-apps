// Checks how each sign-in method of a package calls mcpRouter (AUTHORING.md, "MCP servers"). An app
// sees each secret field as a new value on every call. What it keeps for the next call is found
// again only when no secret is part of its key:
// - A server's tool list is kept per URL. A method whose URL holds a secret must leave `cache` out,
//   and every other must pass it.
// - From apps 0.0.1-beta.164 the server's session is kept per URL and headers. `apps` recognizes a
//   secret that a header sends as it is, but not one the package encodes first, such as in base64.
// Runs the package's own code with made-up accounts and no network, once for every value a plain
// field, such as a region, can take. Usage: bun scripts/mcp-cache.ts <package>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { router } from "apps";
import * as graphql from "apps/graphql";
import { createAppHandler, hostContext } from "apps/host";
import * as mcp from "apps/mcp";
import * as openapi from "apps/openapi";

declare const Bun: { plugin(plugin: { name: string; setup(build: { module(name: string, load: () => object): void }): void }): void };
type Method = { fields?: { properties?: Record<string, unknown> }; plain?: string[]; raw?: string[] };
type Slot = { cardinality: string; definition: { hosts?: string[]; auth: Record<string, Method> } };
type SignIn = { scope: "app" | "user"; slot: string; needs: Slot; method: string };
type Reply = { ok: boolean; error?: { message?: string }; value?: { accounts: Record<"app" | "user", Record<string, Slot>> } };

const name = process.argv[2] ?? "";
const dir = join(import.meta.dirname, "..", "packages", name);
const sources = readdirSync(dir).filter((file) => file.endsWith(".ts") && file !== "icon.ts").map((file) => readFileSync(join(dir, file), "utf8"));
const pinned = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).dependencies.apps as string;
const keepsSessions = Number(/beta\.(\d+)$/.exec(pinned)?.[1] ?? Infinity) >= 164;
// Mixpanel's service accounts encode their secret. It keeps beta.164 for its OAuth methods.
const encodes = new Set(["mixpanel"]);

const secret = () => `exsec_${crypto.randomUUID().replaceAll("-", "")}_`;
let calls: { url: string; headers: string; cached: boolean }[] = [];
const mcpRouter = async (options: { url: string | URL; headers?: Record<string, string>; cache?: unknown }) => {
  const headers = JSON.stringify(options.headers ?? {}).replace(/exsec_[0-9a-f]+_/g, "<secret>");
  calls.push({ url: String(options.url), headers, cached: options.cache !== undefined });
  return router({});
};
const noTools = () => router({});
Bun.plugin({
  name: "no-servers",
  setup: (build) => {
    build.module("apps/mcp", () => ({ loader: "object", exports: { ...mcp, mcpRouter } }));
    // These read an API's definition first, so without a network a method that uses them would fail.
    build.module("apps/openapi", () => ({ loader: "object", exports: { ...openapi, liveOpenapiRouter: noTools } }));
    build.module("apps/graphql", () => ({ loader: "object", exports: { ...graphql, graphqlRouter: noTools } }));
  },
});
globalThis.fetch = (async () => {
  throw new TypeError("offline");
}) as typeof fetch;
// An app logs every sign-in it refuses. This script reports them itself.
const print = console.log;
console.log = console.error = () => {};

const handle = createAppHandler((await import(join(dir, "index.ts"))).default);
const run = async (operation: string, accounts: Parameters<typeof hostContext>[0]) => {
  const body = JSON.stringify({ operation });
  return (await handle(new Request("http://app.invalid/", { method: "POST", body }), hostContext(accounts))).json() as Promise<Reply>;
};
const declared = (await run("requirements", { app: {} })).value?.accounts ?? { app: {}, user: {} };
const slots = (["app", "user"] as const).flatMap((scope) => Object.entries(declared[scope]).map(([slot, needs]) => ({ scope, slot, needs })));

/** The mcpRouter calls for one account, with a new value in every secret field, and the app's reply. */
const connect = async (chosen: SignIn | undefined, plain: Record<string, string>) => {
  calls = [];
  const accounts: { app: Record<string, unknown>; user: Record<string, unknown> } = { app: {}, user: {} };
  for (const { scope, slot, needs } of slots) if (needs.cardinality === "many") accounts[scope][slot] = [];
  if (chosen !== undefined) {
    const { scope, slot, needs, method } = chosen;
    const auth = needs.definition.auth[method];
    const names = Object.keys(auth?.fields?.properties ?? { access_token: {} });
    const fields = Object.fromEntries(names.map((field) => [field, plain[field] ?? (auth?.raw?.includes(field) ? "raw" : secret())]));
    const account = { id: "acc_1", provider: needs.definition, method, generation: 1, fields };
    accounts[scope][slot] = needs.cardinality === "many" ? [account] : account;
  }
  const reply = await run("inspect", accounts as never);
  return { calls, reply };
};

/** Values to try in a plain field: the words in the package's own code, its hosts and two others. */
const wordsOf = async (hosts: readonly string[]) => {
  const { default: ts } = await import("typescript");
  const words = new Set(["us1", "https://example.com"]);
  for (const host of hosts.map((host) => host.replace("*", "us1"))) words.add(host).add(`https://${host}`);
  for (const source of sources) {
    const visit = (node: import("typescript").Node): void => {
      if (ts.isImportDeclaration(node)) return;
      if (ts.isRegularExpressionLiteral(node)) for (const word of node.text.split(/[^\w.-]+/)) words.add(word);
      else if (ts.isLiteralExpression(node)) words.add(node.text);
      else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) words.add(node.name.text);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile("index.ts", source, ts.ScriptTarget.Latest));
  }
  return [...words].filter((word) => word !== "" && word.length <= 60);
};
/** At most this many combinations of plain values are tried, about a second of work. */
const most = 5000;

const methods = slots.flatMap((slot) => Object.keys(slot.needs.definition.auth).map((method) => ({ ...slot, method })));
const problems = new Map<string, string>();
const notes = new Set<string>();
let reached = false;
for (const chosen of methods.length > 0 ? methods : [undefined]) {
  const label = chosen === undefined ? "the server" : slots.length > 1 ? `${chosen.slot}.${chosen.method}` : chosen.method;
  const plain = chosen?.needs.definition.auth[chosen.method]?.plain ?? [];
  let tries: Record<string, string>[] = [{}];
  if (plain.length > 0) {
    const words = await wordsOf(chosen?.needs.definition.hosts ?? []);
    if (words.length ** plain.length <= most) for (const field of plain) tries = tries.flatMap((rest) => words.map((word) => ({ ...rest, [field]: word })));
    else {
      tries = words.map((word) => Object.fromEntries(plain.map((field) => [field, word])));
      notes.add(`${label} was tried only with the same value in ${plain.join(" and ")}`);
    }
  }
  let connects = false;
  let accepted = false;
  let refusal = "";
  for (const values of tries) {
    const { calls: first, reply } = await connect(chosen, values);
    if (first.length === 0) {
      if (reply.ok) accepted = true;
      else refusal = reply.error?.message ?? refusal;
      continue;
    }
    connects = reached = true;
    const { calls: second } = await connect(chosen, values);
    const where = plain.length === 0 ? "" : `, with ${Object.entries(values).map(([field, value]) => `${field} "${value}"`).join(" and ")}`;
    const problem = (text: string, fix = "") => {
      if (!problems.has(text)) problems.set(text, where + fix);
    };
    first.forEach(({ url, headers, cached }, index) => {
      const inUrl = url !== second[index]?.url;
      if (inUrl && cached) problem(`leave cache out of mcpRouter for ${label}: the server's URL holds a secret field`);
      if (!inUrl && !cached) problem(`pass cache to mcpRouter for ${label}`);
      if (!keepsSessions || headers === second[index]?.headers) return;
      const text = `${label} encodes a secret field in a header, so a kept session is not found again`;
      if (encodes.has(name)) notes.add(text);
      else problem(text, ". Pin apps 0.0.1-beta.140 and list the package in scripts/check.sh");
    });
  }
  if (connects) continue;
  if (accepted) notes.add(`${label} connects to no MCP server`);
  else problems.set(`${label} was not checked: the package refuses every made-up account. Mark a field its code reads, such as a region, plain(). ${refusal}`, "");
}
if (!reached && problems.size === 0 && sources.some((source) => source.includes("mcpRouter"))) problems.set("no sign-in method reaches mcpRouter", "");
for (const note of notes) print(`${name}: ${note}`);
for (const [problem, rest] of problems) print(`${name}: ${problem}${rest}`);
process.exit(problems.size > 0 ? 1 : 0);
