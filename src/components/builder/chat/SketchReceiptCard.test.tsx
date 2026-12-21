/**
 * Skisskvittot (L4 PR G): kortet säger med kundens ord vad skissen lovade
 * och vad bygget har, skiljer «används på sidan» från «finns bara som fil»,
 * visar det som kommer senare med skäl, och syns bara för en version som
 * byggts från en skiss.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import { sketchReceiptPart, type SketchBuildReceiptV1 } from "@/lib/gen/verify/sketch-receipt";
import { sketchRenderReceiptPart, type SketchRenderReceiptV1 } from "@/lib/gen/verify/sketch-render-receipt";
import {
  assessSketchRender, buildSketchRenderReceipt, createSketchRenderPlan, type SketchRenderObservation,
} from "@/lib/gen/verify/customer-render-evidence";

vi.mock("streamdown", () => ({
  Streamdown: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@streamdown/code", () => ({ code: () => null }));

import { MessageList } from "./MessageList";
import { SketchReceiptCard, sketchPageLabel, sketchPartStatusText } from "./SketchReceiptCard";

const RECEIPT: SketchBuildReceiptV1 = {
  v: 1,
  preparation: { id: `prep:${"b".repeat(64)}`, revision: 4, digest: "a".repeat(64) },
  checked: true,
  parts: [
    { id: "p1", kind: "section", title: "Hero", route: "/", item: "@shadcn/hero-01", static: "marked", use: "on_page", deferredBecause: null },
    { id: "p14", kind: "capability", title: "Bildvisare", route: "/", item: null, static: "marked", use: "file_only", deferredBecause: null },
    { id: "p6", kind: "section", title: "Allergener", route: "/meny", item: null, static: "marked", use: "other_page", deferredBecause: null },
    { id: "p12", kind: "component", title: "Karta", route: "/kontakt", item: null, static: "unmarked", use: "missing", deferredBecause: null },
    { id: "p9", kind: "section", title: "Vårt team", route: "/om-oss", item: null, static: "unmarked", use: "deferred", deferredBecause: "later-page" },
    { id: "p21", kind: "capability", title: "Betalning", route: "*", item: null, static: "unmarked", use: "deferred", deferredBecause: "connection" },
  ],
  effects: [
    { part: "p1", effect: "scroll-reveal", enabled: true, status: "switchable", reducedMotion: true },
    { part: "p1", effect: "marquee", enabled: false, status: "ungated", reducedMotion: false },
    { part: "p9", effect: "count-up", enabled: true, status: "deferred", reducedMotion: false },
  ],
  functions: [{ id: "gallery-lightbox", label: "Bildgalleri med lightbox", use: "file_only" }],
  pinned: [{ path: "lib/site-effects.ts", digest: "c".repeat(64), restored: false }],
  sourcesDigest: null,
};

describe("SketchReceiptCard", () => {
  it("sammanfattar delarna i koden och fäller ut detaljerna", () => {
    render(<SketchReceiptCard freshness="current" receipt={RECEIPT} />);
    expect(screen.getByText("Skisskvitto")).toBeTruthy();
    // Not yet seen on the page: the code's count (§5 B).
    expect(screen.getByText("1 av 4 delar i koden")).toBeTruthy();
    expect(screen.queryByText("Delar i skissen")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Skisskvitto/ }));
    expect(screen.getByText("Delar i skissen")).toBeTruthy();
    // The part's row, and the effects naming their part in the detail line.
    expect(screen.getAllByText("Hero")).toHaveLength(2);
    expect(screen.getAllByText(/^Hero/)).toHaveLength(3);
  });

  it("skiljer «används på sidan» från «finns bara som fil», för delar och för valda funktioner", () => {
    render(<SketchReceiptCard freshness="current" receipt={RECEIPT} defaultOpen />);
    expect(screen.getByText("Finns i sidans kod, inte kontrollerad på sidan")).toBeTruthy();
    expect(screen.getAllByText("Finns i koden men används inte på någon sida")).toHaveLength(2);
    expect(screen.getByText("Bildgalleri med lightbox")).toBeTruthy();
    expect(screen.getByText("Finns, men på en annan sida än i skissen")).toBeTruthy();
    expect(screen.getAllByText("Kom inte med i bygget").length).toBeGreaterThan(0);
  });

  it("säger när bara en del av en vald funktion används (F4)", () => {
    const receipt = { ...RECEIPT, functions: [{ id: "booking", label: "Bokning", use: "partial" as const }] };
    render(<SketchReceiptCard freshness="current" receipt={receipt} defaultOpen />);
    expect(screen.getByText("Bokning")).toBeTruthy();
    expect(screen.getByText("Bara en del av funktionen används i sajtens kod")).toBeTruthy();
  });

  it("säger att ett ersatt kvitto gäller versionen före rättningen, utan brytare (F5)", () => {
    const control = vi.fn(() => <button type="button">Brytare</button>);
    render(<SketchReceiptCard freshness="current" receipt={RECEIPT} defaultOpen superseded renderEffectControl={control} />);
    expect(screen.getByText(/Gäller versionen före den automatiska rättningen/)).toBeTruthy();
    expect(control).not.toHaveBeenCalled();
  });

  it("visar det som kommer senare med svensk förklaring", () => {
    render(<SketchReceiptCard freshness="current" receipt={RECEIPT} defaultOpen />);
    expect(screen.getByText("Kommer senare eller byggs inte")).toBeTruthy();
    expect(screen.getByText("Kommer på en senare sida, när den sidan byggs")).toBeTruthy();
    expect(screen.getByText("Kopplas in senare med ert eget konto")).toBeTruthy();
    // En effekt på en del som kommer senare står inte bland effekterna.
    expect(screen.queryByText("Räknande siffror")).toBeNull();
  });

  it("visar inga interna koder", () => {
    const { container } = render(<SketchReceiptCard freshness="current" receipt={RECEIPT} defaultOpen />);
    const text = container.textContent ?? "";
    for (const code of ["p14", "p1 ", "gallery-lightbox", "@shadcn", "scroll-reveal", "file_only", "on_page", "prep:", "site-effects"]) {
      expect(text).not.toContain(code);
    }
  });

  it("ger PR H2 en plats för brytaren, bara på en effekt som går att slå av", () => {
    const control = vi.fn(() => <button type="button">Brytare</button>);
    render(<SketchReceiptCard freshness="current" receipt={RECEIPT} defaultOpen renderEffectControl={control} />);
    expect(control).toHaveBeenCalledTimes(1);
    expect(control.mock.calls[0]).toEqual([RECEIPT.effects[0]]);
    expect(screen.getByText("Kan slås av och på")).toBeTruthy();
    expect(screen.getByText("Kan inte stängas av utan kodändring")).toBeTruthy();
    expect(screen.getByText(/avstängd i skissen/)).toBeTruthy();
  });

  it("säger när kontrollen inte kunde göras", () => {
    render(<SketchReceiptCard freshness="current" receipt={{ ...RECEIPT, checked: false }} defaultOpen />);
    expect(screen.getByText("Kunde inte kontrolleras")).toBeTruthy();
    expect(screen.getByText(/Bygget påverkas inte/)).toBeTruthy();
  });

  it("har kundord för sidor och skäl", () => {
    expect(sketchPageLabel("/")).toBe("Startsidan");
    expect(sketchPageLabel("*")).toBe("Hela sajten");
    expect(sketchPageLabel("/meny")).toBe("/meny");
    expect(sketchPartStatusText({ use: "deferred", deferredBecause: "deselected" })).toBe("Byggs inte, eftersom ni valt bort funktionen");
    expect(sketchPartStatusText({ use: "unverified", deferredBecause: null })).toBe("Kunde inte kontrolleras just nu");
  });
});

/**
 * Leverans 4 §5 B: levererad bara när den renderade kontrollen såg delen på
 * sidan. «Finns i koden men syntes inte», «Saknas», «inte kontrollerad på
 * sidan» och «Kräver inställning av dig» är skilda utfall.
 */
describe("SketchReceiptCard: den renderade kontrollen", () => {
  const BUILT: SketchBuildReceiptV1 = {
    ...RECEIPT,
    // N4: the files the receipt checked; the rendered check below read the same files.
    basis: { versionId: "v1", filesRevision: "rev1", partsDigest: "d".repeat(64) },
    parts: [
      { id: "p1", kind: "section", title: "Hero", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p2", kind: "section", title: "Meny", route: "/meny", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p3", kind: "section", title: "Omdömen", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p4", kind: "component", title: "Karta", route: "/kontakt", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p5", kind: "section", title: "Erbjudande", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p21", kind: "capability", title: "Betalning", route: "*", item: null, static: "unmarked", use: "deferred", deferredBecause: "connection" },
    ],
    effects: [],
    functions: [
      { id: "gallery-lightbox", label: "Bildgalleri med lightbox", use: "file_only" },
      { id: "faq-accordion", label: "Vanliga frågor", use: "used" },
      { id: "calcom-booking", label: "Bokning", use: "used" },
    ],
  };
  const RENDERED: SketchRenderReceiptV1 = {
    v: 1, versionId: "v1", filesRevision: "rev1", checked: true, reason: null,
    parts: [
      { id: "p1", render: "present", desktop: "present", mobile: "present", reachable: true },
      { id: "p2", render: "present_hidden", desktop: "present", mobile: "present", reachable: false },
      { id: "p3", render: "present_hidden", desktop: "present_hidden", mobile: "present_hidden", reachable: true },
      { id: "p4", render: "missing", desktop: "missing", mobile: "missing", reachable: true },
      { id: "p5", render: "present_hidden", desktop: "present", mobile: "missing", reachable: true },
    ],
    functions: [
      { id: "gallery-lightbox", render: "missing", needsSetup: false },
      { id: "faq-accordion", render: "unverified", needsSetup: false },
      { id: "calcom-booking", render: "unverified", needsSetup: true },
    ],
  };
  const rowOf = (title: string) => screen.getAllByText(title).map((node) => node.closest("li")!).find(Boolean)!;

  it("säger «Finns på sidan» bara för det kontrollen såg, och skiljer de andra utfallen", () => {
    render(<SketchReceiptCard freshness="current" receipt={BUILT} rendered={RENDERED} defaultOpen />);
    expect(screen.getByText("1 av 5 delar syns på sidan")).toBeTruthy();
    expect(within(rowOf("Hero")).getByText("Finns på sidan").className).toContain("emerald");
    expect(within(rowOf("Meny")).getByText("Finns, men sidan går inte att nå från startsidan")).toBeTruthy();
    expect(within(rowOf("Omdömen")).getByText("Finns i koden men syntes inte på sidan")).toBeTruthy();
    expect(within(rowOf("Karta")).getByText("Saknas på sidan")).toBeTruthy();
    expect(within(rowOf("Erbjudande")).getByText("Syntes på datorn men inte i mobilen")).toBeTruthy();
    expect(screen.getAllByText("Finns på sidan")).toHaveLength(1);
  });

  // Pilot 2 (2026-12-14): galleridelen visade «Inga bilder har publicerats ännu» och kortet sa «Finns på sidan».
  it("kallar aldrig ett galleri utan bilder «Finns på sidan»: delen och funktionen säger att innehållet saknas", () => {
    const gallery: SketchBuildReceiptV1 = { ...BUILT,
      parts: [
        { id: "p1", kind: "section", title: "Hero", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
        { id: "p2", kind: "section", title: "Bildgalleri – tidigare arbeten", route: "/", item: null, static: "marked", use: "on_page",
          deferredBecause: null, dossierId: "gallery-lightbox" },
      ],
      functions: [{ id: "gallery-lightbox", label: "Bildgalleri med lightbox", use: "used" }] };
    const rendered: SketchRenderReceiptV1 = { ...RENDERED,
      parts: [
        { id: "p1", render: "present", desktop: "present", mobile: "present", reachable: true },
        { id: "p2", render: "present_empty", desktop: "present_empty", mobile: "present_empty", reachable: true },
      ],
      functions: [{ id: "gallery-lightbox", render: "present_empty", needsSetup: false }] };
    render(<SketchReceiptCard freshness="current" receipt={gallery} rendered={rendered} defaultOpen />);
    expect(screen.getByText("1 av 2 delar syns på sidan").className).toContain("amber");
    const empty = "Finns på sidan men saknar innehåll: inga bilder att öppna";
    expect(within(rowOf("Bildgalleri – tidigare arbeten")).getByText(empty).className).toContain("amber");
    expect(within(rowOf("Bildgalleri med lightbox")).getByText(empty).className).toContain("amber");
    expect(screen.getAllByText("Finns på sidan")).toHaveLength(1);
  });

  it("varnar för reservgrafik i både galleri och vald funktion", () => {
    const receipt: SketchBuildReceiptV1 = { ...BUILT,
      parts: [{ id: "p1", kind: "section", route: "/", item: null, static: "marked", use: "on_page",
        title: "Lokaler", deferredBecause: null, dossierId: "gallery-lightbox" }],
      functions: [{ id: "gallery-lightbox", label: "Bildgalleri", use: "used" }] };
    const rendered: SketchRenderReceiptV1 = { ...RENDERED,
      parts: [{ id: "p1", render: "present_placeholder", desktop: "present", mobile: "present_placeholder", reachable: true }],
      functions: [{ id: "gallery-lightbox", render: "present_placeholder", needsSetup: false }] };
    render(<SketchReceiptCard freshness="current" receipt={receipt} rendered={rendered} defaultOpen />);
    expect(screen.getByText("0 av 1 delar utan anmärkning i sidkontrollen").className).toContain("amber");
    expect(screen.getAllByText(/visar reservgrafik/)).toHaveLength(2);
  });

  it("visar aldrig en vald funktion som bara finns som fil som levererad", () => {
    render(<SketchReceiptCard freshness="current" receipt={BUILT} rendered={RENDERED} defaultOpen />);
    const gallery = rowOf("Bildgalleri med lightbox");
    expect(within(gallery).getByText("Finns i koden men används inte på någon sida").className).toContain("amber");
    expect(within(gallery).queryByText("Finns på sidan")).toBeNull();
    // Used in the code, but nothing of it to see on the page: not delivered either.
    expect(within(rowOf("Vanliga frågor")).getByText("Används i sajtens kod, inte kontrollerad på sidan").className)
      .not.toContain("emerald");
  });

  it("lägger funktioner som kräver kundens eget konto i en egen grupp, varken saknade eller levererade", () => {
    render(<SketchReceiptCard freshness="current" receipt={BUILT} rendered={RENDERED} defaultOpen />);
    const group = screen.getByText("Kräver inställning av dig").parentElement!;
    expect(within(group).getByText("Bokning")).toBeTruthy();
    expect(within(group).getByText("Betalning")).toBeTruthy();
    expect(within(group).getAllByText("Kopplas in senare med ert eget konto")).toHaveLength(2);
    const chosen = screen.getByText("Funktioner ni valde").parentElement!;
    expect(within(chosen).queryByText("Bokning")).toBeNull();
    expect(screen.queryByText("Kommer senare eller byggs inte")).toBeNull();
  });

  it("en funktion som kräver inställning men bara finns som fil säger det i sin egen grupp", () => {
    const fileOnly: SketchBuildReceiptV1 = { ...BUILT,
      functions: BUILT.functions.map((fn) => (fn.id === "calcom-booking" ? { ...fn, use: "file_only" as const } : fn)) };
    render(<SketchReceiptCard freshness="current" receipt={fileOnly} rendered={RENDERED} defaultOpen />);
    const group = screen.getByText("Kräver inställning av dig").parentElement!;
    const booking = within(group).getByText("Bokning").closest("li")!;
    expect(within(booking).getByText("Finns i koden men används inte på någon sida").className).toContain("amber");
    expect(within(booking).queryByText("Kopplas in senare med ert eget konto")).toBeNull();
  });

  it("säger «inte kontrollerad på sidan» när kontrollen inte kunde köras, utan grönt och utan att något räknas mot kunden", () => {
    const failed: SketchRenderReceiptV1 = { ...RENDERED, checked: false, reason: "playwright_unavailable",
      parts: RENDERED.parts.map((part) => ({ ...part, render: "unverified", desktop: "unverified", mobile: "unverified" })) };
    const { container } = render(<SketchReceiptCard freshness="current" receipt={BUILT} rendered={failed} defaultOpen />);
    expect(screen.getByText("5 av 5 delar i koden").className).not.toContain("emerald");
    expect(screen.getByText(/Sidan kunde inte kontrolleras den här gången\. Bygget påverkas inte och ingenting räknas mot er\./)).toBeTruthy();
    expect(screen.getAllByText("Finns i sidans kod, inte kontrollerad på sidan")).toHaveLength(5);
    expect(screen.queryByText("Finns på sidan")).toBeNull();
    expect(container.querySelector(".text-emerald-300")).toBeNull();
    expect(container.textContent).not.toContain("playwright");
  });

  it("säger att delarna inte är kontrollerade på sidan ännu innan kontrollen har kommit", () => {
    const { container } = render(<SketchReceiptCard freshness="current" receipt={BUILT} defaultOpen />);
    expect(screen.getByText("Delarna är inte kontrollerade på sidan ännu.")).toBeTruthy();
    expect(container.querySelector(".text-emerald-300")).toBeNull();
  });

  it("MessageList ger kortet den renderade kontrollen från samma meddelande", () => {
    const built = '```tsx file="app/page.tsx"\nexport default function Page() { return null; }\n```\n\nKlart.';
    render(<MessageList chatId="chat_1" versionId="v1" versionFilesRevision="rev1" messages={[
      { id: "u1", role: "user", content: "Bygg från skissen" },
      { id: "a1", role: "assistant", content: built,
        uiParts: [sketchReceiptPart(BUILT), sketchRenderReceiptPart(RENDERED)] as never },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: /Skisskvitto/ }));
    expect(screen.getByText("1 av 5 delar syns på sidan")).toBeTruthy();
    expect(screen.getByText("Finns på sidan")).toBeTruthy();
    expect(screen.getByText("Kräver inställning av dig")).toBeTruthy();
  });

  // N4 + §5 B: a receipt that no longer describes the shown files shows the
  // rendered outcomes too as old: dimmed, never green, no count.
  it("visar de renderade utfallen som gamla när kvittot inte gäller den visade versionen", () => {
    const { container } = render(<SketchReceiptCard freshness="stale" receipt={BUILT} rendered={RENDERED} defaultOpen />);
    expect(screen.getByText("Behöver kontrolleras igen")).toBeTruthy();
    expect(screen.queryByText(/delar syns på sidan/)).toBeNull();
    expect(screen.getByText(/Utfallen nedan gäller en tidigare version/)).toBeTruthy();
    const seen = within(rowOf("Hero")).getByText("Finns på sidan");
    expect(seen.closest("[data-freshness]")?.getAttribute("data-freshness")).toBe("stale");
    expect(seen.closest("[data-freshness]")?.className).toContain("opacity-50");
    expect(seen.className).not.toContain("emerald");
    expect(container.querySelector(".text-emerald-300")).toBeNull();
  });

  it("räknar inte en renderad kontroll av andra filer än kvittots", () => {
    const otherFiles: SketchRenderReceiptV1 = { ...RENDERED, filesRevision: "rev0" };
    render(<SketchReceiptCard freshness="current" receipt={BUILT} rendered={otherFiles} defaultOpen />);
    expect(screen.getByText("Delarna är inte kontrollerade på sidan ännu.")).toBeTruthy();
    expect(screen.queryByText("Finns på sidan")).toBeNull();
    expect(screen.getByText("5 av 5 delar i koden")).toBeTruthy();
  });

  // K3 on #2281: the browser opens nothing. A dialog or lightbox it did not see is neither missing nor delivered.
  it("säger att en del som besökaren öppnar visas när den öppnas, varken saknad eller levererad", () => {
    const receipt: SketchBuildReceiptV1 = { ...BUILT, functions: [], parts: [
      { id: "p1", kind: "section", title: "Hero", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p4", kind: "modal", title: "Bildvisare", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p7", kind: "modal", title: "Bokningsdialog", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
    ] };
    // p4 is mounted only when opened; p7 is in the page but closed.
    const page = (viewport: SketchRenderObservation["viewport"]): SketchRenderObservation =>
      ({ route: "/", viewport, parts: { p1: "shown", p7: "hidden" }, items: {}, links: [] });
    const parts = assessSketchRender({ plan: createSketchRenderPlan(receipt)!, observations: [page("desktop"), page("mobile")] });
    expect(parts.map(({ id, render }) => [id, render])).toEqual([["p1", "present"], ["p4", "unverified"], ["p7", "unverified"]]);
    const rendered = buildSketchRenderReceipt({ versionId: "v1", filesRevision: "rev1", receipt, parts, needsSetup: () => false });
    render(<SketchReceiptCard freshness="current" receipt={receipt} rendered={rendered} defaultOpen />);
    for (const title of ["Bildvisare", "Bokningsdialog"]) {
      expect(within(rowOf(title)).getByText("Visas när besökaren öppnar den, inte kontrollerad på sidan").className)
        .not.toContain("emerald");
    }
    expect(screen.queryByText("Saknas på sidan")).toBeNull();
    expect(screen.getByText("1 av 3 delar syns på sidan")).toBeTruthy();
  });
});

describe("MessageList: skisskvittot", () => {
  const built = '```tsx file="app/page.tsx"\nexport default function Page() { return null; }\n```\n\nKlart.';

  it("visas under svaret för en version byggd från en skiss, och bara där", () => {
    const messages: ChatMessage[] = [
      { id: "u1", role: "user", content: "Bygg från skissen" },
      { id: "a1", role: "assistant", content: built, uiParts: [sketchReceiptPart(RECEIPT)] as never },
      { id: "u2", role: "user", content: "Byt färg" },
      { id: "a2", role: "assistant", content: built },
    ];
    render(<MessageList chatId="chat_1" versionId="v2" messages={messages} />);
    expect(screen.getAllByTestId("sketch-receipt-card")).toHaveLength(1);
  });

  it("markerar kvittot före en automatisk rättning, men inte före kundens nästa bygge", () => {
    const repaired = { ...RECEIPT, parts: RECEIPT.parts.map((part) => (part.id === "p14" ? { ...part, use: "on_page" as const } : part)) };
    const autofixPrompt: ChatMessage = { id: "fix", role: "user", content: "Rätta felen",
      uiParts: [{ type: "prompt-source", sourceKind: "autofix" }] as never };
    const note = /Gäller versionen före den automatiska rättningen/;
    const { unmount } = render(<MessageList chatId="chat_1" versionId="v1" messages={[
      { id: "u1", role: "user", content: "Bygg från skissen" },
      { id: "a1", role: "assistant", content: built, uiParts: [sketchReceiptPart(RECEIPT)] as never },
      autofixPrompt,
      { id: "a2", role: "assistant", content: built, uiParts: [sketchReceiptPart(repaired)] as never },
    ]} />);
    expect(screen.getAllByTestId("sketch-receipt-card")).toHaveLength(2);
    for (const card of screen.getAllByTestId("sketch-receipt-card")) fireEvent.click(within(card).getByRole("button", { name: /Skisskvitto/ }));
    expect(screen.getAllByText(note)).toHaveLength(1);
    unmount();

    render(<MessageList chatId="chat_1" versionId="v2" messages={[
      { id: "u1", role: "user", content: "Bygg från skissen" },
      { id: "a1", role: "assistant", content: built, uiParts: [sketchReceiptPart(RECEIPT)] as never },
      { id: "u2", role: "user", content: "Bygg om från skissen" },
      { id: "a2", role: "assistant", content: built, uiParts: [sketchReceiptPart(repaired)] as never },
    ]} />);
    for (const card of screen.getAllByTestId("sketch-receipt-card")) fireEvent.click(within(card).getByRole("button", { name: /Skisskvitto/ }));
    expect(screen.queryByText(note)).toBeNull();
  });

  it("visas inte för ett kvitto på en användarrad", () => {
    const messages: ChatMessage[] = [
      { id: "u1", role: "user", content: "Bygg", uiParts: [sketchReceiptPart(RECEIPT)] as never },
      { id: "a1", role: "assistant", content: built },
    ];
    render(<MessageList chatId="chat_1" versionId="v1" messages={messages} />);
    expect(screen.queryByTestId("sketch-receipt-card")).toBeNull();
  });
});
