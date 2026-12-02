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

  it.each([
    ["app/api/prices/route.ts", "export async function GET() { return fetch(process.env.QUOTES_URL!); }"],
    ["lib/prices.ts", 'import yahooFinance from "yahoo-finance2"; export const lookup = (s: string) => yahooFinance.quote(s);'],
    ["components/widget.tsx", 'export default () => <iframe src="https://feed.example/chart" />;'],
    ["vercel.json", '{"rewrites":[{"source":"/api/quotes","destination":"https://upstream.example/quotes"}]}'],
    ["lib/stocks.ts", 'import { adapter } from "@vendor/cloud"; export async function quotes() { return adapter.latestPrices(); }'],
  ])("accepts a possible live implementation in %s without claiming a quote was verified", (path, code) => {
    const files = [...offline, file(path, code)];
    expect(pendingMarketDataOrder([user("1", "Show live stock quotes"), assistant("1")], version("1"), files)).toBeUndefined();
    const plan = createCustomerRenderPlan({ prompt: request, marketData: inspectMarketDataSource(files), isFollowUp: true });
    const receipt = assessCustomerRender({ plan, observations: [], startRoute: "/" });
    expect(receipt.behaviors).toContainEqual({ kind: "live_market_data", route: null, status: "unverified" });
    expect(receipt.status).toBe("unverified");
  });
});
