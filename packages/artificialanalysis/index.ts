import {
  accountRouter,
  array,
  decodeJson,
  defineApp,
  defineProvider,
  json,
  mutation,
  object,
  query,
  record,
  router,
  secrets,
  string,
} from "apps";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

const base = "https://artificialanalysis.ai/api/v2";

const artificialanalysis = defineProvider({
  name: "Artificial Analysis",
  hosts: ["artificialanalysis.ai"],
  auth: {
    apiKey: secrets({
      label: "API key",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  // The API has no account endpoint. This list is short, and any valid key may read it.
  async health({ account, fetch, signal }) {
    const response = await fetch(`${base}/media/text-to-speech/models/free`, {
      signal,
      headers: { "x-api-key": account.fields.token },
    });
    await decodeJson(response, object({}));
  },
});

type Account = { fields: { token: string } };

const Query = record(json()).optional();

const search = (params: Record<string, unknown> | undefined) => {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null) continue;
    out.set(key, String(value));
  }
  const text = out.toString();
  return text === "" ? "" : `?${text}`;
};

const get = (description: string, path: string, params: string, account: Account, signal: AbortSignal) =>
  query(
    { description: `${description} Query parameters go in "query": ${params}.`, input: object({ query: Query }) },
    async ({ fetch }, input) =>
      decodeJson(
        await fetch(`${base}${path}${search(input.query as Record<string, unknown> | undefined)}`, {
          signal,
          headers: { "x-api-key": account.fields.token },
        }),
        json(),
      ),
  );

// The `/free` lists accept every key, whatever its plan. Those without it need a paid plan. They replace
// /api/v2/data/*, which the service retired on November 4, 2026:
// https://artificialanalysis.ai/data-api/migrate-v2-data
const tools = (account: Account, signal: AbortSignal) => {
  const media = (kind: string, what: string) =>
    get(`List ranked ${what} models with their arena Elo score and its 95% confidence interval, which can be null.`, `/media/${kind}/models/free`, "none", account, signal);
  return router({
    llms: router({
      models: get(
        "List LLMs with their Artificial Analysis Intelligence Index, indices for six fields of work (finance and accounting, strategy and operations, legal, healthcare, engineering, economics), token prices, and mean speed and latency under performance_v3. There is no coding, agentic or math index: those fields are always null or missing. The list has several pages: go on while pagination.has_more is true.",
        "/language/models/free",
        "page (from 1)",
        account,
        signal,
      ),
    }),
    media: router({
      textToImage: media("text-to-image", "text-to-image"),
      imageEditing: media("image-editing", "image-editing"),
      textToSpeech: media("text-to-speech", "text-to-speech"),
      textToVideo: media("text-to-video", "text-to-video"),
      imageToVideo: media("image-to-video", "image-to-video"),
    }),
    critpt: router({
      evaluate: mutation(
        {
          description:
            "Submit generated solutions to the CritPt physics benchmark for grading. Needs approved CritPt access (403 otherwise) and is limited to 10 requests per 24 hours. submissions must cover every problem in the public set.",
          input: object({
            submissions: array(
              object({
                problem_id: string(),
                generated_code: string(),
                model: string(),
                generation_config: json(),
                messages: json().optional(),
              }),
            ),
            batch_metadata: json(),
          }),
          approval: always(),
        },
        async ({ fetch }, input) =>
          decodeJson(
            await fetch(`${base}/critpt/evaluate`, {
              method: "POST",
              signal,
              headers: { "x-api-key": account.fields.token, "content-type": "application/json" },
              body: JSON.stringify(input),
            }),
            json(),
          ),
      ),
    }),
  });
};

export default defineApp({ user: { accounts: { artificialanalysis: artificialanalysis.many() } }, icons }, async ({ user, signal }) => ({
  tools: router(await accountRouter(user?.accounts.artificialanalysis ?? [], (account) => tools(account, signal), { signal }), {
    title: "Artificial Analysis",
    description:
      "Independent AI benchmarks from Artificial Analysis: LLM intelligence and field-of-work indices, pricing, speed and latency, plus image, video and speech arena rankings.",
    instructions:
      "The free plan allows 100 requests per 24 hours, shared by all keys of the same user or organization, and checking the connection uses one: reuse results instead of re-calling. Attribution to https://artificialanalysis.ai/ is required when showing this data.",
    icons,
  }),
}));
