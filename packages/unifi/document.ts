import type { JsonObject } from "apps";

// Ubiquiti's published OpenAPI documents, as scripts/vendor-openapi.ts commits them, need changes
// before Executor can use them well. `correct` makes them when the package loads: generic
// transforms that read the document they change, then named corrections for what the console
// accepts and the spec gets wrong. A correction whose target is missing throws, naming itself, so a
// version bump that no longer fits fails in the tests and in scripts/tools.ts, not for agents.

type Json = null | boolean | number | string | Json[] | Mutable;
type Mutable = { [key: string]: Json };

/** One named change to a document: `edit` receives the value at `pointer` and returns its replacement, or undefined to remove it. */
export type Correction = { readonly name: string; readonly pointer: string; readonly edit: (target: Json) => Json | undefined };

const isObject = (value: unknown): value is Mutable => value !== null && typeof value === "object" && !Array.isArray(value);

const isSafe = (name: string) => /^[A-Za-z0-9_.-]+$/.test(name);

const unescape = (token: string) => token.replaceAll("~1", "/").replaceAll("~0", "~");

/**
 * Executor's tool signatures can't follow a `$ref` whose component name needs percent-encoding, such
 * as `Create or update firewall zone`, and show the body as `unknown`. Give every such component a
 * PascalCase name and rewrite the references to it.
 */
export const refSafeNames = (document: Mutable): Mutable => {
  const renames = new Map<string, string>();
  const components = isObject(document.components) ? document.components : {};
  for (const [section, entries] of Object.entries(components)) {
    if (!isObject(entries)) continue;
    const renamed: Mutable = {};
    const safeNames = new Set(Object.keys(entries).filter(isSafe));
    for (const [name, value] of Object.entries(entries)) {
      let safe = name;
      if (!isSafe(name)) {
        const base = name
          .split(/[^A-Za-z0-9]+/)
          .filter((word) => word !== "")
          .map((word) => word[0]!.toUpperCase() + word.slice(1))
          .join("");
        // Network has both "IP Address selector" and "IP address selector"; the later one in
        // document order gets a number.
        safe = base;
        for (let n = 2; safe in renamed || safeNames.has(safe); n++) safe = `${base}${n}`;
      }
      renamed[safe] = value;
      if (safe !== name) renames.set(`#/components/${section}/${name}`, `#/components/${section}/${safe}`);
    }
    components[section] = renamed;
  }
  if (renames.size === 0) return document;
  const target = (ref: string) => {
    const [, , section, name, ...rest] = ref.split("/");
    const key = `#/components/${section}/${name === undefined ? "" : unescape(name)}`;
    const renamed = renames.get(key);
    return renamed === undefined ? ref : [renamed, ...rest].join("/");
  };
  const rewrite = (value: Json): Json => {
    if (Array.isArray(value)) return value.map(rewrite);
    if (!isObject(value)) return value;
    const out: Mutable = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && typeof item === "string" && item.startsWith("#/components/")) out[key] = target(item);
      else if (key === "discriminator" && isObject(item) && isObject(item.mapping))
        out[key] = {
          ...item,
          mapping: Object.fromEntries(
            Object.entries(item.mapping).map(([k, ref]) => [k, typeof ref === "string" && ref.startsWith("#/components/") ? target(ref) : ref]),
          ),
        };
      else out[key] = rewrite(item);
    }
    return out;
  };
  return rewrite(document) as Mutable;
};

const label = (document: Mutable) => {
  const info = isObject(document.info) ? document.info : {};
  return `${typeof info.title === "string" ? info.title : "the document"} ${typeof info.version === "string" ? info.version : ""}`.trim();
};

const apply = (document: Mutable, { name, pointer, edit }: Correction): Mutable => {
  const tokens = pointer.split("/").slice(1).map(unescape);
  const key = tokens.pop();
  let parent: Json | undefined = document;
  for (const token of tokens) parent = isObject(parent) ? parent[token] : Array.isArray(parent) ? parent[Number(token)] : undefined;
  if (key === undefined || !isObject(parent) || !(key in parent))
    throw new Error(`UniFi correction "${name}" no longer fits ${label(document)}: ${pointer} is missing`);
  const value = edit(parent[key]!);
  if (value === undefined) delete parent[key];
  else parent[key] = value;
  return document;
};

/** Returns a corrected copy of `document`; the input is left unchanged. */
export const correct = (document: object, corrections: readonly Correction[] = []): JsonObject =>
  corrections.reduce(apply, refSafeNames(structuredClone(document) as Mutable)) as unknown as JsonObject;
