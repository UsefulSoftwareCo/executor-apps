import type { JsonObject } from "apps";
import { Data, Effect, Option, Predicate } from "effect";

// Ubiquiti's published OpenAPI documents, as scripts/vendor-openapi.ts commits them, need changes
// before Executor can use them well. `correct` makes them when the package loads: generic
// transforms that read the document they change, then named corrections for what the console
// accepts and the spec gets wrong. A correction whose target is missing fails, naming itself, so a
// version bump that no longer fits fails in the tests and in scripts/tools.ts, not for agents.

export type Json = null | boolean | number | string | Json[] | Mutable;
export type Mutable = { [key: string]: Json };

/**
 * One named change to a document: `edit` receives the value at `pointer` and returns its replacement,
 * or undefined to remove it. It returns none when the value no longer has the shape it corrects.
 */
export type Correction = {
  readonly name: string;
  readonly pointer: string;
  readonly edit: (target: Json) => Option.Option<Json | undefined>;
};

/** A named correction's target is gone from the spec, usually after a version bump. */
export class CorrectionNoLongerFits extends Data.TaggedError("CorrectionNoLongerFits")<{
  readonly correction: string;
  readonly spec: string;
  readonly pointer: string;
}> {
  override get message() {
    return `UniFi correction "${this.correction}" no longer fits ${this.spec}: ${this.pointer} is missing`;
  }
}

/** The spec has a shape the transforms can't correct, such as a discriminator that doesn't resolve. */
export class SpecUnsupported extends Data.TaggedError("SpecUnsupported")<{ readonly spec: string; readonly problem: string }> {
  override get message() {
    return `${this.spec}: ${this.problem}`;
  }
}

/** A JSON object, as opposed to an array or a scalar. */
export const isJsonObject = (value: Json | undefined): value is Mutable => Predicate.isObject(value);
const isObject = isJsonObject;

/** The object at `key` of `parent`, created empty when it is missing or not an object. */
const objectAt = (parent: Mutable, key: string): Mutable => {
  const value = parent[key];
  if (isObject(value)) return value;
  const created: Mutable = {};
  parent[key] = created;
  return created;
};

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
          .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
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
      if (key === "$ref" && Predicate.isString(item) && item.startsWith("#/components/")) out[key] = target(item);
      else if (key === "discriminator" && isObject(item) && isObject(item.mapping))
        out[key] = {
          ...item,
          mapping: Object.fromEntries(
            Object.entries(item.mapping).map(([k, ref]) => [k, Predicate.isString(ref) && ref.startsWith("#/components/") ? target(ref) : ref]),
          ),
        };
      else out[key] = rewrite(item);
    }
    return out;
  };
  const rewritten = rewrite(document);
  return isObject(rewritten) ? rewritten : document;
};

/** The statuses UniFi explains in its error body; connector.ts rewrites them into UniFiError. */
export const declaredErrorStatuses: readonly number[] = [400, 404, 405, 408, 409, 422, 429];

const methods = new Set(["get", "put", "post", "delete", "patch", "head", "options", "trace"]);

const label = (document: Mutable) => {
  const info = isObject(document.info) ? document.info : {};
  return `${Predicate.isString(info.title) ? info.title : "the document"} ${Predicate.isString(info.version) ? info.version : ""}`.trim();
};

/**
 * The framework shows an error's message only when the operation declares that status with a schema
 * requiring a `_tag` constant, and it reads only explicit three-digit statuses. Declare one shared
 * UniFiError response on every operation for each status UniFi explains, replacing what the spec says.
 */
export const declareErrors = Effect.fnUntraced(function* (document: Mutable) {
  const components = objectAt(document, "components");
  const schemas = objectAt(components, "schemas");
  const responses = objectAt(components, "responses");
  if ("UniFiError" in schemas || "UniFiError" in responses)
    return yield* new SpecUnsupported({ spec: label(document), problem: "it already has a UniFiError component" });
  schemas.UniFiError = {
    type: "object",
    description: "UniFi rejected the request.",
    required: ["_tag", "message"],
    properties: { _tag: { type: "string", const: "UniFiError" }, message: { type: "string" } },
  };
  responses.UniFiError = {
    description: "UniFi rejected the request.",
    content: { "application/json": { schema: { $ref: "#/components/schemas/UniFiError" } } },
  };
  for (const item of Object.values(isObject(document.paths) ? document.paths : {})) {
    if (!isObject(item)) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (!methods.has(method) || !isObject(operation)) continue;
      const declared = objectAt(operation, "responses");
      for (const status of declaredErrorStatuses) declared[String(status)] = { $ref: "#/components/responses/UniFiError" };
    }
  }
  return document;
});

const apply = Effect.fnUntraced(function* (document: Mutable, { name, pointer, edit }: Correction) {
  const tokens = pointer.split("/").slice(1).map(unescape);
  const key = tokens.pop();
  let parent: Json | undefined = document;
  for (const token of tokens) parent = isObject(parent) ? parent[token] : Array.isArray(parent) ? parent[Number(token)] : undefined;
  const target = key === undefined || !isObject(parent) ? undefined : parent[key];
  if (key === undefined || !isObject(parent) || target === undefined)
    return yield* new CorrectionNoLongerFits({ correction: name, spec: label(document), pointer });
  const edited = edit(target);
  if (Option.isNone(edited)) return yield* new CorrectionNoLongerFits({ correction: name, spec: label(document), pointer });
  const value = edited.value;
  if (value === undefined) delete parent[key];
  else parent[key] = value;
  return document;
});

/**
 * OpenAPI declares a type-dependent schema as a base with a `discriminator`, whose variants are
 * `allOf: [base, {...}]`. JSON Schema treats `discriminator` as an annotation, so a validator checks
 * only the base. For each base B add `BVariants`, a `oneOf` with one alternative per mapping entry
 * that fixes the property with `const`, and point every reference to B at it, except a variant's own
 * `allOf` reference to its base. Executor then checks each type's fields and names what's missing.
 */
export const typedVariants = Effect.fnUntraced(function* (document: Mutable) {
  const components = document.components;
  const schemas = isObject(components) && isObject(components.schemas) ? components.schemas : undefined;
  if (!isObject(components) || schemas === undefined) return document;
  const prefix = "#/components/schemas/";
  const unsupported = (problem: string) => new SpecUnsupported({ spec: label(document), problem });
  const bases = new Map<string, { property: string; mapping: Record<string, string> }>();
  for (const [name, schema] of Object.entries(schemas)) {
    if (!isObject(schema) || !isObject(schema.discriminator) || !isObject(schema.discriminator.mapping)) continue;
    const property = schema.discriminator.propertyName;
    if (!Predicate.isString(property)) return yield* unsupported(`${name}'s discriminator names no property`);
    const declared = isObject(schema.properties) ? schema.properties[property] : undefined;
    const allowed: Mutable = isObject(declared) ? declared : {};
    const mapping: Record<string, string> = {};
    for (const [value, ref] of Object.entries(schema.discriminator.mapping)) {
      if (!Predicate.isString(ref) || !ref.startsWith(prefix) || !(ref.slice(prefix.length) in schemas))
        return yield* unsupported(`${name}'s discriminator maps ${value} to ${String(ref)}, which doesn't resolve`);
      if ((Array.isArray(allowed.enum) && !allowed.enum.includes(value)) || ("const" in allowed && allowed.const !== value))
        return yield* unsupported(`${name}'s discriminator value ${value} isn't allowed by its ${property} property`);
      mapping[value] = ref.slice(prefix.length);
    }
    if (`${name}Variants` in schemas) return yield* unsupported(`it already has ${name}Variants`);
    bases.set(name, { property, mapping });
    // A base may declare a field with only a description and leave its type to the variants, such as
    // an ACL rule's sourceFilter. Executor's signatures render the base's untyped field as unknown and
    // hide the variant's type, so drop it from the base; a variant still declares it, and validation
    // accepted any value for it anyway.
    if (isObject(schema.properties))
      for (const [field, value] of Object.entries(schema.properties))
        if (isObject(value) && Object.keys(value).every((k) => ["description", "title", "example", "examples", "deprecated"].includes(k)))
          delete schema.properties[field];
  }
  // A schema that is some base's variant keeps the top-level allOf references that extend its base.
  const variants = new Set([...bases.values()].flatMap(({ mapping }) => Object.values(mapping)));
  const retarget = (value: Json, keep?: string): Json => {
    if (Array.isArray(value)) return value.map((item) => retarget(item, keep));
    if (!isObject(value)) return value;
    const out: Mutable = {};
    for (const [key, item] of Object.entries(value)) {
      const target = key === "$ref" && Predicate.isString(item) && item.startsWith(prefix) ? item.slice(prefix.length) : undefined;
      out[key] = target !== undefined && target !== keep && bases.has(target) ? `${prefix}${target}Variants` : retarget(item, keep);
    }
    return out;
  };
  for (const [name, schema] of Object.entries(schemas)) {
    if (variants.has(name) && isObject(schema) && Array.isArray(schema.allOf)) {
      const { allOf, ...rest } = schema;
      const retargeted = retarget(rest);
      schemas[name] = {
        ...(isObject(retargeted) ? retargeted : {}),
        allOf: allOf.map((part) => (isObject(part) && Predicate.isString(part.$ref) ? part : retarget(part))),
      };
    } else schemas[name] = retarget(schema);
  }
  for (const [key, value] of Object.entries(document)) if (key !== "components") document[key] = retarget(value);
  for (const [section, entries] of Object.entries(components)) if (section !== "schemas") components[section] = retarget(entries);
  // Executor's signatures stop at 8 levels of nesting, and each allOf or $ref hop costs levels, so
  // an alternative is the variant flattened into one object where its allOf chain allows it.
  type Flat = { properties: Mutable; required: string[] };
  const flatten = (schema: Json | undefined, seen: ReadonlySet<string>): Flat | undefined => {
    if (!isObject(schema)) return undefined;
    if (Predicate.isString(schema.$ref)) {
      const target = schema.$ref.startsWith(prefix) ? schema.$ref.slice(prefix.length) : undefined;
      if (target === undefined || seen.has(target) || Object.keys(schema).length > 1) return undefined;
      return flatten(schemas[target], new Set([...seen, target]));
    }
    const { allOf, description, title, discriminator, type, properties, required, ...rest } = schema;
    if (Object.keys(rest).length > 0 || (type !== undefined && type !== "object")) return undefined;
    const flat: Flat = { properties: {}, required: [] };
    const conditional = (value: Json) => isObject(value) && Object.keys(value).every((k) => ["if", "then", "else"].includes(k));
    const merge = (part: Flat) => {
      for (const [field, declared] of Object.entries(part.properties)) {
        const existing = flat.properties[field];
        flat.properties[field] =
          existing === undefined || JSON.stringify(existing) === JSON.stringify(declared)
            ? declared
            : isObject(existing) && isObject(declared) && (conditional(existing) || conditional(declared))
              ? { ...existing, ...declared } // a condition beside its field costs no nesting level
              : { allOf: [existing, declared] };
      }
      for (const field of part.required) if (!flat.required.includes(field)) flat.required.push(field);
    };
    merge({
      properties: isObject(properties) ? properties : {},
      required: Array.isArray(required) ? required.filter(Predicate.isString) : [],
    });
    for (const part of Array.isArray(allOf) ? allOf : []) {
      const flatPart = flatten(part, seen);
      if (flatPart === undefined) return undefined;
      merge(flatPart);
    }
    return flat;
  };
  for (const [name, { property, mapping }] of bases) {
    const base = schemas[name];
    // Values that share a variant share one alternative, such as Network's 48 named protocols.
    const byVariant = new Map<string, string[]>();
    for (const [value, variant] of Object.entries(mapping)) byVariant.set(variant, [...(byVariant.get(variant) ?? []), value]);
    schemas[`${name}Variants`] = {
      ...(isObject(base) && Predicate.isString(base.description) ? { description: base.description } : {}),
      oneOf: [...byVariant].map(([variant, values]): Json => {
        const fixed: Mutable = values.length === 1 ? { const: values[0] ?? null } : { enum: values };
        const flat = flatten({ $ref: `${prefix}${variant}` }, new Set());
        if (flat === undefined)
          return { allOf: [{ $ref: `${prefix}${variant}` }, { type: "object", properties: { [property]: fixed }, required: [property] }] };
        const variantSchema = schemas[variant];
        const description = isObject(variantSchema) ? variantSchema.description : undefined;
        return {
          type: "object",
          ...(Predicate.isString(description) ? { description } : {}),
          properties: { ...flat.properties, [property]: fixed },
          required: flat.required.includes(property) ? flat.required : [...flat.required, property],
        };
      }),
    };
  }
  // An alternative whose variant is itself a base selects among that base's variants too.
  for (const name of bases.keys()) schemas[`${name}Variants`] = retarget(schemas[`${name}Variants`] ?? null, name);
  return document;
});

/**
 * Protect closes some bodies as `{ allOf: [{ $ref }], additionalProperties: false }`. In JSON Schema,
 * additionalProperties sees only properties declared beside it, and there are none, so every
 * documented field is rejected. `unevaluatedProperties: false` closes the object over the fields the
 * allOf declares, which is what the spec means.
 */
export const closedAllOf = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(closedAllOf);
  if (!isObject(value)) return value;
  const out: Mutable = {};
  for (const [key, item] of Object.entries(value)) out[key] = closedAllOf(item);
  if (Array.isArray(out.allOf) && out.additionalProperties === false && out.properties === undefined) {
    delete out.additionalProperties;
    out.unevaluatedProperties = false;
  }
  return out;
};

/**
 * A corrected copy of `document`; the input is left unchanged. Named corrections run before
 * `typedVariants`, so one can fix a discriminator the variant fit checks would reject.
 */
export const correct = Effect.fn("unifi.correctSpec")(function* (document: object, corrections: readonly Correction[] = []) {
  const copy = toJson(document);
  if (!isObject(copy)) return yield* new SpecUnsupported({ spec: "the document", problem: "it isn't a JSON object" });
  let corrected = yield* declareErrors(refSafeNames(copy));
  for (const correction of corrections) corrected = yield* apply(corrected, correction);
  const closed = closedAllOf(yield* typedVariants(corrected));
  const result: JsonObject = isObject(closed) ? closed : corrected;
  return result;
});

/** A copy of parsed JSON, typed as JSON: the vendored documents hold only JSON values. */
const toJson = (value: unknown): Json => {
  if (Predicate.isNull(value) || Predicate.isBoolean(value) || Predicate.isNumber(value) || Predicate.isString(value)) return value;
  if (Array.isArray(value)) return value.map(toJson);
  if (Predicate.isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toJson(item)]));
  return null;
};
