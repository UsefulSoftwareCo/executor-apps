import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  object,
  router,
  secrets,
  string,
  withApprovals,
} from "apps";
import { always } from "apps/operations/approval";
import { liveOpenapiRouter, type OpenapiToolNamesOptions } from "apps/openapi";
import { icons } from "./icon.js";
import { platformOptions, toolboxOptions, v2PlatformOptions, v2ToolboxOptions } from "./openapi.js";

const has = (error: unknown, field: string, values: readonly unknown[]) =>
  typeof error === "object" && error !== null && values.includes(Reflect.get(error, field));
const refused = (error: unknown) => has(error, "status", [401, 403]);
// Executor did not send the key: the account was connected before the host was listed.
const unasked = (error: unknown) => has(error, "name", ["NetworkRefused"]) || has(error, "_tag", ["NetworkRefused"]);

const daytona = defineProvider({
  name: "Daytona",
  hosts: ["app.daytona.io", "proxy.app.daytona.io", "api.daytona.com"],
  auth: {
    apiKey: secrets({
      label: "API key",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  // Most keys work on both platforms, but not all, and an account connected before api.daytona.com was
  // listed in `hosts` may only use v0. The key is good when either platform takes it. When neither
  // does, a platform that is only out of reach counts more than one that refuses the key: it may still take it.
  async health({ account, fetch, signal }) {
    const current = (url: string) => fetch(url, { signal, headers: { Authorization: `Bearer ${account.fields.token}` } });
    try {
      await decodeJson(await current("https://api.daytona.com/api-keys/current"), object({ id: string() }));
    } catch (onV2) {
      // Not /api/users/me: it turned working API keys away. This one describes the key itself, by name.
      const onlyV0 = async () => decodeJson(await current("https://app.daytona.io/api/api-keys/current"), object({ name: string() }));
      await onlyV0().catch((onV0) => {
        const askV0 = unasked(onV2) || (refused(onV2) && !refused(onV0));
        throw askV0 ? onV0 : onV2;
      });
    }
  },
});

type Fetch = NonNullable<Parameters<typeof liveOpenapiRouter>[0]["fetch"]>;

// The sandbox a request is about: /api/sandbox/{id} and /toolbox/{id} on v0, /sandboxes/{id} and
// /toolbox/{id} on v2.
const sandboxOf = (url: string) => /^\/(?:api\/sandbox|sandboxes|toolbox)\/([^/]+)/u.exec(new URL(url).pathname)?.[1];

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const says = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

// The error Daytona sent, with the hint after its explanation. Everything else in it stays.
const hinted = (text: string, hint: string): Fields => {
  const withHint = (said: string) => `${said.trim().replace(/\.$/u, "")}. ${hint}`;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { message: withHint(says(text) && !/^\s*</u.test(text) ? text : "Not found") };
  }
  if (!isFields(body)) return { message: withHint(says(body) ? body : "Not found") };
  if (isFields(body.error) && says(body.error.message)) return { ...body, error: { ...body.error, message: withHint(body.error.message) } };
  const messages = Array.isArray(body.message) ? body.message.filter(says).join("; ") : body.message;
  return { ...body, message: withHint([messages, body.detail, body.error].find(says) ?? "Not found") };
};

// Each platform answers 404 for a sandbox of the other one. v2 IDs start with sbx_ and v0 IDs are UUIDs, so
// a 404 for anything but the platform's own kind of ID also says where else to look.
const pointing = (fetch: Fetch, platform: "v0" | "v2"): Fetch => async (input, init) => {
  const response = await fetch(input, init);
  if (response.status !== 404) return response;
  const sandbox = sandboxOf(input instanceof Request ? input.url : String(input));
  if (sandbox === undefined || (platform === "v2" ? /^sbx_/u : /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu).test(sandbox)) return response;
  const hint =
    platform === "v2"
      ? `This is Daytona v2, whose sandbox IDs start with sbx_. "${sandbox}" may be a sandbox on Daytona v0: use the platform and toolbox tools for it, without v2.`
      : `This is Daytona v0. "${sandbox}" may be a sandbox on Daytona v2: use the v2.platform and v2.toolbox tools for it.`;
  const headers = new Headers(response.headers);
  for (const name of ["content-encoding", "content-length"]) headers.delete(name);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(hinted(await response.text(), hint)), { status: response.status, statusText: response.statusText, headers });
};

export default defineApp(
  { user: { accounts: { daytona: daytona.many() } }, icons },
  async ({ user, cache, fetch, signal }) => ({
    tools: router(
      await accountRouter(
        user?.accounts.daytona ?? [],
        (account) => {
          const mount = (options: OpenapiToolNamesOptions, platform: "v0" | "v2") =>
            withApprovals(liveOpenapiRouter({ ...options, cache, fetch: pointing(fetch, platform), signal, account }), (tool) =>
              tool.kind === "mutation" ? always() : undefined,
            );
          return router(
            {
              platform: router(mount(platformOptions, "v0"), {
                title: "Daytona v0 platform",
                description: "Sandboxes, snapshots, volumes and API keys on Daytona v0, app.daytona.io. For Daytona v2 use v2.platform.",
              }),
              toolbox: router(mount(toolboxOptions, "v0"), {
                title: "Daytona v0 toolbox",
                description: "Files, processes, git and computer use inside a running Daytona v0 sandbox. For Daytona v2 use v2.toolbox.",
              }),
              v2: router(
                {
                  platform: router(mount(v2PlatformOptions, "v2"), {
                    title: "Daytona v2 platform",
                    description: "Sandboxes, images, snapshots, volumes and secrets on Daytona v2, api.daytona.com, and moving v0 sandboxes there.",
                  }),
                  toolbox: router(mount(v2ToolboxOptions, "v2"), {
                    title: "Daytona v2 toolbox",
                    description: "Files, processes, git and computer use inside a running Daytona v2 sandbox.",
                  }),
                },
                { title: "Daytona v2", description: "Daytona's current platform, api.daytona.com." },
              ),
            },
            { title: "Daytona", description: "Daytona account." },
          );
        },
        { signal },
      ),
      {
        title: "Daytona",
        description:
          "Daytona cloud sandboxes. v2.platform: sandboxes, images, snapshots, volumes, secrets and moving v0 sandboxes over. v2.toolbox: files, processes, git and computer use inside a running v2 sandbox (pass sandboxId). platform and toolbox: the same for the older platform, Daytona v0.",
        instructions:
          "Daytona has two platforms, and a sandbox can only be used on the one it was created on. Use v2 for new work: its sandbox IDs start with sbx_. Use platform and toolbox for sandboxes on Daytona v0 (app.daytona.io), which Daytona is shutting down for container sandboxes. A list or search shows only the sandboxes of its own platform, so look on both before you say that one does not exist. To copy a v0 sandbox to v2, archive it with the v0 tools, wait until v2.platform.migration.listV0Sandboxes lists it as importable, and use createV0SandboxImport. Only container sandboxes with a completed backup can be copied, only into the organization's default project, and only with a key of that project; volumes and secrets do not move. An active v0 container snapshot is an image in that project on v2. A v2 sandbox is deleted 300 seconds after it starts by default, or sooner if the organization's maximum is lower, unless lifecycle_policy, persistent or the project's defaults say otherwise. In v2.toolbox, run a command with processes.createProcess, with waitMs and logs: \"text\" in query to get its output, and upload one file at a time with files.uploadFile. If Executor refuses to send the key to api.daytona.com, the account was connected before v2 was added: ask the user to reconnect it with the same API key.",
        icons,
      },
    ),
  }),
);
