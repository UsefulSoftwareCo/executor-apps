// Checks how help text becomes tool inputs, the command line each input becomes, and which
// commands are queries. Run with `bun test packages/wacli`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands } from "./commands.ts";
import { argv, fields } from "./invocation.ts";

const command = (path: string) => {
  const found = commands.find(([dotted]) => dotted === path);
  assert.ok(found, `no wacli command ${path}`);
  return { path, own: fields(found[2]), kind: found[1] };
};
const typeOf = (path: string, flag: string) => command(path).own.find((field) => field.name === flag)?.type;

test("fields reads each flag's type word from send text and send location help", () => {
  assert.equal(typeOf("send.text", "mention"), "stringArray");
  assert.equal(typeOf("send.text", "post-send-wait"), "duration");
  assert.equal(typeOf("send.text", "allow-self"), "bool");
  assert.equal(typeOf("send.location", "latitude"), "float");
  assert.equal(typeOf("send.location", "pick"), "int");
  assert.equal(typeOf("send.text", "help"), undefined, "--help is not an input");
});

test("given a type word the parser doesn't know, fields throws, so generation stops", () => {
  const helpWithUnknownType = "Do something\n\nUsage:\n  wacli something [flags]\n\nFlags:\n      --when timestamp   when to do it";

  assert.throws(() => fields(helpWithUnknownType), /--when: unknown type word "timestamp"/);
});

test("given a flag named like a global flag, fields throws", () => {
  const helpWithClash = "Do something\n\nUsage:\n  wacli something [flags]\n\nFlags:\n      --account string   whose";

  assert.throws(() => fields(helpWithClash), /--account has the name of a global flag/);
});

test("contacts alias set takes the --jid and --alias its group declares", () => {
  assert.deepEqual(
    command("contacts.alias.set").own.map((field) => field.name),
    ["alias", "jid"],
  );
});

test("the D2 send.text example becomes own flags in help order, then globals, with values attached", () => {
  const { path, own } = command("send.text");

  const args = argv(path, own, { account: "ixandru", json: true, to: "35677077777", message: "-5 /tmp ~x", timeout: "30s" });

  assert.deepEqual(args, ["send", "text", "--message=-5 /tmp ~x", "--to=35677077777", "--account=ixandru", "--json", "--timeout=30s"]);
});

test("given args, messages.search puts them after --, so -5 isn't read as a flag", () => {
  const { path, own } = command("messages.search");

  const args = argv(path, own, { account: "av", json: true, limit: 20, args: ["-5"] });

  assert.deepEqual(args, ["messages", "search", "--limit=20", "--account=av", "--json", "--", "-5"]);
});

test("given false, a switch wacli turns on by default is written as --name=false, and any other is left off", () => {
  const sync = command("sync");
  const sendText = command("send.text");

  assert.deepEqual(argv(sync.path, sync.own, { follow: false }), ["sync", "--follow=false"]);
  assert.deepEqual(argv(sendText.path, sendText.own, { "allow-self": false }), ["send", "text"]);
});

test("given an array, each item becomes its own flag", () => {
  const { path, own } = command("send.text");

  const args = argv(path, own, { mention: ["35611111111", "35622222222"] });

  assert.deepEqual(args, ["send", "text", "--mention=35611111111", "--mention=35622222222"]);
});

test("the query list holds local reads, and network reads stay mutations", () => {
  const queries = ["messages.list", "chats.show", "accounts.list", "sync.health", "messages.wait", "version"];
  const mutations = [
    "channels.list",
    "contacts.check",
    "profile.get-about",
    "groups.info",
    "groups.requests.list",
    "groups.community.groups",
    "contacts.import-system",
  ];

  for (const path of queries) assert.equal(command(path).kind, "q", path);
  for (const path of mutations) assert.equal(command(path).kind, "m", path);
});

test("wacli 0.28.0 has 116 commands, 31 of them queries", () => {
  const commandsAt0280 = 116;
  const queriesFromResearch = 31;

  assert.equal(commands.length, commandsAt0280);
  assert.equal(commands.filter(([, kind]) => kind === "q").length, queriesFromResearch);
});
