// Writes packages/gogcli/commands.ts from one gog release: every leaf command with its help,
// positionals and flags as `gog schema --json` prints them, gog's global flags once, and whether
// gog's own read-only safety profile allows the command.
//
// The script downloads the linux amd64 release tarball, checks it against the release's
// checksums.txt the way the gateway's runner image does, and runs `gog schema --json` with an
// empty home, so it runs only on linux x64. It reads safety-profiles/readonly.yaml at the commit
// named in the schema's build string. The header records both inputs' SHA-256, so a rerun on the
// same release rewrites the file byte for byte.
//
// Usage: bun scripts/gogcli-generate.ts <version>, such as 0.49.0
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = "openclaw/gogcli";
const version = process.argv[2];
if (version === undefined || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("usage: bun scripts/gogcli-generate.ts <version>, such as 0.49.0");

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const download = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

// ---- gog's schema, from the release binary

interface SchemaFlag {
  name: string;
  type: string;
  help?: string;
  required?: boolean;
  cumulative?: boolean;
  default?: string | null;
  has_default?: boolean;
  enum?: string[] | null;
}
interface SchemaNode {
  path: string;
  help?: string;
  usage?: string;
  flags?: SchemaFlag[] | null;
  positionals?: SchemaFlag[] | null;
  subcommands?: SchemaNode[] | null;
}

const tarball = `gogcli_${version}_linux_amd64.tar.gz`;
const releaseUrl = `https://github.com/${repo}/releases/download/v${version}`;
const tarballBytes = await download(`${releaseUrl}/${tarball}`);
const checksums = new TextDecoder().decode(await download(`${releaseUrl}/checksums.txt`));
const listed = checksums.split("\n").find((line) => line.endsWith(`  ${tarball}`))?.split(/\s+/)[0];
if (listed !== sha256(tarballBytes)) throw new Error(`${tarball} does not match checksums.txt`);

const work = mkdtempSync(join(tmpdir(), "gogcli-generate-"));
let schema: { build: string; command: SchemaNode };
try {
  writeFileSync(join(work, tarball), tarballBytes);
  execFileSync("tar", ["xzf", tarball, "./gog"], { cwd: work });
  const home = join(work, "home");
  const env = { PATH: process.env.PATH ?? "", HOME: home, GOG_HOME: home };
  schema = JSON.parse(execFileSync(join(work, "gog"), ["schema", "--json"], { cwd: work, env, maxBuffer: 64 << 20 }).toString("utf8"));
} finally {
  rmSync(work, { recursive: true, force: true });
}

// "gog gmail (mail,email) thread (threads,read) get (info,show)" -> ["gmail", "thread", "get"]
const words = (path: string) => path.replace(/ \([^)]*\)/g, "").split(" ").slice(1);

const leaves: SchemaNode[] = [];
const visit = (node: SchemaNode) => {
  const children = node.subcommands ?? [];
  if (children.length === 0) leaves.push(node);
  else children.forEach(visit);
};
schema.command.subcommands?.forEach(visit);

// Kong's own --help and --version are not gog's flags.
const globalFlags = (schema.command.flags ?? []).filter((flag) => !flag.type.startsWith("kong."));
const globalNames = new Set((schema.command.flags ?? []).map((flag) => flag.name));

// ---- gog's read-only profile, read the way cmd/bake-safety-profile reads it

const commit = /\(([0-9a-f]{7,40}) /.exec(schema.build)?.[1];
if (commit === undefined) throw new Error(`no commit in build "${schema.build}"`);
const profileBytes = await download(`https://raw.githubusercontent.com/${repo}/${commit}/safety-profiles/readonly.yaml`);

type Yaml = boolean | string | { [key: string]: Yaml };
/** The profile's YAML subset: nested mappings of booleans, plus a name and description. */
const parseYaml = (text: string): { [key: string]: Yaml } => {
  const root: { [key: string]: Yaml } = {};
  const stack: { indent: number; map: { [key: string]: Yaml } }[] = [{ indent: -1, map: root }];
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const match = /^( *)([^:#]+):(?: +(.*))?$/.exec(line);
    if (match === null) throw new Error(`readonly.yaml: cannot read "${line}"`);
    const [, spaces = "", key = "", value] = match;
    while (stack[stack.length - 1].indent >= spaces.length) stack.pop();
    const parent = stack[stack.length - 1].map;
    if (value === undefined) {
      const child = {};
      parent[key] = child;
      stack.push({ indent: spaces.length, map: child });
    } else parent[key] = value === "true" ? true : value === "false" ? false : value;
  }
  return root;
};

// parse.go: nested keys join with ".", "aliases:" adds no prefix, true allows and false denies.
const allow = new Set<string>();
const deny = new Set<string>();
const flatten = (prefix: string[], value: Yaml) => {
  if (typeof value === "boolean") (value ? allow : deny).add(prefix.join(".").toLowerCase());
  else if (typeof value === "object") for (const [key, child] of Object.entries(value)) flatten([...prefix, key], child);
  else throw new Error(`readonly.yaml: unsupported value at ${prefix.join(".")}`);
};
for (const [key, value] of Object.entries(parseYaml(new TextDecoder().decode(profileBytes)))) {
  if (key === "name" || key === "description") continue;
  flatten(key === "aliases" ? [] : [key], value);
}

// safety_profile.go allowsCommandPath. A profile with allow rules blocks every leaf it doesn't allow.
const prefixes = (path: string[]) => path.map((_, i) => path.slice(0, i + 1).join("."));
const isRead = (path: string[]) => {
  if (prefixes(path).some((rule) => deny.has(rule))) return false;
  if (path.join(".") === "sheets.batch-request") return allow.has("sheets.batch-request");
  return prefixes(path).some((rule) => allow.has(rule));
};

// ---- download commands (TDD D7)

// The commands that write a downloaded file, and the flag that says where. gog's default for the
// `out` ones is its config folder; for `out-dir`, its working folder. `gmail drafts get --download`
// always writes to the config folder and has no such flag.
type Download = "out" | "out-dir" | "config-only";
const downloads: Record<string, Download> = {
  "gmail.attachment": "out",
  "drive.download": "out",
  download: "out",
  "docs.export": "out",
  "sheets.export": "out",
  "slides.export": "out",
  "photos.download": "out",
  "photos.picker.download": "out",
  "gmail.thread.get": "out-dir",
  "gmail.thread.attachments": "out-dir",
  "gmail.drafts.get": "config-only",
};

// ---- commands.ts

const field = (flag: SchemaFlag) => ({
  name: flag.name,
  type: flag.type,
  help: flag.help ?? "",
  ...(flag.required === true ? { required: true } : {}),
  ...(flag.cumulative === true ? { cumulative: true } : {}),
  ...(flag.has_default === true && typeof flag.default === "string" ? { default: flag.default } : {}),
  ...(Array.isArray(flag.enum) && flag.enum.length > 0 ? { enum: flag.enum } : {}),
});
const commands = leaves.map((leaf) => {
  const path = words(leaf.path).join(".");
  const flags = (leaf.flags ?? []).filter((flag) => !globalNames.has(flag.name)).map(field);
  const download = downloads[path];
  const downloadFlag = flags.find((flag) => flag.name === "out" || flag.name === "out-dir")?.name ?? "config-only";
  if (download !== undefined && download !== downloadFlag) throw new Error(`${path}: listed as a ${download} download, but gog ${version} has ${downloadFlag}`);
  return {
    path,
    read: isRead(words(leaf.path)),
    help: leaf.help ?? "",
    usage: `gog ${leaf.usage ?? ""}`,
    ...(download === undefined ? {} : { download }),
    positionals: (leaf.positionals ?? []).map(field),
    flags,
  };
});
const missing = Object.keys(downloads).filter((path) => !commands.some((command) => command.path === path));
if (missing.length > 0) throw new Error(`downloads list names commands gog ${version} lacks: ${missing.join(", ")}`);

// ASCII only, one command per line.
const literal = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const output = `// Generated by scripts/gogcli-generate.ts ${version}. Do not edit.
// ${tarball} sha256 ${sha256(tarballBytes)}
// safety-profiles/readonly.yaml at ${commit} sha256 ${sha256(profileBytes)}

/** A positional or flag as gog's schema declares it; \`type\` is gog's Go type, such as \`int64\` or \`[]string\`. */
export interface GogField {
  readonly name: string;
  readonly type: string;
  readonly help: string;
  readonly required?: boolean;
  readonly cumulative?: boolean;
  readonly default?: string;
  readonly enum?: readonly string[];
}

/** A gog leaf command. \`path\` is its words joined by dots; \`read\` is true when gog's readonly profile allows it. */
export interface GogCommand {
  readonly path: string;
  readonly read: boolean;
  readonly help: string;
  readonly usage: string;
  /** On a command that downloads a file: the flag that says where, or \`config-only\` when gog always writes to its config folder. */
  readonly download?: "out" | "out-dir" | "config-only";
  readonly positionals: readonly GogField[];
  readonly flags: readonly GogField[];
}

export const gogVersion = ${literal(version)};
export const gogBuild = ${literal(schema.build)};

export const globalFlags: readonly GogField[] = [
${globalFlags.map((flag) => literal(field(flag))).join(",\n")},
];

export const commands: readonly GogCommand[] = [
${commands.map(literal).join(",\n")},
];
`;
writeFileSync(new URL("../packages/gogcli/commands.ts", import.meta.url), output);
const reads = commands.filter((command) => command.read).length;
console.log(`gogcli: ${commands.length} commands (${reads} reads, ${commands.length - reads} writes), ${globalFlags.length} global flags, ${schema.build}`);
