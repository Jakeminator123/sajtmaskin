import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { KOSTNADSFRI_STEP_EVENTS, type KostnadsfriStepEvent } from "@/lib/kostnadsfri/analytics-paths";
import {
  KOSTNADSFRI_DETAIL_CTAS,
  KOSTNADSFRI_DETAIL_STAGES,
  type KostnadsfriDetailRow,
  type KostnadsfriFunnelDetail,
  type KostnadsfriFunnelGroup,
  type KostnadsfriFunnelStep,
  type KostnadsfriFunnelVariant,
  type KostnadsfriStepFunnel,
} from "@/lib/kostnadsfri/step-funnel-contract";
import { formatDurationMs } from "./kostnadsfri-funnel-detail";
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

describe("KostnadsfriFunnelDetailSection", () => {
  const stages = (values: number[]): KostnadsfriDetailRow["reached"] =>
    Object.fromEntries(KOSTNADSFRI_DETAIL_STAGES.map((stage, index) => [stage, values[index] ?? 0])) as
      KostnadsfriDetailRow["reached"];

  function detail(overrides: Partial<KostnadsfriFunnelDetail> = {}): KostnadsfriFunnelDetail {
    return {
      available: true,
      complete: true,
      overall: { key: "all", label: "Alla", reached: stages([40, 30, 20, 15, 10, 8, 5, 1]) },
      stoppedAt: stages([10, 10, 5, 5, 2, 3, 4, 1]),
      questions: [
        { position: 1, shown: 18, answered: 12, skipped: 2, leftHere: 4, medianMs: 7_400 },
        { position: 2, shown: 14, answered: 9, skipped: 3, leftHere: 2, medianMs: 95_000 },
        { position: 3, shown: 0, answered: 0, skipped: 0, leftHere: 0, medianMs: null },
      ],
      engagement: {
        visited: 20, revisited: 6, medianPageMs: 125_000, medianToBuildClickMs: 61_000, voicePlayed: 11, voiceOff: 2,
        voiceFailed: 1, peeked: 3, buildClickFailed: 0, builderVisited: 8, medianBuilderMs: 3_600_000,
        buildFailed: 1, medianBuildMs: 42_000, buildLogAvailable: true,
      },
      ctas: Object.fromEntries(KOSTNADSFRI_DETAIL_CTAS.map((cta) => [cta, cta === "cta-titta-forst" ? 2 : 0])) as
        KostnadsfriFunnelDetail["ctas"],
      byCampaign: [
        { key: "kampanj:Direktlänken", label: "Direktlänken", reached: stages([30, 24, 16, 12, 8, 6, 4, 1]) },
        { key: "flode:x", label: "Flöde x", reached: stages([10, 6, 4, 3, 2, 2, 1, 0]) },
      ],
      byIndustry: [{ key: "okand", label: "Okänd bransch", reached: stages([40]) }],
      byDay: [{ key: "2026-12-07", label: "2026-12-07", reached: stages([40]) }],
      clicksByEnv: { production: 31, preview: 2, development: 0 },
      outsideCohortRows: 5,
      ...overrides,
    };
  }

  it("shows each step against the step before, the accepted mails and where recipients stopped", () => {
    renderCard(funnel({ detail: detail() }));
    const table = screen.getByRole("table", { name: "Steg för steg" });
    expect(cells(table, "Accepterade första mejl")).toEqual(["Accepterade första mejl", "40", "—", "—", "10"]);
    expect(cells(table, "Klickade på länken")).toEqual(["Klickade på länken", "30", "75 %", "75 %", "10"]);
    expect(cells(table, "Förslaget laddades")).toEqual(["Förslaget laddades", "20", "67 %", "50 %", "5"]);
    expect(cells(table, "Sparade kontot")).toEqual(["Sparade kontot", "1", "20 %", "3 %", "1"]);
  });

  it("lists the questions with who left and the median time to answer", () => {
    renderCard(funnel({ detail: detail() }));
    const table = screen.getByRole("table", { name: "Frågorna i detalj" });
    expect(cells(table, "Fråga 1")).toEqual(["Fråga 1", "18", "12", "2", "4", "7 s"]);
    expect(cells(table, "Fråga 2")).toEqual(["Fråga 2", "14", "9", "3", "2", "1 min 35 s"]);
    expect(cells(table, "Fråga 3")).toEqual(["Fråga 3", "0", "0", "0", "0", "—"]);
  });

  it("shows engagement, button presses and the funnel per campaign with the row's own percent", () => {
    renderCard(funnel({ detail: detail() }));
    const engagement = screen.getByRole("table", { name: "Engagemang" });
    expect(cells(engagement, "Kom tillbaka minst 30 min senare")).toEqual(["Kom tillbaka minst 30 min senare", "6"]);
    expect(cells(engagement, "Median tid på förslaget (alla besök)")[1]).toBe("2 min 5 s");
    expect(cells(engagement, "Median tid i byggaren")[1]).toBe("1 h");
    expect(cells(screen.getByRole("table", { name: "Knapptryck" }), "Titta på utkastet först")[1]).toBe("2");
    const campaigns = screen.getByRole("table", { name: "Per kampanj" });
    expect(cells(campaigns, "Flöde x")).toEqual(["Flöde x", "10", "6 (60 %)", "4 (40 %)", "3 (30 %)", "2 (20 %)",
      "2 (20 %)", "1 (10 %)", "0 (0 %)"]);
    expect(screen.getByRole("table", { name: "Per bransch" })).toBeTruthy();
    expect(screen.getByText(/produktion 31, preview 2, utveckling 0/)).toBeTruthy();
  });

  it("says the funnel log could not be read and hides unknown build log figures", () => {
    renderCard(funnel({
      detail: detail({ available: false, complete: false, engagement: { ...detail().engagement, buildLogAvailable: false } }),
    }));
    expect(screen.getByText("Trattloggen kunde inte läsas")).toBeTruthy();
    expect(cells(screen.getByRole("table", { name: "Engagemang" }), "Bygget misslyckades")[1]).toBe("—");
    expect(screen.getByRole("table", { name: "Steg för steg" })).toBeTruthy();
  });

  it("formats durations for people", () => {
    expect([null, 400, 59_400, 60_000, 200_000, 3_600_000, 3_900_000].map(formatDurationMs))
      .toEqual(["—", "0 s", "59 s", "1 min", "3 min 20 s", "1 h", "1 h 5 min"]);
  });
});
