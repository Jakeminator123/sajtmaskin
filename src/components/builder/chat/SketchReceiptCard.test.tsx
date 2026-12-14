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
  it("sammanfattar delarna på plats och fäller ut detaljerna", () => {
    render(<SketchReceiptCard freshness="current" receipt={RECEIPT} />);
    expect(screen.getByText("Skisskvitto")).toBeTruthy();
    expect(screen.getByText("1 av 4 delar på plats")).toBeTruthy();
    expect(screen.queryByText("Delar i skissen")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Skisskvitto/ }));
    expect(screen.getByText("Delar i skissen")).toBeTruthy();
    // The part's row, and the effects naming their part in the detail line.
    expect(screen.getAllByText("Hero")).toHaveLength(2);
    expect(screen.getAllByText(/^Hero/)).toHaveLength(3);
  });

  it("skiljer «används på sidan» från «finns bara som fil», för delar och för valda funktioner", () => {
    render(<SketchReceiptCard freshness="current" receipt={RECEIPT} defaultOpen />);
    expect(screen.getByText("Finns i sidans kod")).toBeTruthy();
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
