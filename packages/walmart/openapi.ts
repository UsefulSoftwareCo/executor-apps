import type { OpenapiToolNamesOptions } from "apps/openapi";
import items from "./items.json" with { type: "json" };
import inventory from "./inventory.json" with { type: "json" };
import prices from "./prices.json" with { type: "json" };
import promotions from "./promotions.json" with { type: "json" };
import orders from "./orders.json" with { type: "json" };
import returns from "./returns.json" with { type: "json" };
import fulfillment from "./fulfillment.json" with { type: "json" };
import feeds from "./feeds.json" with { type: "json" };
import reports from "./reports.json" with { type: "json" };
import settings from "./settings.json" with { type: "json" };
import syncPrice from "./syncPrice.json" with { type: "json" };
import simplifiedShipping from "./simplifiedShipping.json" with { type: "json" };
import notifications from "./notifications.json" with { type: "json" };
import insights from "./insights.json" with { type: "json" };
import assortmentRecommendations from "./assortmentRecommendations.json" with { type: "json" };
import recommendations from "./recommendations.json" with { type: "json" };
import disputes from "./disputes.json" with { type: "json" };
import claims from "./claims.json" with { type: "json" };
import lagTime from "./lagTime.json" with { type: "json" };
import reviews from "./reviews.json" with { type: "json" };
import shipWithWalmart from "./shipWithWalmart.json" with { type: "json" };
import utilities from "./utilities.json" with { type: "json" };
import payments from "./payments.json" with { type: "json" };
import paymentReports from "./paymentReports.json" with { type: "json" };

type Document = Extract<OpenapiToolNamesOptions["source"], { document: unknown }>["document"];

// Walmart publishes each Marketplace API as its own OpenAPI 3.0 document, but only one operation per page of
// https://developer.walmart.com (a ReadMe site). scripts/vendor-openapi.ts puts the pages together and records the
// source in info.x-executor-source. index.ts mounts each API under its own key; all share one origin.
export const origin = "https://marketplace.walmartapis.com";

// Several documents reference security schemes they never define. The access token is minted from the account's
// client credentials in index.ts and set as the WM_SEC.ACCESS_TOKEN header on every request, so the same header
// scheme is declared under every name the documents use.
const credentials = {
  securitySchemes: {
    accessToken: { type: "apiKey", in: "header", name: "WM_SEC.ACCESS_TOKEN" },
    basicScheme: { type: "apiKey", in: "header", name: "WM_SEC.ACCESS_TOKEN" },
    basicAuth: { type: "apiKey", in: "header", name: "WM_SEC.ACCESS_TOKEN" },
  },
  fallbackSecurity: [{ accessToken: [] }],
  methods: {
    clientCredentials: [
      { scheme: "accessToken", field: "clientSecret", part: "value", prefix: "" },
      { scheme: "basicScheme", field: "clientSecret", part: "value", prefix: "" },
      { scheme: "basicAuth", field: "clientSecret", part: "value", prefix: "" },
    ],
  },
  oauth: [],
} as const;

// Some lists repeat the allowed values of their items as their own, so no list would be accepted.
const usable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(usable);
  if (typeof value !== "object" || value === null) return value;
  const { enum: allowed, ...rest } = value as { type?: unknown; enum?: unknown };
  const list = (rest.type === "array" || rest.type === "object") && Array.isArray(allowed);
  return Object.fromEntries(Object.entries(list ? rest : value).map(([key, item]) => [key, usable(item)]));
};

const api = (document: unknown) =>
  ({ source: { document: usable(document) as Document }, allowedOrigin: origin, baseUrl: origin, ...credentials }) satisfies OpenapiToolNamesOptions;

// Walmart's own document still has `POST /v3/price`, but no page of the site does. syncPrice.json keeps it.
const allPrices = {
  ...prices,
  paths: { ...prices.paths, "/v3/price": { ...prices.paths["/v3/price"], post: syncPrice.operation } },
};

// Walmart's own document still accepts the report type `CPA`, which the pages no longer list.
const allReports = structuredClone(reports);
for (const item of Object.values(allReports.paths))
  for (const { parameters } of Object.values(item) as { parameters?: { name: string; schema: { enum?: string[] } }[] }[])
    for (const { name, schema } of parameters ?? []) if (name === "reportType" && !schema.enum?.includes("CPA")) schema.enum?.push("CPA");

export const apis = {
  items: api(items),
  inventory: api(inventory),
  prices: api(allPrices),
  promotions: api(promotions),
  orders: api(orders),
  returns: api(returns),
  fulfillment: api(fulfillment),
  feeds: api(feeds),
  reports: api(allReports),
  settings: api(settings),
  simplifiedShipping: api(simplifiedShipping),
  notifications: api(notifications),
  insights: api(insights),
  assortmentRecommendations: api(assortmentRecommendations),
  recommendations: api(recommendations),
  disputes: api(disputes),
  claims: api(claims),
  lagTime: api(lagTime),
  reviews: api(reviews),
  shipWithWalmart: api(shipWithWalmart),
  utilities: api(utilities),
  payments: api(payments),
  paymentReports: api(paymentReports),
} satisfies Record<string, OpenapiToolNamesOptions>;

// scripts/tools.ts reads `options`; check every API through the first and the rest in turn.
export const options = apis.items;
