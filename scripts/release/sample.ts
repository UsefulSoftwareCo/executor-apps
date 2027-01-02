// The simplest input a tool's schema accepts, so that a call gets as far as the tool's approval rule.

type Json = Record<string, any>;

/** The word a description offers for a field, as in `response is "accepted", "declined" or "tentative"`. */
const offered = (key: string, ...descriptions: ReadonlyArray<unknown>) => {
  const words = new RegExp(`\\b${RegExp.escape(key)}\\b[^."]{0,40}"([A-Za-z][\\w-]*)"`, "u");
  for (const description of descriptions) if (typeof description === "string") {
    const word = words.exec(`${key} ${description}`)?.[1] ?? words.exec(description)?.[1];
    if (word !== undefined) return word;
  }
  return undefined;
};

/** A schema with its own fields and one of its variants: the variant says more about a field both name. */
const together = (own: Json, variant: Json): Json => ({
  ...own,
  ...variant,
  properties: { ...own.properties, ...variant.properties },
  required: [...new Set([...(own.required ?? []), ...(variant.required ?? [])])],
});

/** Whether a text keeps to the length and pattern a schema asks for. */
const fits = (text: string, { pattern, minLength, maxLength }: Json) => {
  if (text.length < (minLength ?? 0) || text.length > (maxLength ?? Infinity)) return false;
  try {
    return typeof pattern !== "string" || new RegExp(pattern, "u").test(text);
  } catch {
    return true; // No pattern this language knows, so nothing to go by.
  }
};

/** Where the group that opens at `start` ends, or -1. */
const closes = (pattern: string, start: number) => {
  let depth = 0;
  let inClass = false;
  for (let at = start; at < pattern.length; at += 1) {
    const each = pattern[at];
    if (each === "\\") at += 1;
    else if (inClass) inClass = each !== "]";
    else if (each === "[") inClass = true;
    else if (each === "(") depth += 1;
    else if (each === ")" && (depth -= 1) === 0) return at;
  }
  return -1;
};

/** A text, at least `length` long where it can be, for a pattern of characters, classes, counts, groups and choices. */
const matching = (pattern: string, length = 0): string | undefined => {
  const count = /(?:\{(\d+)(,(\d*))?\}|([*+?]))?\??/uy;
  const one = /\[(?:\\.|[^\]\\])+\]|\\.|[^\\[\](){}*+?|^$]/uy;
  const found: { text: string; times: number; most: number }[] = [];
  const end = () => {
    let missing = length - found.reduce((total, { text, times }) => total + text.length * times, 0);
    for (const part of found) {
      const more = Math.max(0, Math.min(part.text === "" ? 0 : Math.ceil(missing / part.text.length), part.most - part.times));
      part.times += more;
      missing -= more * part.text.length;
    }
    return found.map(({ text, times }) => text.repeat(times)).join("");
  };
  for (let at = pattern.startsWith("^") ? 1 : 0; at < pattern.length; ) {
    // The first choice will do.
    if (pattern[at] === "|" || (pattern[at] === "$" && (at + 1 === pattern.length || pattern[at + 1] === "|"))) return end();
    let text: string | undefined;
    if (pattern[at] === "(") {
      const close = closes(pattern, at);
      const inner = pattern.slice(at + 1, close).replace(/^\?:/u, "");
      if (close === -1 || inner.startsWith("?")) return undefined;
      text = matching(inner);
      at = close + 1;
    } else {
      one.lastIndex = at;
      const part = one.exec(pattern)?.[0];
      if (part === undefined) return undefined;
      const only = new RegExp(`^${part}$`, "u");
      text = part.length === 1 && part !== "." ? part : [..."a1A-_./:@ "].find((each) => only.test(each));
      at = one.lastIndex;
    }
    if (text === undefined) return undefined;
    count.lastIndex = at;
    const [all, least, range, most, sign] = count.exec(pattern) as unknown as [string, string?, string?, string?, string?];
    at += all.length;
    const times = least !== undefined ? Number(least) : sign === "*" || sign === "?" ? 0 : 1;
    found.push({ text, times, most: sign === "*" || sign === "+" || (range !== undefined && most === "") ? Infinity : most ? Number(most) : sign === "?" ? 1 : times });
  }
  return end();
};

/** A schema that points to another one, as that one with what it says itself. */
const pointed = ({ $ref, ...own }: Json, root: Json): Json | undefined => {
  const target = $ref.split("/").slice(1).reduce((at: any, key: string) => at?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], root);
  return target === undefined ? undefined : { ...target, ...own };
};

const notes = new Set(["title", "description", "example", "examples", "deprecated", "readOnly", "writeOnly"]);

/** Some descriptions state an empty default, or one of another type than the field takes. */
const usable = (value: unknown, { type }: Json) => {
  const own = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  return value !== "" && (type === undefined || [type].flat().some((each) => each === own || (each === "integer" && Number.isInteger(value))));
};

/** The simplest input a schema accepts, or undefined when this cannot tell. `about` describes the tool. */
export const sample = (schema: Json, root: Json, about = "", depth = 0): unknown => {
  if (depth > 20) return undefined;
  if (typeof schema.$ref === "string") {
    const target = pointed(schema, root);
    return target === undefined ? undefined : sample(target, root, about, depth + 1);
  }
  if ("const" in schema) return schema.const;
  if ("default" in schema && usable(schema.default, schema)) return schema.default;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  for (const key of ["anyOf", "oneOf"]) if (Array.isArray(schema[key])) {
    const { [key]: variants, ...own } = schema;
    let first: Json | undefined = variants[0];
    for (let at = 0; typeof first?.$ref === "string" && at < 20; at += 1) first = pointed(first, root);
    return first === undefined ? undefined : sample(own.properties === undefined ? first : together(own, first), root, about, depth + 1);
  }
  // A part that only adds a note says nothing about the input.
  const says = (part: Json) => Object.keys(part).some((key) => !notes.has(key));
  const all = Array.isArray(schema.allOf) ? schema.allOf.filter(says).map((part: Json) => sample(part, root, about, depth + 1)) : [];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === undefined && schema.properties === undefined) {
    const plain = all.find((part: unknown) => part !== undefined && typeof part !== "object");
    if (plain !== undefined) return plain;
  }
  switch (type ?? (schema.properties || all.length > 0 ? "object" : undefined)) {
    case "object": {
      const properties = (schema.properties ?? {}) as Record<string, Json>;
      // A fixed field tells variants apart, also where the schema does not require it.
      const fixed = Object.keys(properties).filter((key) => "const" in properties[key]!);
      const value: Json = Object.assign(
        {},
        ...all.filter((part: unknown) => typeof part === "object"),
        Object.fromEntries([...new Set([...fixed, ...((schema.required ?? []) as string[])])].map((key) => [key, field(key, properties[key] ?? {}, root, about, depth)])),
      );
      for (const key of Object.keys(properties)) if (!(key in value) && Object.keys(value).length < (schema.minProperties ?? 0)) value[key] = field(key, properties[key]!, root, about, depth);
      for (let more = Object.keys(value).length; more < (schema.minProperties ?? 0); more += 1)
        value[`x${more}`] = sample(typeof schema.additionalProperties === "object" ? schema.additionalProperties : {}, root, about, depth + 1);
      return value;
    }
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items ?? {}, root, about, depth + 1));
    case "string": {
      const plain = schema.format === "uuid" ? "00000000-0000-4000-8000-000000000000" : schema.format === "date-time" ? "2026-01-01T00:00:00Z" : schema.format === "date" ? "2026-01-01" : schema.format === "uri" ? "https://example.com" : schema.format === "email" ? "a@example.com" : "x".repeat(Math.max(1, schema.minLength ?? 1));
      const other = fits(plain, schema) || typeof schema.pattern !== "string" ? undefined : matching(schema.pattern, schema.minLength ?? 0);
      return other !== undefined && fits(other, schema) ? other : plain;
    }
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
  const word = open ? offered(key, schema.description, about) : undefined;
  return word !== undefined && fits(word, schema) ? word : sample(schema, root, about, depth + 1);
};
