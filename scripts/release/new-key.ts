// Makes the key that signs the update list (sign.ts) and stores it as the secret the publish job
// reads, in a GitHub environment only `main` can use. The private key is never printed or written to
// disk; the public key is printed for Executor's code.
// Usage: bun scripts/release/new-key.ts   (needs `gh`, signed in as an admin of this repository)
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";

const environment = "catalog-updates";
const secret = "CATALOG_UPDATES_KEY";
const gh = (args: string[], input?: string) => execFileSync("gh", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "inherit"] });
const repository = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim();

gh(
  ["api", "--method", "PUT", `repos/${repository}/environments/${environment}`, "--input", "-"],
  JSON.stringify({ deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }),
);
const policies = JSON.parse(gh(["api", `repos/${repository}/environments/${environment}/deployment-branch-policies`])) as { branch_policies: { name: string }[] };
if (!policies.branch_policies.some(({ name }) => name === "main"))
  gh(["api", "--method", "POST", `repos/${repository}/environments/${environment}/deployment-branch-policies`, "-f", "name=main", "-f", "type=branch"]);
const now = JSON.parse(gh(["api", `repos/${repository}/environments/${environment}/deployment-branch-policies`])) as { branch_policies: { name: string }[] };
if (now.branch_policies.length !== 1 || now.branch_policies[0]!.name !== "main") throw new Error("the environment is open to more than main; nothing was stored");

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
// Printed first: if storing fails after GitHub took the key, this is still the one that belongs to it.
console.log(`Public key: ${publicKey.export({ format: "der", type: "spki" }).toString("base64")}`);
const stored = spawnSync("gh", ["secret", "set", secret, "--env", environment, "--repo", repository], {
  input: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  stdio: ["pipe", "ignore", "inherit"],
});
if (stored.status !== 0) throw new Error("GitHub did not confirm the key. Run this again; only the last public key counts.");
console.log("Stored. Put the public key in Executor and deploy it.");
