// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { validateBacklog as validateBacklogStrict } from "./check-bug-backlog.mjs";

const validateBacklog = (body: string) => validateBacklogStrict(body, { retiredIds: [] });

/** Minsta backlogg som uppfyller kontraktet: sedan 2026-12-12 bara `## Aktiv kö`. */
function backlog(rows: string[], extra: { nextId?: string; trailing?: string[] } = {}): string {
  return [
    "# Bug-backlog (konsoliderad)",
    "",
    `Nästa lediga ID är \`${extra.nextId ?? "SM-002"}\`.`,
    "",
    "## Aktiv kö",
    "",
    "| Klar | Status | Prio | Fynd | Bevis på `master` | Nästa steg |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    ...(extra.trailing ?? []),
  ].join("\n");
}

const OK_ROW =
  "| [ ] | Öppen bug | P2 | `SM-001` **Något är fel:** och så här ser det ut. | `src/lib/example.ts:12` visar felet. | Fixa det. |";

describe("check-bug-backlog", () => {
  it("accepts a backlog with all required sections and well-formed rows", () => {
    expect(validateBacklog(backlog([OK_ROW]))).toEqual([]);
  });

  it("rejects a closed row left in Aktiv kö and says to retire the id", () => {
    const failures = validateBacklog(backlog([OK_ROW.replace("[ ]", "[x]")]));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('closed row "[x]" left in Aktiv kö');
    expect(failures[0]).toContain("RETIRED_ID_LEDGER");
    expect(failures[0]).not.toContain("Arkiv");
  });

  it("reads the Status cell, not the Prio cell, when spotting resolved-claiming rows", () => {
    // Regressionslas: kontrollen lasta tidigare cells[3] (= Prio), sa en oppen
    // rad kunde saga "Fixad" i Status utan att grinden reagerade.
    const failures = validateBacklog(backlog([OK_ROW.replace("Öppen bug", "Fixad i #123")]));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("claims resolved status");
    expect(failures[0]).toContain("RETIRED_ID_LEDGER");
    expect(failures[0]).not.toContain("Arkiv");
  });

  it("does not mistake a Prio value for a resolved status", () => {
    expect(validateBacklog(backlog([OK_ROW.replace("| P2 |", "| P1 |")]))).toEqual([]);
  });

  it("requires a leading stable id in the Fynd cell", () => {
    const failures = validateBacklog(
      backlog([OK_ROW.replace("`SM-001` ", "")], { nextId: "SM-001" }),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("missing a leading stable id");
  });

  it("rejects reused ids", () => {
    const failures = validateBacklog(backlog([OK_ROW, OK_ROW]));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("duplicate row id SM-001");
  });

  it.each([
    ["Releaseblockerare bakom avstängd flagga", "| ID | Prio | Flagga | Kvar före aktivering |"],
    ["Behöver repro", "| Ref | Osäkerhet | Vad avgör raden |"],
    ["Väntar på ägarbeslut", "| Prio | Fråga | Senast när |"],
    ["Säkerhet, infra och teknisk skuld", "| Prio | Klass | Kvarvarande skuld |"],
    ["Arkiv", "| Klar | Rad | Status på `master` | Bevis |"],
  ])("rejects the removed section ## %s if someone brings it back", (label, header) => {
    const failures = validateBacklog(
      backlog([OK_ROW], { trailing: [`## ${label}`, "", header, ""] }),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(`section "## ${label}" was removed 2026-12-12`);
    expect(failures[0]).toContain("RETIRED_ID_LEDGER");
    expect(failures[0]).toContain("Öppna frågor till ägaren");
  });

  it("rejects a backlog without the Aktiv kö section", () => {
    const failures = validateBacklog(
      ["# Bug-backlog (konsoliderad)", "", "Nästa lediga ID är `SM-001`.", ""].join("\n"),
    );
    expect(failures).toEqual(['expected exactly one "## Aktiv kö" section, found 0']);
  });

  it("requires the next free id to follow the highest canonical id", () => {
    const failures = validateBacklog(
      backlog([OK_ROW, OK_ROW.replace("SM-001", "SM-009")], { nextId: "SM-009" }),
    );
    expect(failures).toContain(
      "issued id SM-009 must be below next free id SM-009; allocate only the current next id",
    );
  });

  it("rejects reuse of an id from the immutable retired ledger", () => {
    const reused = OK_ROW.replace("SM-001", "SM-002");
    const failures = validateBacklogStrict(backlog([OK_ROW, reused], { nextId: "SM-003" }), {
      retiredIds: ["SM-002"],
    });
    expect(failures).toEqual([
      "retired row id SM-002 may never be reused in a canonical backlog row",
    ]);
  });

  it("requires every earlier issued id to remain canonical or retired", () => {
    const failures = validateBacklogStrict(backlog([OK_ROW], { nextId: "SM-003" }), {
      retiredIds: [],
    });
    expect(failures).toEqual([
      "issued id SM-002 is missing from canonical rows and the immutable retired ledger",
    ]);
  });

  it("accepts the repository backlog with its full immutable ledger", () => {
    expect(validateBacklogStrict(readFileSync("BUG-SWARM-BACKLOG.md", "utf8"))).toEqual([]);
  });

  it("requires exactly one machine-readable next-id marker", () => {
    const failures = validateBacklog(
      backlog([OK_ROW]).replace("Nästa lediga ID är `SM-002`.", "ID-listan finns ovan."),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("expected exactly one");
  });

  it("requires exactly six columns in Aktiv kö", () => {
    const failures = validateBacklog(
      backlog([OK_ROW.replace("| Fixa det. |", "| Extra | Fixa det. |")]),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("exactly six columns");
  });

  it("requires the canonical six-column header", () => {
    const body = backlog([OK_ROW]).replace("Bevis på `master`", "Källa");
    const failures = validateBacklog(body);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("header must be exactly six columns");
  });

  it("rejects a legacy M# source tag as master evidence", () => {
    const failures = validateBacklog(
      backlog([OK_ROW.replace("`src/lib/example.ts:12` visar felet.", "M#17")]),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("needs real master evidence");
  });

  it("rejects prose without a verifiable master anchor", () => {
    const failures = validateBacklog(
      backlog([OK_ROW.replace("`src/lib/example.ts:12` visar felet.", "En agent såg detta")]),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("needs real master evidence");
  });

  it("requires the Aktiv kö section exactly once", () => {
    const failures = validateBacklog(`${backlog([OK_ROW])}\n## Aktiv kö\n`);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('expected exactly one "## Aktiv kö" section, found 2');
  });

  it("accepts a backlog whose only section is Aktiv kö (owner decision 2026-12-12)", () => {
    const onlyActive = [
      "# Bug-backlog (konsoliderad)",
      "",
      "Nästa lediga ID är `SM-002`.",
      "",
      "## Aktiv kö",
      "",
      "| Klar | Status | Prio | Fynd | Bevis på `master` | Nästa steg |",
      "| --- | --- | --- | --- | --- | --- |",
      OK_ROW,
      "",
    ].join("\n");
    expect(validateBacklog(onlyActive)).toEqual([]);
  });

  it("still catches stale raw-backlog markers", () => {
    const failures = validateBacklog(`${backlog([OK_ROW])}\n## Huvudtabell\n`);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("stale raw backlog marker");
  });
});
