/**
 * PR H2 genom chattlistan: effektbrytaren monteras bara för en effekt som går
 * att slå av och på, på det senaste byggets kvitto, medan byggaren visar
 * chattens senaste version. Ett byte går aldrig via chattens svar eller ström.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import { renderSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { BASE_OPS, buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { createHash } from "node:crypto";
import { sketchPartsBasisText, sketchReceiptPart, type SketchBuildReceiptV1 } from "@/lib/gen/verify/sketch-receipt";
import { resetSiteEffectReadsForTests } from "./SketchEffectSwitch";
import { resetSketchReceiptFreshnessForTests } from "./sketch-receipt-freshness";

vi.mock("streamdown", () => ({ Streamdown: ({ children }: { children?: ReactNode }) => <div>{children}</div> }));
vi.mock("@streamdown/code", () => ({ code: () => null }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn(), message: vi.fn() }) }));

import { MessageList } from "./MessageList";

const PAGE = { name: "app/page.tsx", content: "export default function Page(){return null;}" };
const RECEIPT: SketchBuildReceiptV1 = {
  v: 1,
  preparation: { id: `prep:${"b".repeat(64)}`, revision: 4, digest: "a".repeat(64) },
  // N4: checked on v1 at rev-1; only the effect list differs in the switch's minor versions.
  basis: {
    versionId: "v1", filesRevision: "rev-1",
    partsDigest: createHash("sha256").update(sketchPartsBasisText([{ path: PAGE.name, content: PAGE.content }])).digest("hex"),
  },
  checked: true,
  parts: [
    { id: "p1", kind: "section", title: "Hero", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
    { id: "p2", kind: "component", title: "Logotyper", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
  ],
  effects: [
    { part: "p1", effect: "scroll-reveal", enabled: true, status: "switchable", reducedMotion: true },
    { part: "p2", effect: "marquee", enabled: true, status: "ungated", reducedMotion: false },
    { part: "p1", effect: "three-d", enabled: true, status: "not_switchable", reducedMotion: false },
  ],
  functions: [],
  pinned: [{ path: SITE_EFFECTS_PATH, digest: "c".repeat(64), restored: false }],
  sourcesDigest: null,
};
const CODE = '```tsx file="app/page.tsx"\nexport default function Page(){return null;}\n```';
const BUILD: ChatMessage[] = [
  { id: "u1", role: "user", content: "Bygg från skissen" },
  { id: "a1", role: "assistant", content: CODE, uiParts: [sketchReceiptPart(RECEIPT)] },
];
const EFFECTS = renderSiteEffectsModule(buildSketch([...BASE_OPS, { op: "set_effect", partId: "p1", effect: "scroll-reveal", enabled: true }]));

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/files?versionId=")) {
    const versionId = new URL(url, "http://x").searchParams.get("versionId");
    return new Response(JSON.stringify({ versionId, filesRevision: versionId === "v1" ? "rev-1" : `rev-${versionId}`, files: [PAGE, { name: SITE_EFFECTS_PATH, content: EFFECTS }] }));
  }
  if (url.endsWith("/site-effects")) {
    return new Response(JSON.stringify({ ok: true, changed: 1, versionId: "v1-1", previewUrl: null, previewSessionId: null }));
  }
  return new Response(JSON.stringify({ ok: false }), { status: 404 });
});

beforeEach(() => {
  resetSiteEffectReadsForTests();
  resetSketchReceiptFreshnessForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openCard(index = 0) {
  fireEvent.click(screen.getAllByRole("button", { name: /Skisskvitto/ })[index]);
}

describe("MessageList: effektbrytaren i skisskvittot", () => {
  it("mounts one switch, for the switchable effect, on the newest build while the newest version is shown", async () => {
    const onQuickReply = vi.fn();
    render(<MessageList chatId="chat-1" versionId="v1" versionFilesRevision="rev-1" activeVersionIsLatest messages={BUILD} onQuickReply={onQuickReply} />);
    openCard();
    const control = await screen.findByRole("switch", { name: "Tona in vid scroll på Hero" });
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    fireEvent.click(control);
    await waitFor(() => expect(control.getAttribute("aria-checked")).toBe("false"));
    expect(onQuickReply).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/stream"))).toEqual([]);
  });

  it("mounts no switch when the builder shows an older version", () => {
    render(<MessageList chatId="chat-1" versionId="v0" versionFilesRevision="rev-v0" activeVersionIsLatest={false} messages={BUILD} />);
    openCard();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.endsWith("/site-effects"))).toEqual([]);
  });

  it("mounts no switch on a receipt that a later build replaced", () => {
    const later: ChatMessage[] = [
      ...BUILD,
      { id: "u2", role: "user", content: "Gör rubriken större" },
      { id: "a2", role: "assistant", content: CODE },
    ];
    render(<MessageList chatId="chat-1" versionId="v2" activeVersionIsLatest messages={later} />);
    openCard();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("keeps the switch after an effect switch saved its own minor version message", async () => {
    const afterSwitch: ChatMessage[] = [...BUILD, { id: "a-qe", role: "assistant", content: "Tona in vid scroll av på del p1" }];
    render(<MessageList chatId="chat-1" versionId="v1-1" versionFilesRevision="rev-v1-1" activeVersionIsLatest messages={afterSwitch} />);
    openCard();
    expect(await screen.findByRole("switch", { name: "Tona in vid scroll på Hero" })).toBeTruthy();
  });

  it("waits while a build runs", async () => {
    render(<MessageList chatId="chat-1" versionId="v1" versionFilesRevision="rev-1" activeVersionIsLatest isStreaming messages={BUILD} />);
    openCard();
    const control = await screen.findByRole("switch", { name: "Tona in vid scroll på Hero" });
    expect((control as HTMLButtonElement).disabled).toBe(true);
  });
});
