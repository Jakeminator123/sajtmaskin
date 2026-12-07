import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { KOSTNADSFRI_STEP_EVENTS, type KostnadsfriStepEvent } from "@/lib/kostnadsfri/analytics-paths";
import type {
  KostnadsfriFunnelGroup,
  KostnadsfriFunnelStep,
  KostnadsfriFunnelVariant,
  KostnadsfriStepFunnel,
} from "@/lib/kostnadsfri/step-funnel-contract";
import { KostnadsfriStepFunnelCard } from "./kostnadsfri-step-funnel";

afterEach(cleanup);

function group(
  variant: KostnadsfriFunnelVariant,
  counts: Partial<Record<KostnadsfriFunnelStep, number | null>>,
  extra: Partial<KostnadsfriFunnelGroup> = {},
): KostnadsfriFunnelGroup {
  return {
    variant,
    counts: {
      accepted: 0, opened: 0, answered: 0, pressedBuild: 0, buildStarted: 0,
      firstBuildDone: 0, changedAgain: 0, accountSaved: 0,
      ...counts,
    },
    buildFactsUnknown: 0,
    builtWithoutSteps: 0,
    questions: [
      { position: 1, answered: 0, skipped: 0 },
      { position: 2, answered: 0, skipped: 0 },
      { position: 3, answered: 0, skipped: 0 },
    ],
    ...extra,
  };
}

function perEvent(values: Partial<Record<KostnadsfriStepEvent, number>>): Record<KostnadsfriStepEvent, number> {
  return Object.fromEntries(KOSTNADSFRI_STEP_EVENTS.map((event) => [event, values[event] ?? 0])) as Record<
    KostnadsfriStepEvent,
    number
  >;
}

function funnel(overrides: Partial<KostnadsfriStepFunnel> = {}): KostnadsfriStepFunnel {
  return {
    available: true,
    complete: true,
    windowDays: 90,
    checkedAt: "2026-12-07T00:00:00.000Z",
    // Shuffled on purpose: columns are picked by variant, not by position.
    groups: [
      group("animated", { accepted: 0 }),
      group(
        "all",
        { accepted: 40, opened: 20, answered: 9, pressedBuild: 10, buildStarted: 8, firstBuildDone: 5, changedAgain: 2, accountSaved: null },
        {
          questions: [
            { position: 1, answered: 7, skipped: 3 },
            { position: 2, answered: 5, skipped: 4 },
            { position: 3, answered: 2, skipped: 6 },
          ],
        },
      ),
      group("text", { accepted: 40, opened: 20, answered: 9, pressedBuild: 10, buildStarted: 8, firstBuildDone: 5, changedAgain: 2, accountSaved: 1 }),
    ],
    outsideCohort: perEvent({ alina: 4, bygge: 1 }),
    unlinked: perEvent({ alina: 2, "fraga2-hoppad": 3 }),
    ...overrides,
  };
}

function renderCard(value: KostnadsfriStepFunnel = funnel()) {
  return render(<KostnadsfriStepFunnelCard funnel={value} periodLabel="senaste 90 dagarna" />);
}

function cells(table: HTMLElement, label: string): string[] {
  return within(within(table).getByText(label).closest("tr")!)
    .getAllByRole("cell")
    .map((cell) => cell.textContent ?? "");
}

describe("KostnadsfriStepFunnelCard", () => {
  it("renders the steps in funnel order with columns picked by variant", () => {
    renderCard();
    expect(screen.getByText("Direktlänken från mejlet")).toBeTruthy();
    expect(screen.getByText(/Mottagare vars första mejl hade direktlänken.*senaste 90 dagarna/)).toBeTruthy();
    const table = screen.getByRole("table", { name: "Direktlänkens steg" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Steg", "Alla", "Text", "Animerat",
    ]);
    const labels = within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(labels).toEqual([
      "Accepterade första mejl",
      "Öppnade förslaget",
      "Svarade på minst en fråga",
      "Tryckte på Bygg vår sajt",
      "Bygget startade",
      "Första bygget klart",
      "Ändrade sajten igen",
      "Sparade kontot",
    ]);
  });

  it("shows counts with percent of the same group's accepted mails, and a dash for null", () => {
    renderCard();
    const table = screen.getByRole("table", { name: "Direktlänkens steg" });
    expect(cells(table, "Accepterade första mejl")).toEqual(["Accepterade första mejl", "40", "40", "0"]);
    expect(cells(table, "Öppnade förslaget")).toEqual(["Öppnade förslaget", "20 (50 %)", "20 (50 %)", "0"]);
    expect(cells(table, "Bygget startade")).toEqual(["Bygget startade", "8 (20 %)", "8 (20 %)", "0"]);
    expect(cells(table, "Ändrade sajten igen")).toEqual(["Ändrade sajten igen", "2 (5 %)", "2 (5 %)", "0"]);
    expect(cells(table, "Sparade kontot")).toEqual(["Sparade kontot", "—", "1 (3 %)", "0"]);
  });

  it("shows the question table for all recipients and says so", () => {
    renderCard();
    const table = screen.getByRole("table", { name: "Frågorna, alla mejl" });
    expect(within(table).getAllByRole("columnheader")[0].textContent).toBe("Fråga (alla mejl)");
    expect(cells(table, "Fråga 1")).toEqual(["Fråga 1", "7", "3"]);
    expect(cells(table, "Fråga 2")).toEqual(["Fråga 2", "5", "4"]);
    expect(cells(table, "Fråga 3")).toEqual(["Fråga 3", "2", "6"]);
  });

  it("explains scanners, the answer-to-build overlap and when builds count", () => {
    renderCard();
    expect(screen.getByText(/Procenten räknas mot Accepterade första mejl i samma kolumn, inte mot steget före/)).toBeTruthy();
    expect(screen.getByText(/Öppnade förslaget kan bli för högt: länkskannrar som kör JavaScript räknas också/)).toBeTruthy();
    expect(screen.getByText(/Svarade på minst en fråga\s+ingår alltid i Tryckte på Bygg vår sajt/)).toBeTruthy();
    expect(screen.getByText(/sparat det första gratis bygget som en ny\s+version\. Ändrade sajten igen räknas när minst två/)).toBeTruthy();
    expect(screen.getByText(/Sparade kontot betyder att kampanjkontot har sparats.*oavsett\s+när/)).toBeTruthy();
    expect(screen.queryByText(/Bygguppgifter saknas/)).toBeNull();
    expect(screen.queryByText(/byggde utan direktlänkens byggstart/)).toBeNull();
    expect(screen.queryByText("Stegen är avhuggna")).toBeNull();
  });

  it("marks build steps as a lower bound when build facts are missing", () => {
    const value = funnel();
    value.groups = value.groups.map((row) => (row.variant === "all" ? { ...row, buildFactsUnknown: 3 } : row));
    renderCard(value);
    expect(screen.getByText(/Bygguppgifter saknas för 3 mottagare, så Första bygget\s+klart, Ändrade sajten igen och Sparade kontot är en undre gräns/)).toBeTruthy();
  });

  it("names builds made without the direct link's build start", () => {
    const value = funnel();
    value.groups = value.groups.map((row) => (row.variant === "all" ? { ...row, builtWithoutSteps: 2 } : row));
    renderCard(value);
    expect(screen.getByText(/2 mottagare byggde utan direktlänkens byggstart, till\s+exempel innan stegen fanns, och ingår inte i Första bygget klart/)).toBeTruthy();
  });

  it("warns when the step read was truncated", () => {
    renderCard(funnel({ complete: false }));
    expect(screen.getByText("Stegen är avhuggna")).toBeTruthy();
    expect(screen.getByText(/Siffrorna är en undre gräns/)).toBeTruthy();
    expect(screen.getByRole("table", { name: "Direktlänkens steg" })).toBeTruthy();
  });

  it("shows no tables when the steps could not be read", () => {
    renderCard(funnel({ available: false, complete: false, groups: [], outsideCohort: null, unlinked: null }));
    expect(screen.getByText("Stegen kunde inte läsas. De ska inte tolkas som noll.")).toBeTruthy();
    expect(screen.queryAllByRole("table")).toHaveLength(0);
  });

  it("lists other mails and rows without a mail link per step event", () => {
    renderCard();
    expect(screen.getByText("Utan mejlkoppling och andra mejl")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Utan mejlkoppling och andra mejl" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Steg", "Andra mejl", "Utan mejlkoppling"]);
    expect(within(table).getAllByRole("row")).toHaveLength(1 + KOSTNADSFRI_STEP_EVENTS.length);
    expect(cells(table, "Öppnade förslaget")).toEqual(["Öppnade förslaget", "4", "2"]);
    expect(cells(table, "Fråga 2 hoppad över")).toEqual(["Fråga 2 hoppad över", "0", "3"]);
    expect(cells(table, "Tryckte på Bygg vår sajt")).toEqual(["Tryckte på Bygg vår sajt", "1", "0"]);
    expect(screen.getByText(/Andra mejl: påminnelser, mejl före perioden eller mejl utan direktlänk/)).toBeTruthy();
  });
});
