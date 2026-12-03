import {
  accountRouter,
  decodeJson,
  defineApp,
  defineProvider,
  json,
  number,
  object,
  query,
  record,
  router,
  secrets,
  string,
} from "apps";
import { withoutKey } from "./account.ts";
import { archiveQuery, ranges } from "./archive.ts";
import { CatalogUnavailable, describeEngine, engineId, listEngines, readEngine } from "./catalog.ts";
import { base, client, type Fetch } from "./client.ts";
import { icons } from "./icon.js";
import { locationsQuery } from "./locations.ts";

const serpapi = defineProvider({
  name: "SerpApi",
  hosts: ["serpapi.com"],
  auth: {
    apiKey: secrets({
      label: "API key",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  async health({ account, fetch, signal }) {
    const response = await fetch(`${base}/account.json?api_key=${encodeURIComponent(account.fields.token)}`, { signal });
    await decodeJson(response, object({}));
  },
});

// engine id, tool name, the engine's main query parameter (null when it has none), description
const engines: readonly [string, string, string | null, string][] = [
  ["google", "google", "q", "Google web search: organic results, answer boxes, knowledge graph, ads, related questions."],
  ["google_images", "googleImages", "q", "Google Images results."],
  ["google_images_light", "googleImagesLight", "q", "Faster, lighter Google Images results."],
  ["google_videos", "googleVideos", "q", "Google Videos results."],
  ["google_news", "googleNews", "q", "Google News results (use topic_token or publication_token to browse topics and publishers)."],
  ["google_maps", "googleMaps", "q", "Google Maps place search. Pass ll as @lat,lng,zoomz to anchor the search; use data_id for a place."],
  ["google_shopping", "googleShopping", "q", "Google Shopping product results."],
  ["google_jobs", "googleJobs", "q", "Google Jobs listings."],
  ["google_scholar", "googleScholar", "q", "Google Scholar papers and citations."],
  ["google_finance", "googleFinance", "q", "Google Finance quotes and market data for a ticker like GOOGL:NASDAQ."],
  ["google_trends", "googleTrends", "q", "Google Trends interest over time, by region, related queries (set data_type)."],
  ["google_flights", "googleFlights", null, "Google Flights. Needs departure_id, arrival_id, outbound_date; round trips also return_date."],
  ["google_hotels", "googleHotels", "q", "Google Hotels. Needs check_in_date and check_out_date."],
  ["google_events", "googleEvents", "q", "Google Events listings."],
  ["google_autocomplete", "googleAutocomplete", "q", "Google search suggestions for a partial query."],
  ["google_play", "googlePlay", "q", "Google Play Store apps, books, movies (set store)."],
  ["google_lens", "googleLens", null, "Google Lens visual search. Needs url of an image."],
  ["google_ai_mode", "googleAiMode", "q", "Google AI Mode answer for a question."],
  ["google_patents", "googlePatents", "q", "Google Patents search."],
  ["bing", "bing", "q", "Bing web search."],
  ["bing_images", "bingImages", "q", "Bing Images results."],
  ["bing_news", "bingNews", "q", "Bing News results."],
  ["bing_videos", "bingVideos", "q", "Bing Videos results."],
  ["bing_maps", "bingMaps", "q", "Bing Maps place search."],
  ["duckduckgo", "duckduckgo", "q", "DuckDuckGo web search."],
  ["yahoo", "yahoo", "p", "Yahoo web search."],
  ["yandex", "yandex", "text", "Yandex web search."],
  ["baidu", "baidu", "q", "Baidu web search."],
  ["naver", "naver", "query", "Naver web search."],
  ["youtube", "youtube", "search_query", "YouTube video search."],
  ["amazon", "amazon", "k", "Amazon product search (set amazon_domain)."],
  ["walmart", "walmart", "query", "Walmart product search."],
  ["ebay", "ebay", "_nkw", "eBay listings search."],
  ["home_depot", "homeDepot", "q", "Home Depot product search."],
  ["apple_app_store", "appleAppStore", "term", "Apple App Store app search."],
  ["yelp", "yelp", "find_desc", "Yelp business search; set find_loc for the location."],
  ["facebook_profile", "facebookProfile", null, "Public Facebook profile data. Needs profile_id."],
  ["tripadvisor", "tripadvisor", "q", "Tripadvisor search."],
  ["open_table_reviews", "openTableReviews", null, "OpenTable reviews. Needs rid (the restaurant path, such as r/<slug>)."],
];

const given = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

const orAdvise = async <T>(read: Promise<T>, advice: string): Promise<T> => {
  try {
    return await read;
  } catch (error) {
    if (error instanceof CatalogUnavailable) throw new Error(`${error.message} ${advice}`);
    throw error;
  }
};
const searchStillWorks = "Searches do not need the catalog: run any engine through search, with its own parameters in params.";

function build(call: ReturnType<typeof client>, fetcher: Fetch, signal: AbortSignal | undefined) {
  const engineTools = Object.fromEntries(
    engines.map(([engine, name, key, description]) => [
      name,
      query(
        {
          description: `${description} Engine: ${engine}. Billed as one search; cached results are free.`,
          input: object({
            query: string().optional(),
            params: record(json()).optional(),
          }),
        },
        async (_ctx, { query: text, params }) =>
          call("/search.json", { ...(params ?? {}), engine, ...(key !== null && text !== undefined ? { [key]: text } : {}) }),
      ),
    ]),
  );

  return router({
    search: query(
      {
        description:
          "Run any SerpApi engine. Set engine (google, bing, youtube, amazon, ...) and that engine's parameters in params (q, location, hl, gl, num, start, device, ...). Prefer an engine-specific tool when one exists. Returns JSON; set output to \"md\" in params for Markdown text instead. Each non-cached search consumes one credit.",
        input: object({ engine: string({ minLength: 1 }), params: record(json()).optional() }),
      },
      async (_ctx, { engine, params }) => call("/search.json", { ...(params ?? {}), engine }),
    ),
    extract: query(
      {
        description:
          "Read a web page as Markdown, with its title, meta tags, links, images and structured data as JSON. mode map lists a site's URLs instead; mode crawl follows links on the same site and reads each page. Scrape and map cost one credit. A crawl costs one credit per page it reads, up to max_pages (10 unless set, at most 100); search_metadata.credits_consumed shows the cost. Cached results are free. Other options go in params: max_pages, max_depth, include_subdomains, include_sitemap, include_tags, exclude_tags, include_markdown, prefetch_delay, timeout. Engine: extract.",
        input: object({
          url: string({ minLength: 1, description: "The page's absolute http or https URL." }),
          mode: string({ description: "scrape (the default) reads one page, map lists the site's URLs, crawl follows links and reads each page." }).optional(),
          output: string({ description: "json (the default), or md for the Markdown alone." }).optional(),
          params: record(json()).optional(),
        }),
      },
      async (_ctx, { url, mode, output, params }) => call("/search.json", { ...(params ?? {}), ...given({ url, mode, output }), engine: "extract" }),
    ),
    engines: router(
      {
        list: query(
          {
            description:
              "List the ids of SerpApi's engines, optionally only those containing some text such as maps or amazon. Read from SerpApi's engine catalog, which is rebuilt weekly, so an engine released in the last week can be missing. Free: no search is run.",
            input: object({ contains: string({ description: "Only ids containing this text, such as maps." }).optional() }),
          },
          async (_ctx, { contains }) => orAdvise(listEngines(fetcher, signal, contains), searchStillWorks),
        ),
        describe: query(
          {
            description:
              "One engine's parameters: their names, which are required, what each means and the values it accepts. Use it to fill in params for search or for an engine's own tool. Long lists of values are cut to 20; name one parameter to get all of its values. Free: no search is run.",
            input: object({
              engine: string({ minLength: 1, description: "An engine id, such as google_maps." }),
              parameter: string({ minLength: 1, description: "Only this parameter, with every value it accepts." }).optional(),
            }),
          },
          async (_ctx, input) => {
            const { parameter } = input;
            const engine = engineId(input.engine);
            const document = await orAdvise(readEngine(fetcher, signal, engine), searchStillWorks);
            if (document !== undefined) return describeEngine(engine, document, parameter);
            return {
              engine,
              listed: false,
              note: `"${engine}" is not in SerpApi's engine catalog. The catalog is rebuilt weekly, so an engine released in the last week is not listed yet; engines.list shows the ids it has. An engine that is not listed can still be run through search, with its own parameters in params.`,
            };
          },
        ),
      },
      { title: "Engines", description: "SerpApi's engine catalog: which engines exist and the parameters each one takes." },
    ),
    ...engineTools,
    account: query(
      {
        description: "Plan, searches used this month, searches left, hourly rate limit and account status. The API key itself is left out. Free.",
        input: object({}),
      },
      async () => withoutKey(await call("/account.json")),
    ),
    locations: query(
      {
        description:
          "Look up the places SerpApi accepts in the location parameter of Google and other engines. Returns up to 10 places whose name has every word of q; pass a result's canonical_name as location. Free.",
        input: object({
          q: string({ minLength: 1, description: "Whole words of a place name, such as Austin or Austin Texas." }),
          limit: number({ description: "How many places to return, from 1 to 10. Defaults to 10." }).optional(),
        }),
      },
      async (_ctx, input) => call("/locations.json", locationsQuery(input)),
    ),
    searchArchive: router(
      {
        get: query(
          {
            description:
              "Fetch a search this account ran before, by its ID (search_metadata.id in any result). Also collects a search submitted with async: true once it has finished. SerpApi keeps searches for up to 31 days. Free.",
            input: object({
              searchId: string({ minLength: 1, description: "The search's ID, from search_metadata.id." }),
              output: string({ description: "json (the default), or md for Markdown text." }).optional(),
            }),
          },
          async (_ctx, { searchId, output }) => call(`/searches/${encodeURIComponent(searchId)}.json`, { output }),
        ),
        list: query(
          {
            description:
              "List the IDs of searches run by this account and its team, newest first, 100 per page. Covers the last 7 days unless range, or start and end, say otherwise. Returns IDs only; fetch a search with searchArchive.get. Filters are inputs of their own; it takes no params. Free.",
            input: object({
              engine: string({ minLength: 1, description: "Only searches on this engine, such as google." }).optional(),
              range: string({ description: `A named span, in UTC: ${ranges.join(", ")}. Defaults to last_7_days.` }).optional(),
              start: string({ description: "First day to include, as YYYY-MM-DD in UTC. Give end too." }).optional(),
              end: string({ description: "Last day to include, as YYYY-MM-DD in UTC. Give start too." }).optional(),
              teamMember: string({ minLength: 1, description: "Only searches by the team member with this email address." }).optional(),
              page: number({ description: "Which page of 100 IDs, starting at 0." }).optional(),
              // The old input. An undeclared input is dropped without an error, so it is declared, and archiveQuery refuses it.
              params: json().optional(),
            }),
          },
          async (_ctx, filters) => call("/searches.json", archiveQuery(filters)),
        ),
      },
      { title: "Search archive", description: "Past searches stored by SerpApi." },
    ),
  });
}

export default defineApp(
  { user: { accounts: { serpapi: serpapi.many() } }, icons },
  async ({ user, fetch, signal }) => ({
    tools: router(
      await accountRouter(user?.accounts.serpapi ?? [], (account) => build(client(account.fields.token, fetch, signal), fetch, signal), { signal }),
      {
        title: "SerpApi",
        description:
          "Real-time structured search results from Google, Bing, DuckDuckGo, YouTube, Amazon, Walmart, eBay and other engines, plus account usage, locations and the search archive.",
        icons,
      },
    ),
  }),
);
