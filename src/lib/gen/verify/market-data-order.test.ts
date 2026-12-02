import { describe, expect, it } from "vitest";
import { buildVersionSnapshotSourcePart } from "@/lib/gen/context/version-snapshot-source";
import { assessCustomerRender, createCustomerRenderPlan } from "./customer-render-evidence";
import { inspectMarketDataSource, marketDataOrderForVersion, pendingMarketDataOrder } from "./market-data-order";

const request = "Kan vi göra om loggan och göra så att alla grafer kopplas till aktievärdet av en börs som är öppen just nu så man kan se realtiduppdateringar?";
const version = (id: string) => ({ id, message_id: "a" + id, parent_version_id: null, edit_kind: null });
const user = (id: string, content: string, original?: string) => ({ id: "u" + id, role: "user" as const, content,
  ui_parts: original ? [{ type: "sajtagent-build-order", originalCustomerPrompt: original }] : [] });
const assistant = (id: string, parent?: string) => ({
  id: "a" + id, role: "assistant" as const, content: "",
  ui_parts: [{ type: "version-design-plan", versionId: id },
    ...(parent ? [buildVersionSnapshotSourcePart(id, { versionId: parent, filesRevision: "a".repeat(32) })] : [])],
});
const file = (path: string, content: string) => ({ path, content, language: "typescript" });
const offline = [
  file("components/quote-workspace.tsx", 'export const DEMO_QUOTES = [{ symbol: "ABC", price: 90 }];'),
  file("app/api/placeholder/route.ts", "export async function POST(request: Request) { return Response.json(await request.json()); }"),
  file("app/api/contact/route.ts", 'export async function POST() { return fetch("https://mail.example/send"); }'),
];

describe("customer market-data order", () => {
  it("carries the customer's order across a neutral edit of the same version and respects cancellation on a sibling", () => {
    const messages = [user("1", "Förberedd beställning", request), assistant("1"),
      user("2", "Ta bort börskopplingen. Använd bara demodata."), assistant("2", "1"),
      user("3", "Ändra loggan till två bollar."), assistant("3", "1"), user("4", "Byt rubrik"), assistant("4", "2")];
    expect(pendingMarketDataOrder(messages, version("3"), offline)).toContain("realtiduppdateringar");
    expect(marketDataOrderForVersion(messages, version("4"))).toBeUndefined();
    expect(marketDataOrderForVersion(messages, version("missing"))).toBeUndefined();
  });

  it("follows a quick-edit ancestor across an unanswered sibling turn", () => {
    const messages = [user("1", "Show live stock quotes"), assistant("1"),
      user("sibling", "Show only demo stock prices"), assistant("quick", "1"),
      user("3", "Byt rubrik"), assistant("3", "quick")];
    expect(marketDataOrderForVersion(messages, version("3"), ["quick"])).toBe("Show live stock quotes");
    expect(pendingMarketDataOrder(messages, version("3"), offline, ["quick"])).toBeTruthy();
  });

  it.each([
    "Bygg en aktiesajt med snygga grafer och exempelkurser.",
    "Visa en liveklocka. Lägg till en tabell med historiska börskurser.",
    "Visa inte börskurser i realtid.",
    "Build a dashboard without live stock quotes.",
  ])("keeps an unrequested feed out of the integration build: %s", (text) => {
    expect(pendingMarketDataOrder([user("1", text), assistant("1")], version("1"), offline)).toBeUndefined();
  });

  it("does not mistake demo fallback text, a placeholder, or an unrelated contact endpoint for a feed", () => {
    expect(pendingMarketDataOrder([user("1", "Visa aktiekurser i realtid och använd bara demodata vid avbrott."), assistant("1")],
      version("1"), offline)).toContain("realtid");
    expect(inspectMarketDataSource([...offline,
      file("app/settings/page.tsx", "<p>Finnhub är inte anslutet</p>"),
      file("lib/client.ts", 'export const read = () => fetch("/api/quotes");'),
      file("app/api/quotes/route.ts", "export const GET = () => Response.json(demoQuotes);"),
      file("next.config.ts", 'export default { async rewrites() { return [{source:"/placeholder.svg", destination:"/api/placeholder"}]; } };'),
    ])).toBe("demo_only");
  });

  it("keeps a stock demo pending alongside unrelated embeds, network reads and rewrites", () => {
    const files = [...offline,
      file("components/video.tsx", 'export default () => <iframe src="https://www.youtube.com/embed/abc" />;'),
      file("lib/news.ts", 'export const headlines = () => fetch("https://news.example/articles");'),
      file("components/headlines.tsx", 'export const news = () => fetch("https://news.example/stock-news");'),
      file("lib/stock-news.ts", 'import axios from "axios"; export async function headlines() { return axios.get("https://news.example/articles"); }'),
      file("lib/articles.ts", 'export const entries = () => db.query("articles");'),
      file("lib/catalog.ts", 'export const products = () => fetch("https://store.example/api/product-prices");'),
      file("lib/contact.ts", 'export const ask = () => fetch("https://service.example/request-a-quote");'),
      file("components/weather.tsx", 'export default () => <iframe src="https://weather.example/charts" />;'),
      file("next.config.ts", 'export default { async rewrites() { return [{source:"/api/quotes", destination:"https://news.example/articles"}]; } };'),
      file("vercel.json", '{"rewrites":[{"source":"/api/quotes","destination":"/demo"},{"source":"/news","destination":"https://news.example/feed"}]}'),
    ];
    expect(inspectMarketDataSource(files)).toBe("demo_only");
    expect(pendingMarketDataOrder([user("1", request), assistant("1")], version("1"), files)).toBeTruthy();
  });

  it("recovers a legacy in-place repair from the exact version receipt or its unique creation timestamp", () => {
    const original = user("1", "Show live stock quotes.");
    const sibling = [user("2", "Show only demo stock prices."), assistant("2")];
    const repair = [user("fix", "AUTO-FIX REQUEST: fix syntax"), { id: "repair", role: "assistant" as const, content: "fixed" }];
    const saved = { ...version("1"), message_id: "repair", created_at: "2026-11-30T14:00:00.000Z" };
    const unmarked = { id: "a1", role: "assistant" as const, content: "design", created_at: saved.created_at };
    expect(marketDataOrderForVersion([original, assistant("1"), ...sibling, ...repair], saved)).toBe("Show live stock quotes");
    expect(marketDataOrderForVersion([original, unmarked, ...sibling, ...repair], saved)).toBe("Show live stock quotes");
    expect(marketDataOrderForVersion([original, unmarked, sibling[0], repair[1]], saved)).toBe("Show live stock quotes");
  });

  it.each([
    ["app/api/prices/route.ts", "export async function GET() { return fetch(process.env.QUOTES_URL!); }"],
    ["lib/prices.ts", 'import yahooFinance from "yahoo-finance2"; export const lookup = (s: string) => yahooFinance.quote(s);'],
    ["components/widget.tsx", 'export default () => <iframe src="https://feed.example/chart?symbol=OMX" />;'],
    ["components/stock-chart.tsx", 'export default () => <iframe src="https://feed.example/chart" />;'],
    ["vercel.json", '{"rewrites":[{"source":"/api/quotes","destination":"https://upstream.example/quotes"}]}'],
    ["lib/stocks.ts", 'import { adapter } from "@vendor/cloud"; export async function quotes() { return adapter.latestPrices(); }'],
    ["lib/prices.ts", 'export async function latest() { const result = await fetch("https://api.example/data"); const row = await result.json(); return row.price; }'],
  ])("accepts a possible live implementation in %s without claiming a quote was verified", (path, code) => {
    const files = [...offline, file(path, code)];
    expect(pendingMarketDataOrder([user("1", "Show live stock quotes"), assistant("1")], version("1"), files)).toBeUndefined();
    const plan = createCustomerRenderPlan({ prompt: request, marketData: inspectMarketDataSource(files), isFollowUp: true });
    const receipt = assessCustomerRender({ plan, observations: [], startRoute: "/" });
    expect(receipt.behaviors).toContainEqual({ kind: "live_market_data", route: null, status: "unverified" });
    expect(receipt.status).toBe("unverified");
  });
});
