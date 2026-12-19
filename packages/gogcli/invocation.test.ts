// Checks tool input naming and the command line each input becomes. Run with `bun test packages/gogcli`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands } from "./commands.ts";
import { argv, plan } from "./invocation.ts";

const command = (path: string) => {
  const found = commands.find((command) => command.path === path);
  assert.ok(found, `no gog command ${path}`);
  return found;
};
const inputKeys = (path: string) => plan(command(path)).fields.map(({ key }) => key);

test("a positional or flag named like a global flag or transport input gets Arg or Flag appended", () => {
  const renamed = [
    { path: "adsense.accounts.get", gogName: "account", key: "accountArg" },
    { path: "auth.credentials.remove", gogName: "client", key: "clientArg" },
    { path: "mcp", gogName: "timeout-seconds", key: "timeoutSecondsFlag" },
  ];
  for (const { path, gogName, key } of renamed) {
    const field = plan(command(path)).fields.find((field) => field.key === key);
    assert.equal(field?.field.name, gogName, `${path}: ${key}`);
  }
  assert.ok(inputKeys("adsense.accounts.get").includes("account"), "account still means --account");
});

test("gog v0.49.0 needs exactly 12 renamed fields", () => {
  const renamedFields = commands.flatMap((command) => plan(command).fields.filter(({ key, field }) => key !== field.name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())));
  const renamesAtV0490 = 12;
  assert.equal(renamedFields.length, renamesAtV0490);
});

test("given a query starting with -, gmail.search puts it after -- so gog doesn't read it as a flag", () => {
  const args = argv(command("gmail.search"), { account: "av", query: ["-label:inbox", "newer_than:7d"], max: 3 });
  assert.deepEqual(args, ["gmail", "search", "--max=3", "--account=av", "--json", "--", "-label:inbox", "newer_than:7d"]);
});

test("given false for a boolean flag, argv writes --name=false", () => {
  const args = argv(command("gmail.search"), { account: "av", query: ["in:inbox"], json: false, oldest: false });
  assert.deepEqual(args, ["gmail", "search", "--oldest=false", "--account=av", "--json=false", "--", "in:inbox"]);
});

test("given no positionals, argv writes no --", () => {
  const args = argv(command("drive.ls"), { account: "av" });
  assert.deepEqual(args, ["drive", "ls", "--account=av", "--json"]);
});

test("account keeps gog's help and says to always pass it, json keeps gog's help, and the other global flags carry none", () => {
  const { properties } = plan(command("gmail.search")).inputSchema as { properties: Record<string, { description?: string }> };
  assert.equal(
    properties.account?.description,
    "Account email, alias, or auto for authenticated Google API commands. Always pass it, as an alias (`av`, `alex`, `ixandru`, `xapids`) or an email: the gateway sets no default account. `auth.alias.list` lists the aliases.",
  );
  assert.equal(properties.json?.description, "Output JSON to stdout (best for scripting). The app passes --json unless this is false.");
  assert.equal(properties.readonly?.description, undefined);
});
