/**
 * N4 på #2263 (ägarbeslut 2026-12-14): skisskvittot får aldrig visa ett
 * gammalt grönt som aktuellt. Kortet jämför kvittots kontrollerade filer med
 * versionen som visas: en godkänd reparation eller kundens ändring ger
 * «Behöver kontrolleras igen» utan brytare; effektbrytarens egen version
 * (bara effektlistan ändrad) behåller kvittot och visar brytarens läge ur den
 * visade versionens fil.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createHash } from "node:crypto";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import { renderSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { BASE_OPS, buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { sketchPartsBasisText, sketchReceiptPart, type SketchBuildReceiptV1 } from "@/lib/gen/verify/sketch-receipt";
import { resetSiteEffectReadsForTests } from "./SketchEffectSwitch";
import { resetSketchReceiptFreshnessForTests } from "./sketch-receipt-freshness";

vi.mock("streamdown", () => ({ Streamdown: ({ children }: { children?: ReactNode }) => <div>{children}</div> }));
vi.mock("@streamdown/code", () => ({ code: () => null }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn(), message: vi.fn() }) }));

import { MessageList } from "./MessageList";

const PAGE = { name: "app/page.tsx", content: 'export default function Page(){return <section data-sajtmaskin-part="p1" />;}' };
const REPAIRED_PAGE = { name: "app/page.tsx", content: "export default function Page(){return <main />;}" };
const effectsFile = (enabled: boolean) => ({
  name: SITE_EFFECTS_PATH,
  content: renderSiteEffectsModule(buildSketch([...BASE_OPS, { op: "set_effect", partId: "p1", effect: "scroll-reveal", enabled }])),
});
const digestOf = (files: { name: string; content: string }[]) =>
  createHash("sha256").update(sketchPartsBasisText(files.map(({ name, content }) => ({ path: name, content })))).digest("hex");

const RECEIPT: SketchBuildReceiptV1 = {
  v: 1,
  preparation: { id: `prep:${"b".repeat(64)}`, revision: 4, digest: "a".repeat(64) },
  basis: { versionId: "v1", filesRevision: "rev-1", partsDigest: digestOf([PAGE]) },
  checked: true,
  parts: [{ id: "p1", kind: "section", title: "Hero", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null }],
  effects: [{ part: "p1", effect: "scroll-reveal", enabled: true, status: "switchable", reducedMotion: true }],
  functions: [],
  pinned: [],
  sourcesDigest: null,
};
const CODE = '```tsx file="app/page.tsx"\nexport default function Page(){return null;}\n```';
const messagesWith = (receipt: SketchBuildReceiptV1 | Omit<SketchBuildReceiptV1, "basis">): ChatMessage[] => [
  { id: "u1", role: "user", content: "Bygg från skissen" },
  { id: "a1", role: "assistant", content: CODE, uiParts: [sketchReceiptPart(receipt as SketchBuildReceiptV1)] },
];

/** The shown versions' files: v1 as built, v1 after an accepted repair, v1-1 after the switch. */
const versions: Record<string, { filesRevision: string; files: { name: string; content: string }[] }> = {};
const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  const versionId = new URL(url, "http://x").searchParams.get("versionId") ?? "";
  if (url.includes("/files?versionId=") && versions[versionId]) {
    return new Response(JSON.stringify({ versionId, ...versions[versionId] }));
  }
  return new Response(JSON.stringify({ error: "nope" }), { status: 500 });
});

beforeEach(() => {
  resetSiteEffectReadsForTests();
  resetSketchReceiptFreshnessForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  for (const key of Object.keys(versions)) delete versions[key];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openCard = () => fireEvent.click(screen.getByRole("button", { name: /Skisskvitto/ }));
const filesReads = () => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/files?"));

describe("skisskvittot mot versionen som visas (N4)", () => {
  it("the checked version and revision: current, without reading any files", () => {
    render(<MessageList chatId="chat-1" versionId="v1" versionFilesRevision="rev-1" messages={messagesWith(RECEIPT)} />);
    expect(screen.getByText("1 av 1 delar i koden")).toBeTruthy();
    expect(screen.queryByText("Behöver kontrolleras igen")).toBeNull();
    expect(filesReads()).toEqual([]);
  });

  it("an accepted repair changed the files: «Behöver kontrolleras igen», the old outcomes dimmed, no switch", async () => {
    versions.v1 = { filesRevision: "rev-2", files: [REPAIRED_PAGE, effectsFile(true)] };
    render(<MessageList chatId="chat-1" versionId="v1" versionFilesRevision="rev-2" activeVersionIsLatest messages={messagesWith(RECEIPT)} />);
    expect(await screen.findByText("Behöver kontrolleras igen")).toBeTruthy();
    expect(screen.getByText(/Utfallen nedan gäller en tidigare version/)).toBeTruthy();
    expect(screen.queryByText("1 av 1 delar i koden")).toBeNull();
    openCard();
    expect(screen.getByText("Finns i sidans kod, inte kontrollerad på sidan").closest("[data-freshness]")?.getAttribute("data-freshness")).toBe("stale");
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("turns stale without a reload when the shown version's revision moves (repair accepted, customer edit)", async () => {
    versions.v1 = { filesRevision: "rev-2", files: [REPAIRED_PAGE, effectsFile(true)] };
    const { rerender } = render(<MessageList chatId="chat-1" versionId="v1" versionFilesRevision="rev-1" messages={messagesWith(RECEIPT)} />);
    expect(screen.getByText("1 av 1 delar i koden")).toBeTruthy();
    rerender(<MessageList chatId="chat-1" versionId="v1" versionFilesRevision="rev-2" messages={messagesWith(RECEIPT)} />);
    expect(await screen.findByText("Behöver kontrolleras igen")).toBeTruthy();
  });

  it("the switch's own version (only the effect list changed): current, and the switch shows that version's state", async () => {
    versions["v1-1"] = { filesRevision: "rev-1-1", files: [effectsFile(false), PAGE] };
    render(<MessageList chatId="chat-1" versionId="v1-1" versionFilesRevision="rev-1-1" activeVersionIsLatest messages={messagesWith(RECEIPT)} />);
    expect(await screen.findByText("1 av 1 delar i koden")).toBeTruthy();
    openCard();
    const control = await screen.findByRole("switch", { name: "Tona in vid scroll på Hero" });
    await waitFor(() => expect(control.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByText("Behöver kontrolleras igen")).toBeNull();
  });

  it("a receipt from before N4 (no basis): never current, no switch, no read", () => {
    const { basis: _basis, ...old } = RECEIPT;
    render(<MessageList chatId="chat-1" versionId="v1" versionFilesRevision="rev-1" activeVersionIsLatest messages={messagesWith(old)} />);
    expect(screen.getByText("Behöver kontrolleras igen")).toBeTruthy();
    expect(screen.getByText(/Det går inte att avgöra om kvittot gäller versionen som visas/)).toBeTruthy();
    openCard();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(filesReads()).toEqual([]);
  });

  it("files that cannot be read: not current, and the outcomes are not shown as valid", async () => {
    render(<MessageList chatId="chat-1" versionId="v9" versionFilesRevision="rev-9" activeVersionIsLatest messages={messagesWith(RECEIPT)} />);
    expect(screen.getByText("Kontrollerar …")).toBeTruthy();
    expect(await screen.findByText("Behöver kontrolleras igen")).toBeTruthy();
    expect(screen.getByText(/Det går inte att avgöra/)).toBeTruthy();
  });
});
