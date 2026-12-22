// The nine analytics routes Factory documents outside its OpenAPI spec, from
// https://docs.factory.com/api-reference/analytics.md (TDD D10). The two in the spec, tokens and
// users, are generated under api.analytics. Outputs stay open: no Pro account can confirm their shape.
import { json, number, object, query, record, string } from "apps";
import { Effect, Schema } from "effect";
import { type FactoryAccount, FactoryApi, type Query, runTool } from "./factory-api.js";

interface Field {
  readonly name: string;
  readonly type: "string" | "integer";
  readonly required: boolean;
  readonly description: string;
}

interface Route {
  readonly path: string;
  readonly description: string;
  readonly fields: readonly Field[];
}

export const analyticsRoutes = {
  getSessions: {
    path: "/sessions",
    description: "One row per root session completed in the window, with its linked issues and pull requests (Private Preview).",
    fields: [
      { name: "startDate", type: "string", required: true, description: "Start of the window on `completed_at`, `YYYY-MM-DD`. The window may span up to 366 days." },
      { name: "endDate", type: "string", required: true, description: "End of the window, `YYYY-MM-DD`." },
      { name: "user_ids", type: "string", required: false, description: "Comma-separated Factory user ids. Matches the root's owner. Up to 200." },
      { name: "session_ids", type: "string", required: false, description: "Comma-separated root session ids. Up to 200." },
      { name: "mission_id", type: "string", required: false, description: "Returns the orchestrator row and every worker row of one mission." },
      { name: "issue_key", type: "string", required: false, description: "Issue key, case-insensitive, for example `ENG-123`. Matches any issue linked in the subtree. Requires Advanced Analytics." },
      { name: "pull_request_url", type: "string", required: false, description: "Pull request URL. Canonicalized before matching. Requires Advanced Analytics." },
      { name: "attributed", type: "string", required: false, description: "`true` keeps rows with at least one issue or pull request; `false` keeps the rest. Requires Advanced Analytics." },
      { name: "provider", type: "string", required: false, description: "`linear` or `jira`. Keeps rows with at least one issue from this tracker. Requires Advanced Analytics." },
      { name: "primary_intent", type: "string", required: false, description: "Keeps rows whose primary intent is this value. See `primary_intent` below for the values. Requires Advanced Analytics." },
      { name: "include", type: "string", required: false, description: "Comma-separated extra fields: `titles`, `owners`, `link_metadata`, `duration`. See Optional Fields below." },
      { name: "group_by", type: "string", required: false, description: "`user` returns one row per owner instead of one row per session. See Grouped Response below." },
      { name: "limit", type: "integer", required: false, description: "Rows per page, 1-500. Default `100`. See [Pagination](#pagination)." },
      { name: "cursor", type: "string", required: false, description: "`meta.next_cursor` from the previous page." },
    ],
  },
  getMyCost: {
    path: "/cost/me/query",
    description: "Your own Factory Standard Credits and attribution metrics; queryKey picks the metric (headline_daily, cost_summary, top_sessions, by_model, fsc_by_model_daily, fsc_by_multiplier_daily, by_ticket, by_pr, my_activity_summary, my_time_spent).",
    fields: [
      { name: "queryKey", type: "string", required: true, description: "Selects the metric returned in `data`." },
      { name: "startDate", type: "string", required: true, description: "Start date in `YYYY-MM-DD` format. The range may span up to 90 days." },
      { name: "endDate", type: "string", required: true, description: "End date in `YYYY-MM-DD` format." },
    ],
  },
  getCostByUser: {
    path: "/cost/by-user-trigger",
    description: "Each billed user's spend, split by who triggered it.",
    fields: [
      { name: "startDate", type: "string", required: true, description: "Start date in `YYYY-MM-DD` format. The range may span up to 90 days." },
      { name: "endDate", type: "string", required: true, description: "End date in `YYYY-MM-DD` format." },
    ],
  },
  getTools: {
    path: "/tools",
    description: "Tool invocations and autonomy metrics per day.",
    fields: [
      { name: "startDate", type: "string", required: true, description: "Start date in `YYYY-MM-DD` format. The range may span up to 90 days." },
      { name: "endDate", type: "string", required: true, description: "End date in `YYYY-MM-DD` format" },
      { name: "group_by", type: "string", required: false, description: "Set to `tool_name` to group results by tool" },
    ],
  },
  getActivity: {
    path: "/activity",
    description: "Daily, weekly and monthly active users.",
    fields: [
      { name: "startDate", type: "string", required: true, description: "Start date in `YYYY-MM-DD` format. The range may span up to 90 days." },
      { name: "endDate", type: "string", required: true, description: "End date in `YYYY-MM-DD` format" },
      { name: "group_by", type: "string", required: false, description: "Set to `client` to group by client type" },
    ],
  },
  getProductivity: {
    path: "/productivity",
    description: "File operations and git activity per day.",
    fields: [
      { name: "startDate", type: "string", required: true, description: "Start date in `YYYY-MM-DD` format. The range may span up to 90 days." },
      { name: "endDate", type: "string", required: true, description: "End date in `YYYY-MM-DD` format" },
    ],
  },
  getPullRequests: {
    path: "/prs",
    description: "One row per synced pull request, with attributed sessions and credits (Advanced Analytics).",
    fields: [
      { name: "startDate", type: "string", required: true, description: "Start of the window on `state_at`, `YYYY-MM-DD`. The window may span up to 366 days." },
      { name: "endDate", type: "string", required: true, description: "End of the window, `YYYY-MM-DD`." },
      { name: "state", type: "string", required: false, description: "Comma-separated states to list: `open`, `draft`, `merged`, `closed`. Default `merged,closed`. An unknown value returns `400`." },
      { name: "provider", type: "string", required: false, description: "`github` or `gitlab`." },
      { name: "repo", type: "string", required: false, description: "Comma-separated `owner/name` (GitLab: namespace path). Case-insensitive. Up to 50." },
      { name: "user_ids", type: "string", required: false, description: "Comma-separated Factory user ids. Matches the author. Up to 200." },
      { name: "work_roles", type: "string", required: false, description: "Comma-separated onboarding work roles of the author, `unknown` included." },
      { name: "attributed", type: "string", required: false, description: "`true` keeps pull requests with at least one linked root session; `false` keeps the rest." },
      { name: "include_bots", type: "string", required: false, description: "`true` includes bot-authored pull requests. Default `false`." },
      { name: "include", type: "string", required: false, description: "`titles` adds the provider-reported `title` to each row." },
      { name: "group_by", type: "string", required: false, description: "`day` or `day,author` returns daily counts instead of rows. See Grouped Response below. Returns `400` with `include=titles`." },
      { name: "limit", type: "integer", required: false, description: "Rows per page, 1-500. Default `100`." },
      { name: "cursor", type: "string", required: false, description: "`meta.next_cursor` from the previous page. Send it with the same filters; a cursor sent with other filters returns `400`." },
    ],
  },
  getTickets: {
    path: "/tickets",
    description: "One row per synced Linear or Jira issue, with attributed sessions and credits (Advanced Analytics).",
    fields: [
      { name: "startDate", type: "string", required: true, description: "Start of the window, `YYYY-MM-DD`. The window may span up to 366 days." },
      { name: "endDate", type: "string", required: true, description: "End of the window, `YYYY-MM-DD`." },
      { name: "date_basis", type: "string", required: false, description: "`active` (default) keeps work items with a linked session in the window, ordered by `created_at`. `completed` windows on `completed_at` and keeps completed items only. `created` windows on `created_at`." },
      { name: "state", type: "string", required: false, description: "Comma-separated states: `open`, `in_progress`, `completed`, `canceled`. Returns `400` with `date_basis=completed`." },
      { name: "provider", type: "string", required: false, description: "`linear` or `jira`." },
      { name: "project", type: "string", required: false, description: "Comma-separated container URLs (Linear project or Jira epic), up to 50, or `none` alone for work items in no container." },
      { name: "parent", type: "string", required: false, description: "One work item or container URL. Keeps its direct children." },
      { name: "user_ids", type: "string", required: false, description: "Comma-separated Factory user ids. Matches the assignee. Up to 200." },
      { name: "work_roles", type: "string", required: false, description: "Comma-separated onboarding work roles of the assignee, `unknown` included." },
      { name: "attributed", type: "string", required: false, description: "`true` keeps work items with at least one linked root session; `false` keeps the rest." },
      { name: "include", type: "string", required: false, description: "`titles` adds the provider-reported `title` to each row." },
      { name: "limit", type: "integer", required: false, description: "Rows per page, 1-500. Default `100`." },
      { name: "cursor", type: "string", required: false, description: "`meta.next_cursor` from the previous page. Send it with the same filters; a cursor sent with other filters returns `400`." },
    ],
  },
  getProjects: {
    path: "/projects",
    description: "One row per synced Linear project or Jira epic, with attributed sessions and credits (Advanced Analytics).",
    fields: [
      { name: "startDate", type: "string", required: true, description: "Start of the window, `YYYY-MM-DD`. The window may span up to 366 days." },
      { name: "endDate", type: "string", required: true, description: "End of the window, `YYYY-MM-DD`." },
      { name: "date_basis", type: "string", required: false, description: "`active` (default) keeps containers with a linked session in the window, ordered by `created_at`. `completed` windows on `completed_at` and keeps completed containers only. `created` windows on `created_at`." },
      { name: "state", type: "string", required: false, description: "Comma-separated states: `open`, `in_progress`, `paused`, `completed`, `canceled`. Returns `400` with `date_basis=completed`." },
      { name: "provider", type: "string", required: false, description: "`linear` or `jira`." },
      { name: "attributed", type: "string", required: false, description: "`true` keeps containers with at least one linked root session; `false` keeps the rest." },
      { name: "include", type: "string", required: false, description: "`titles` adds the provider-reported `title` to each row." },
      { name: "limit", type: "integer", required: false, description: "Rows per page, 1-500. Default `100`." },
      { name: "cursor", type: "string", required: false, description: "`meta.next_cursor` from the previous page. Send it with the same filters; a cursor sent with other filters returns `400`." },
    ],
  },
} as const satisfies Record<string, Route>;

const AnalyticsAnswer = Schema.Record(Schema.String, Schema.Json);

/** Calls one analytics route with the documented query fields the agent set. */
export const getAnalytics = Effect.fn("factory.getAnalytics")(function* (path: string, input: Query) {
  const api = yield* FactoryApi;
  return yield* api.get(`/api/v1/analytics${path}`, input, AnalyticsAnswer);
});

const inputOf = (fields: readonly Field[]) =>
  object(
    Object.fromEntries(
      fields.map((field) => {
        const builder = field.type === "integer" ? number({ description: field.description }) : string({ description: field.description });
        return [field.name, field.required ? builder : builder.optional()];
      }),
    ),
  );

const enterpriseNote =
  "Needs an Enterprise organization (Private Preview); other plans get 403 enterprise_required. Branch on the error's code; its text can change.";

export const analyticsTool = (account: FactoryAccount, route: Route) =>
  query(
    { description: `${route.description} ${enterpriseNote}`, input: inputOf(route.fields), output: record(json()) },
    (ctx, input) => runTool(ctx, account, getAnalytics(route.path, input)),
  );
