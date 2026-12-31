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
  // listed in `hosts` may only use v0. The key is good when either platform takes it.
  async health({ account, fetch, signal }) {
    const check = async (url: string) => {
      const response = await fetch(url, { signal, headers: { Authorization: `Bearer ${account.fields.token}` } });
      await decodeJson(response, object({ id: string() }));
    };
    try {
      await check("https://api.daytona.com/api-keys/current");
    } catch (refused) {
      await check("https://app.daytona.io/api/users/me").catch(() => {
        throw refused;
      });
    }
  },
});

type Fetch = NonNullable<Parameters<typeof liveOpenapiRouter>[0]["fetch"]>;

// The sandbox a request is about: /api/sandbox/{id} and /toolbox/{id} on v0, /sandboxes/{id} and
// /toolbox/{id} on v2.
const sandboxOf = (url: string) => /^\/(?:api\/sandbox|sandboxes|toolbox)\/([^/]+)/u.exec(new URL(url).pathname)?.[1];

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
  const body: unknown = await response.json().catch(() => undefined);
  const said = typeof body === "object" && body !== null && "message" in body && typeof body.message === "string" ? body.message : "Not found";
  return Response.json({ ...(typeof body === "object" ? body : {}), message: `${said.replace(/\.$/u, "")}. ${hint}` }, { status: 404 });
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
          "Daytona has two platforms, and a sandbox can only be used on the one it was created on. Use v2 for new work: its sandbox IDs start with sbx_. Use platform and toolbox for sandboxes on Daytona v0 (app.daytona.io), which Daytona is shutting down for container sandboxes. A list or search shows only the sandboxes of its own platform, so look on both before you say that one does not exist. To move one, archive it with the v0 tools, find it with v2.platform.migration.listV0Sandboxes and copy it with createV0SandboxImport; volumes and secrets do not move. A v0 snapshot is an image on v2. A v2 sandbox is deleted 300 seconds after it starts unless lifecycle_policy or persistent says otherwise. In v2.toolbox, run a command with processes.createProcess, with waitMs and logs: \"text\" in query to get its output. If Executor refuses to send the key to api.daytona.com, the account was connected before v2 was added: ask the user to reconnect it with the same API key.",
        icons,
      },
    ),
  }),
);
