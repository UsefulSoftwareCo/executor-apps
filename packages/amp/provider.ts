import { bearer, decodeJson, defineProvider, oauth2, object, secrets, string } from "apps";

export const API = "https://ampcode.com/api/v2";

const Actor = object({ actor: object({ type: string(), id: string() }) });

// Both credentials name their owner at GET /actor, which becomes the account's external ID.
async function actorHealth(fetch: typeof globalThis.fetch, signal: AbortSignal, headers: Record<string, string>) {
  const response = await fetch(`${API}/actor`, { signal, headers: { ...headers, accept: "application/json" } });
  const { actor } = await decodeJson(response, Actor);
  return { accountInfo: { externalId: actor.id } };
}

// Personal access token: starts and reads threads as its owner. Kept as its own provider so the
// connect page opens on it; see README "Auth".
export const amp = defineProvider({
  name: "Amp",
  hosts: ["ampcode.com"],
  auth: {
    accessToken: secrets({
      label: "Personal access token",
      guide: `
        A personal access token acts as you: threads it starts run in your orbs, with your access and
        Amp credits. To start and read threads, select **Write Threads** and **Read Threads**
        (amp.api:threads:write, amp.api:threads.meta:read and amp.api:threads.contents:read). Some tools
        need more: amp.api:projects:read to list projects, amp.api:projects:write to create one, and
        amp.api:threads.meta:write to change a thread's details. Leave out what you don't need. Amp shows
        a new token once, so copy it before you close the dialog.
      `,
      fields: object({
        token: string({
          title: "Access token",
          description:
            "Create one under [Settings → Access Tokens](https://ampcode.com/settings/access-tokens), or for a service account under [Workspace Settings → Service Accounts](https://ampcode.com/workspace/service-accounts).",
          minLength: 1,
        }),
      }),
      request: ({ token }) => bearer(token),
    }),
  },
  health: ({ account, fetch, signal }) => actorHealth(fetch, signal, account.headers()),
});

// Workspace (machine-to-machine) application: the only credential Amp accepts for workspace
// administration. Amp grants a token every scope the application was created with, so none are requested.
export const ampWorkspace = defineProvider({
  name: "Amp workspace application",
  hosts: ["ampcode.com", "auth.ampcode.com"],
  auth: {
    clientCredentials: oauth2({
      grant: "client_credentials",
      tokenUrl: "https://auth.ampcode.com/oauth2/token",
      scopes: [],
      tokenEndpointAuthMethod: "client_secret_basic",
      clientGuide: `
        A workspace admin creates a **Machine to machine** application under
        [Workspace Settings → External API Apps](https://ampcode.com/workspace/applications) and picks its
        scopes. It reads and manages the whole workspace: threads, members, projects and repositories,
        model provider keys and analytics. It cannot start threads; use a personal access token for that.
      `,
    }),
  },
  health: ({ account, fetch, signal }) =>
    actorHealth(fetch, signal, { authorization: `Bearer ${account.fields.access_token}` }),
});
