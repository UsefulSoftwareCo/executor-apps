// Checks which sign-in methods of a package pass `cache` to mcpRouter (AUTHORING.md, "MCP servers").
// A server's tool list is kept per URL, and an app sees each secret field as a new value on every
// call, so a method whose URL holds a secret must leave `cache` out and every other must pass it.
// Runs the package's own code with made-up accounts and no network. Usage: bun scripts/mcp-cache.ts <package>
import { join } from "node:path";
import { router } from "apps";
import { createAppHandler, hostContext } from "apps/host";
import * as mcp from "apps/mcp";

declare const Bun: { plugin(plugin: { name: string; setup(build: { module(name: string, load: () => object): void }): void }): void };
type Method = { fields?: { properties?: Record<string, { type?: string }> }; plain?: string[] };
type Slot = { cardinality: string; definition: { auth: Record<string, Method> } };
type Reply = { ok: boolean; value?: { accounts: Record<"app" | "user", Record<string, Slot>> } };

const name = process.argv[2] ?? "";
let calls: { url: string; cached: boolean }[] = [];
const mcpRouter = async (options: { url: string | URL; cache?: unknown }) => {
  calls.push({ url: String(options.url), cached: options.cache !== undefined });
  return router({});
};
Bun.plugin({
  name: "record-mcp-router",
  setup: (build) => build.module("apps/mcp", () => ({ loader: "object", exports: { ...mcp, mcpRouter } })),
});
globalThis.fetch = (async () => {
  throw new TypeError("offline");
}) as typeof fetch;

const handle = createAppHandler((await import(join(import.meta.dirname, "..", "packages", name, "index.ts"))).default);
const run = async (operation: string, accounts: Parameters<typeof hostContext>[0]) => {
  const body = JSON.stringify({ operation });
  return (await handle(new Request("http://app.invalid/", { method: "POST", body }), hostContext(accounts))).json() as Promise<Reply>;
};
const declared = (await run("requirements", { app: {} })).value?.accounts ?? { app: {}, user: {} };
const slots = (["app", "user"] as const).flatMap((scope) => Object.entries(declared[scope]).map(([slot, needs]) => ({ scope, slot, needs })));

/** The servers the package connects to for one account, with a new value in every secret field. */
const connect = async (chosen?: { scope: "app" | "user"; slot: string; needs: Slot; method: string }, plain = "") => {
  calls = [];
  const accounts: { app: Record<string, unknown>; user: Record<string, unknown> } = { app: {}, user: {} };
  for (const { scope, slot, needs } of slots) if (needs.cardinality === "many") accounts[scope][slot] = [];
  if (chosen !== undefined) {
    const { scope, slot, needs, method } = chosen;
    const auth = needs.definition.auth[method];
    const names = Object.keys(auth?.fields?.properties ?? { access_token: {} });
    const fields = Object.fromEntries(names.map((field) => [field, auth?.plain?.includes(field) ? plain : `secret-${crypto.randomUUID()}`]));
    const account = { id: "acc_1", provider: needs.definition, method, generation: 1, fields };
    accounts[scope][slot] = needs.cardinality === "many" ? [account] : account;
  }
  await run("inspect", accounts as never);
  return calls;
};

const methods = slots.flatMap((slot) => Object.keys(slot.needs.definition.auth).map((method) => ({ ...slot, method })));
let failed = false;
let reached = false;
for (const chosen of methods.length > 0 ? methods : [undefined]) {
  // A plain field, such as a region, takes the first of these that the package accepts.
  for (const plain of ["us", "live", "sandbox", "production", "datadoghq.com", "us1.make.com", "https://example.com"]) {
    const [first, second] = [await connect(chosen, plain), await connect(chosen, plain)];
    if (first.length === 0) continue;
    reached = true;
    first.forEach(({ url, cached }, index) => {
      const secret = url !== second[index]?.url;
      if (secret !== cached) return;
      failed = true;
      const method = chosen === undefined ? "" : ` for ${chosen.method}`;
      console.error(`${name}: ${secret ? `leave cache out of mcpRouter${method}: the server's URL holds a secret field` : `pass cache to mcpRouter${method}`}`);
    });
    break;
  }
}
if (!reached) {
  failed = true;
  console.error(`${name}: no sign-in method reaches mcpRouter. Mark a field the code reads, such as a region, plain()`);
}
process.exit(failed ? 1 : 0);
