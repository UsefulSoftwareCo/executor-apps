// Validates that every provider across the catalog (or named packages) has distinct, non-blank
// rendered sign-in method labels, and enforces the 40-character limit on labels (except legacy
// entries listed in scripts/long-labels.tsv).
// Usage: bun scripts/check-auth-labels.ts [package...]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const packagesDir = join(root, "packages");
const longLabelsPath = join(root, "scripts/long-labels.tsv");

const keptLongLabels = new Set(
  readFileSync(longLabelsPath, "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#")),
);

interface RawAuthMethod {
  readonly _tag?: string;
  readonly label?: unknown;
}

interface RawProvider {
  readonly name?: string;
  readonly auth?: Record<string, RawAuthMethod>;
}

interface RawRequirement {
  readonly provider?: RawProvider;
  readonly name?: string;
  readonly auth?: Record<string, RawAuthMethod>;
}

const args = process.argv.slice(2);
const targets =
  args.length > 0
    ? args
    : readdirSync(packagesDir)
        .filter((name) => !name.startsWith("."))
        .sort();

const failures: string[] = [];
let providersChecked = 0;

for (const pkg of targets) {
  const indexFile = join(packagesDir, pkg, "index.ts");
  let app: { accounts?: { app?: Record<string, RawRequirement>; user?: Record<string, RawRequirement> } };
  try {
    app = (await import(indexFile)).default;
  } catch (error) {
    failures.push(`${pkg}: failed to load index.ts: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }

  const accounts = app?.accounts ?? {};
  const slots = [
    ...Object.entries(accounts.app ?? {}).map(([slot, req]) => ["app", slot, req] as const),
    ...Object.entries(accounts.user ?? {}).map(([slot, req]) => ["user", slot, req] as const),
  ];

  for (const [, slot, req] of slots) {
    const provider = req?.provider ?? req;
    const providerName = provider?.name ?? slot;
    const auth = provider?.auth ?? {};
    providersChecked += 1;

    const byLabel = new Map<string, { display: string; methods: string[] }>();
    for (const [method, spec] of Object.entries(auth)) {
      const explicit = typeof spec?.label === "string" ? spec.label : undefined;
      if (explicit !== undefined && explicit.trim().length === 0) {
        failures.push(`${pkg} (${providerName}): auth method "${method}" has a blank label.`);
        continue;
      }
      if (explicit !== undefined && explicit.length > 40 && !keptLongLabels.has(`${pkg}\t${method}`)) {
        failures.push(
          `${pkg}: label of ${method} is ${explicit.length} characters, more than 40: "${explicit}". ` +
            'Use a short name such as "API key" and move the explanation to the guide or a field description.',
        );
      }
      const rendered =
        spec?._tag === "oauth2" ? (explicit ?? `Sign in with ${providerName}`) : (explicit ?? "");
      if (rendered.trim().length === 0) {
        failures.push(`${pkg} (${providerName}): auth method "${method}" renders an empty label.`);
        continue;
      }
      const key = rendered.trim().toLowerCase();
      const entry = byLabel.get(key);
      if (entry !== undefined) entry.methods.push(method);
      else byLabel.set(key, { display: rendered.trim(), methods: [method] });
    }

    for (const { display, methods } of byLabel.values()) {
      if (methods.length > 1) {
        failures.push(
          `${pkg} (${providerName}): auth methods ${methods.map((m) => `"${m}"`).join(", ")} ` +
            `render the same sign-in label "${display}". Give each auth method a distinct label.`,
        );
      }
    }
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exit(1);
}

console.log(`Checked ${targets.length} packages (${providersChecked} providers): all sign-in method labels are distinct and valid.`);
