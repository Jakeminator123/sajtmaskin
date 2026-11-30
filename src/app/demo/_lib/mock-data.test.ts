import { describe, expect, it } from "vitest";
import {
  FIRST_BUILD_STEPS,
  FOLLOW_UP_STEPS,
  SECTION_LABELS,
  applyFollowUp,
  createInitialVersion,
  describeExampleSiteSelection,
  visibleSections,
} from "./mock-data";

describe("builder-lab mock-data", () => {
  it("väljer typ, namn och stad ur första prompten", () => {
    const version = createInitialVersion(
      "En stilren sajt för min frisörsalong i Malmö som heter Studio Lugn.",
      "auto",
    );
    expect(version.content.kind).toBe("salon");
    expect(version.content.brand).toBe("Studio Lugn");
    expect(version.content.city).toBe("Malmö");
    expect(version.theme).toBe("slate");
  });

  it("läser inte «eko» inuti andra ord som en grön palett", () => {
    const version = createInitialVersion(
      "Ett kafé som heter Kaffekoppen. Varm och mysig känsla.",
      "auto",
    );
    expect(version.theme).toBe("amber");
  });

  it("lägger till bokning som en ny version med rätt ändrade sektioner", () => {
    const v1 = createInitialVersion("Ett kafé i Göteborg som heter Kaffekoppen", "auto");
    const v2 = applyFollowUp(v1, "Lägg till bokning", null);
    expect(v2.number).toBe(2);
    expect(v2.content.booking).toBe(true);
    expect(v2.changed).toEqual(["booking"]);
    expect(visibleSections(v2.content)).toContain("booking");
    expect(v1.content.booking).toBe(false);
  });

  it("riktad ändring utan nyckelord rör bara den valda sektionen", () => {
    const v1 = createInitialVersion("Ett kafé", "auto");
    const v2 = applyFollowUp(v1, "Gör den lite bättre", "about");
    expect(v2.changed).toEqual(["about"]);
    expect(v2.content.about.text).not.toBe(v1.content.about.text);
  });

  it("markerar Kaffekoppen som demots standard vid en prompt utan branschsignal", () => {
    for (const prompt of ["ugyi", "Bygg en snygg sajt"]) {
      const version = createInitialVersion(prompt, "auto");
      expect(version.content.brand).toBe("Kaffekoppen");
      expect(version.exampleSiteSelection).toEqual({ kind: "cafe", source: "default", signal: null });
      expect(describeExampleSiteSelection(version.exampleSiteSelection)).toBe("Demots standardexempel.");
    }
  });

  it("behåller verklig matchsignal genom uppföljningar och skiljer den från öppningssajten", () => {
    const prompt = "En hemsida för ett litet kafé";
    const matched = createInitialVersion(prompt, "auto", 0);
    expect(matched.exampleSiteSelection).toEqual({ kind: "cafe", source: "keyword", signal: "kafé" });
    expect(describeExampleSiteSelection(matched.exampleSiteSelection)).toBe("Matchade ”kafé” i prompten.");
    expect(applyFollowUp(matched, "Lägg till bokning", null).exampleSiteSelection)
      .toEqual(matched.exampleSiteSelection);
    expect(createInitialVersion(prompt, "auto", 0, "default").exampleSiteSelection.source)
      .toBe("default");
  });

  it("bygger tidslinjens texter från de sektioner som faktiskt visas", () => {
    const v1 = createInitialVersion("En hemsida för ett snickeriföretag", "auto");
    expect(v1.exampleSiteSelection).toMatchObject({ kind: "craft", signal: "snickeriföretag" });
    expect(v1.changed).toEqual(visibleSections(v1.content));

    const v2 = applyFollowUp(v1, "Lägg till bokning", null);
    for (const version of [v1, v2]) {
      const sections = visibleSections(version.content);
      const details = Object.fromEntries(FIRST_BUILD_STEPS.map(({ id, detail }) => [id, detail(version)]));
      expect(details.plan).toBe("En startsida med " + sections.length + " sektioner");
      expect(details.build).toBe(sections.map((id) => SECTION_LABELS[id]).join(", "));
      expect(details.verify).toBe("Lokalt utkast med " + sections.length + " sektioner");
    }
    expect(FOLLOW_UP_STEPS.find(({ id }) => id === "verify")?.detail(v2)).toBe("Lokalt utkast · v2");
  });
});
