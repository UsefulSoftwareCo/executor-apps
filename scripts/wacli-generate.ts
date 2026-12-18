// Writes packages/wacli/commands.ts from one wacli release: every command that runs, whether it is
// a query, and its help text up to "Global Flags:".
//
// The script downloads the linux amd64 release tarball, checks it against the release's
// checksums.txt the way the gateway's runner image does, and walks `--help` with an empty home, so
// it runs only on linux x64. It reads each help text with the app's own parser, so a layout the
// app can't read stops here. A rerun on the same release rewrites the file byte for byte.
//
// Usage: bun scripts/wacli-generate.ts <version>, such as 0.28.0
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fields, globalFlags, parseFlags } from "../packages/wacli/invocation.ts";

const repo = "steipete/wacli";
const version = process.argv[2];
if (version === undefined || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("usage: bun scripts/wacli-generate.ts <version>, such as 0.28.0");

// The queries: research's local reads, each to run under --read-only on alex, av and ixandru
// (TDD D8). Every other command is a mutation. Help text can't tell, so this list is kept by hand.
const queries = new Set([
  "accounts list",
  "accounts show",
  "auth status",
  "calls list",
  "chats list",
  "chats show",
  "contacts resolve",
  "contacts search",
  "contacts show",
  "docs",
  "doctor",
  "groups list",
  "groups participants list",
  "history coverage",
  "history fill",
  "labels list",
  "labels show",
  "messages changes",
  "messages context",
  "messages edits",
  "messages export",
  "messages list",
  "messages search",
  "messages show",
  "messages starred",
  "messages wait",
  "poll show",
  "polls list",
  "store stats",
  "sync health",
  "version",
]);

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const download = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

const tarball = `wacli_${version}_linux_amd64.tar.gz`;
const releaseUrl = `https://github.com/${repo}/releases/download/v${version}`;
const tarballBytes = await download(`${releaseUrl}/${tarball}`);
const checksums = new TextDecoder().decode(await download(`${releaseUrl}/checksums.txt`));
const listed = checksums.split("\n").find((line) => line.endsWith(`  ${tarball}`))?.split(/\s+/)[0];
if (listed !== sha256(tarballBytes)) throw new Error(`${tarball} does not match checksums.txt`);

// The lines of one help section, from its title to the next blank line.
const section = (help: string, title: string) => new RegExp(`(?:^|\\n)${title}\\n((?:.+\\n?)+)`).exec(help)?.[1]?.trimEnd().split("\n") ?? [];
const flagName = (line: string) => parseFlags(line)[0]?.name ?? "";
const rootGlobals = new Set(globalFlags.map((flag) => flag.name));

const work = mkdtempSync(join(tmpdir(), "wacli-generate-"));
const commands: [string, "q" | "m", string][] = [];
try {
  writeFileSync(join(work, tarball), tarballBytes);
  execFileSync("tar", ["xzf", tarball, "./wacli"], { cwd: work });
  const home = join(work, "home");
  mkdirSync(home);
  const help = (words: string[]) =>
    execFileSync(join(work, "wacli"), [...words, "--help"], { cwd: work, env: { PATH: process.env.PATH ?? "", HOME: home } }).toString("utf8");

  const visit = (words: string[]) => {
    const text = help(words);
    if (section(text, "Usage:").some((line) => !line.endsWith("[command]"))) {
      const globals = section(text, "Global Flags:");
      const inherited = globals.filter((line) => !rootGlobals.has(flagName(line)));
      const root = parseFlags(globals.filter((line) => !inherited.includes(line)).join("\n"));
      if (JSON.stringify(root) !== JSON.stringify(globalFlags)) throw new Error(`wacli ${words.join(" ")}: Global Flags differ from invocation.ts`);
      // Flags a group declares for its subcommands (contacts alias, contacts tags) show under
      // Global Flags. They move into Flags, in cobra's name order, so they become inputs too.
      const own = text.split("\nGlobal Flags:\n")[0] ?? "";
      const flags = section(own, "Flags:");
      const merged = [...flags, ...inherited].sort((a, b) => (flagName(a) < flagName(b) ? -1 : 1));
      const stored = own.replace(flags.join("\n"), merged.join("\n")).trimEnd();
      fields(stored);
      commands.push([words.join("."), queries.has(words.join(" ")) ? "q" : "m", stored]);
    }
    for (const line of section(text, "Available Commands:")) {
      const name = line.trim().split(/\s+/)[0] ?? "";
      if (name !== "help" && name !== "completion") visit([...words, name]);
    }
  };
  visit([]);
} finally {
  rmSync(work, { recursive: true, force: true });
}

const missing = [...queries].filter((path) => !commands.some(([dotted]) => dotted === path.replaceAll(" ", ".")));
if (missing.length > 0) throw new Error(`queries that are not wacli ${version} commands: ${missing.join(", ")}`);

commands.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
// ASCII only, one command per line.
const literal = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const output = `// Generated by scripts/wacli-generate.ts ${version}. Do not edit.

export const wacliVersion = ${literal(version)};
export const tarballSha256 = ${literal(sha256(tarballBytes))};

/** Each command's path (words joined by dots), "q" for a query or "m" for a mutation, and its help up to "Global Flags:". */
export const commands: readonly (readonly [path: string, kind: "q" | "m", help: string])[] = [
${commands.map(literal).join(",\n")},
];
`;
writeFileSync(new URL("../packages/wacli/commands.ts", import.meta.url), output);
const count = commands.filter(([, kind]) => kind === "q").length;
console.log(`wacli ${version}: ${commands.length} commands (${count} queries), ${output.length} bytes`);
