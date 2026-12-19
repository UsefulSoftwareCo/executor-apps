import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  oauth2,
  object,
  router,
  string,
  withApprovals,
} from "apps";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";
import { rawTools } from "./raw.js";
import { curated, meta } from "./curated.js";

// Both hosts and every scope here are on Executor for Google's first-party allowlist, so
// Executor Cloud offers its hosted client (mode: automatic); no GCP OAuth app is needed.
const google = defineProvider({
  name: "Google Docs",
  hosts: ["docs.googleapis.com", "www.googleapis.com"],
  auth: {
    oauth: oauth2({
      discover: "https://accounts.google.com",
      scopes: [
        "openid",
        "email",
        "profile",
        "https://www.googleapis.com/auth/documents",
        "https://www.googleapis.com/auth/drive",
      ],
      // Google issues refresh tokens only when asked for offline access.
      authorizationParams: { access_type: "offline", prompt: "consent" },
    }),
  },
  async health({ account, fetch, signal }) {
    // The Drive about endpoint stays on www.googleapis.com, a host the first-party
    // client allows; the upstream app's openidconnect.googleapis.com health check is not.
    const response = await fetch(
      "https://www.googleapis.com/drive/v3/about?fields=user(permissionId,displayName,emailAddress)",
      { signal, headers: { Authorization: `Bearer ${account.fields.access_token}` } },
    );
    const { user } = await decodeJson(
      response,
      object({ user: object({ permissionId: string(), displayName: string(), emailAddress: string() }) }),
    );
    return {
      accountInfo: { externalId: user.permissionId, displayName: user.displayName, email: user.emailAddress },
    };
  },
});

export default defineApp(
  { user: { accounts: { google: google.many() } }, icons },
  async ({ user, fetch, signal }) => ({
    tools: router(
      {
        ...(await curated(user?.accounts.google ?? [], { fetch, signal })).tools,
        api: router(
          await accountRouter(
            user?.accounts.google ?? [],
            (account) =>
              withApprovals(rawTools(account.fields.access_token, fetch, signal), (tool) =>
                tool.kind === "mutation" ? always() : undefined,
              ),
            { signal },
          ),
          {
            title: "Google Docs API",
            description:
              "The raw Google Docs REST API, per account: every tool takes accountId plus the API's own input (getDocument, getText, createDocument, batchUpdate and the single-request helpers).",
          },
        ),
      },
      { ...meta, icons },
    ),
  }),
);
