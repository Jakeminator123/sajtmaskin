// @vitest-environment node
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALINA_PLAN_KEYS } from "../kostnadsfri/alina-plan";
import { ALINA_STYLES } from "../kostnadsfri/alina-style";
import { KOSTNADSFRI_STEP_EVENTS } from "../kostnadsfri/analytics-paths";
import { prepareThemedQuickSite } from "../kostnadsfri/quick-site-themed";
import { QUICK_THEME_IDS, QUICK_THEMES } from "../kostnadsfri/quick-themes/registry";
import {
  ALINA_PATH_STEP_EVENT_STEP,
  alinaPathHref,
  alinaPathLinkedFiles,
  alinaPathSampleProfile,
  buildAlinaPathSheet,
  readAlinaPathQuery,
  type AlinaPathSheet,
  type AlinaPathStep,
} from "./alina-path";

function step<K extends AlinaPathStep["id"]>(sheet: AlinaPathSheet, id: K): Extract<AlinaPathStep, { id: K }> {
  const found = sheet.steps.find((item) => item.id === id);
  if (!found) throw new Error(`missing step ${id}`);
  return found as Extract<AlinaPathStep, { id: K }>;
}

function fromHref(href: string) {
  return readAlinaPathQuery(Object.fromEntries(new URL(href, "https://atlas.example").searchParams));
}

/** Org number shapes (556000-0000, 5560000000), e-mail and web addresses. */
const NOT_PUBLIC = /\d{6}-?\d{4}|@|http/i;

describe("Alinas väg till byggaren", () => {
  it("builds the default sample: carpentry, Alina's suggested action and the draft's look", () => {
    const sheet = buildAlinaPathSheet();
    expect(sheet.choice).toEqual({ theme: "bygg", action: "offert" });
    expect(sheet.steps.map((item) => [item.number, item.id])).toEqual([
      [1, "mejl"], [2, "forslag"], [3, "bygg"], [4, "prompt"], [5, "forsta-bygget"], [6, "rad"], [7, "tratt"], [8, "efter"],
    ]);
    // Only the steps that need the database or an account are described rather than computed.
    expect(sheet.steps.filter((item) => !item.computed).map((item) => item.id)).toEqual(["mejl", "efter"]);
    for (const item of sheet.steps) expect(item.computed || Boolean(item.limit)).toBe(true);

    const proposal = step(sheet, "forslag");
    const action = proposal.questions.find((question) => question.id === "action")!;
    expect(action.suggestedChoiceId).toBe("offert");
    expect(action.chosenId).toBe("offert");
    expect(proposal.styles.find((item) => item.selected)?.label).toBe("Som utkastet");
    expect(proposal.planKey).toBe("bygg");

    const payload = JSON.parse(step(sheet, "bygg").payload);
    expect(payload.kind).toBe("builder");
    expect(payload.start.style).toBeUndefined();
    expect(payload.start.sections).toContain("offert");
    expect(step(sheet, "bygg").schemaAccepts).toBe(true);

    expect(step(sheet, "prompt").prompt).toContain("Gör en färdig första version av sajten för Exempelföretaget i Norrtälje AB");
    expect(step(sheet, "forsta-bygget").context).toContain("- Name: «Exempelföretaget i Norrtälje AB»");
    expect(step(sheet, "forsta-bygget").styleChoiceHint).toBeNull();
    expect(step(sheet, "rad").guide.tips[0]?.id).toBe("mal-offert");
  });

  it("keeps every sample draft on its own theme, without a matched variant", () => {
    for (const theme of QUICK_THEME_IDS) {
      const site = prepareThemedQuickSite(alinaPathSampleProfile(theme));
      expect(site?.template, theme).toBe(theme);
      expect(site?.variant, theme).toBeUndefined();
    }
  });

  it("gives every variant a sample the flow itself picks as that variant, with the variant's own heading", () => {
    for (const theme of QUICK_THEME_IDS) {
      for (const variant of QUICK_THEMES[theme].variants ?? []) {
        const key = `${theme}/${variant.id}`;
        const site = prepareThemedQuickSite(alinaPathSampleProfile(theme, variant.id));
        expect(site?.template, key).toBe(theme);
        expect(site?.variant, key).toBe(variant.id);
        // The sheet shows that draft, not the base theme's with a variant id attached.
        const sheet = buildAlinaPathSheet({ theme, variant: variant.id });
        expect(step(sheet, "forsta-bygget").context, key).toContain(site!.heading.replace(/\n/g, " "));
      }
    }
  });

  it("builds every theme and every variant without throwing, with a start the server accepts", () => {
    for (const theme of QUICK_THEME_IDS) {
      for (const variant of [undefined, ...(QUICK_THEMES[theme].variants ?? []).map((item) => item.id)]) {
        const sheet = buildAlinaPathSheet({ theme, variant });
        expect(sheet.choice.theme).toBe(theme);
        expect(sheet.choice.variant).toBe(variant);
        expect(step(sheet, "bygg").schemaAccepts, `${theme}/${variant}`).toBe(true);
        expect(step(sheet, "bygg").server.sections, `${theme}/${variant}`).not.toBeNull();
      }
    }
  });

  it("reads each of Alina's plan keys for its theme or variant", () => {
    for (const key of ALINA_PLAN_KEYS) {
      const [theme, variant] = key.split("/");
      expect(step(buildAlinaPathSheet({ theme, variant }), "forslag").planKey).toBe(key);
    }
    expect(step(buildAlinaPathSheet({ theme: "original" }), "forslag").planKey).toBe("allmän plan");
  });

  it("never puts an org number, an e-mail or a web address in the prompt or the build context (D3)", () => {
    for (const theme of QUICK_THEME_IDS) {
      for (const style of [undefined, ...ALINA_STYLES.map((item) => item.id)]) {
        const sheet = buildAlinaPathSheet({ theme, style });
        expect(step(sheet, "prompt").prompt, `${theme} ${style}`).not.toMatch(NOT_PUBLIC);
        expect(step(sheet, "forsta-bygget").context, `${theme} ${style}`).not.toMatch(NOT_PUBLIC);
      }
    }
  });

  it("carries the chosen style to the payload, the message, the context and the design variant", () => {
    const sheet = buildAlinaPathSheet({ theme: "radgivning", action: "ring", style: "editorial" });
    expect(sheet.choice).toEqual({ theme: "radgivning", action: "ring", style: "editorial" });
    expect(JSON.parse(step(sheet, "bygg").payload).start.style).toBe("editorial");
    expect(step(sheet, "bygg").server.style).toBe("editorial");
    expect(step(sheet, "prompt").prompt).toContain("Stil: Redaktionell");
    expect(step(sheet, "forsta-bygget").context).toContain("(shown to them as «Redaktionell»)");
    const build = step(sheet, "forsta-bygget");
    expect(build.styleChoiceHint).toBe("editorial");
    expect(build.styleKeywords.length).toBeGreaterThan(0);
    // A pinned variant leaves no candidates for the brief to choose among.
    if (build.pinned) expect(build.candidates).toEqual([]);
    else expect(build.candidates.length).toBeGreaterThan(0);
  });

  it("falls back to the defaults for invalid query values and reads the first of repeated ones", () => {
    const invalid = readAlinaPathQuery({ tema: "finns-inte", variant: "taxi", atgard: "<script>", stil: "Varm & lokal" });
    expect(buildAlinaPathSheet(invalid).choice).toEqual({ theme: "bygg", action: "offert" });
    // A variant of another theme and an action the theme does not offer fall back too.
    expect(buildAlinaPathSheet({ theme: "mat", variant: "taxi", action: "offert" }).choice).toEqual({ theme: "mat", action: "boka" });
    expect(readAlinaPathQuery({ tema: ["it", "mat"], stil: ["minimal"] })).toEqual({
      theme: "it", variant: undefined, action: undefined, style: "minimal",
    });
  });

  it("links every chip to the choice it names, with the defaults left out", () => {
    expect(alinaPathHref({ theme: "bygg", action: undefined })).toBe("/atlas/alina");
    const sheet = buildAlinaPathSheet({ theme: "transport", variant: "taxi", style: "bold" });
    const groups = [sheet.options.themes, sheet.options.variants, sheet.options.actions, sheet.options.styles];
    for (const options of groups) {
      expect(options.filter((option) => option.selected)).toHaveLength(1);
      for (const option of options) {
        const next = buildAlinaPathSheet(fromHref(option.href));
        const same = [next.options.themes, next.options.variants, next.options.actions, next.options.styles][groups.indexOf(options)];
        expect(same.find((item) => item.id === option.id)?.selected, option.href).toBe(true);
      }
    }
    expect(buildAlinaPathSheet().options.themes.find((option) => option.id === "bygg")?.href).toBe("/atlas/alina");
  });

  it("places every server step row in the flow", () => {
    expect(Object.keys(ALINA_PATH_STEP_EVENT_STEP).sort()).toEqual([...KOSTNADSFRI_STEP_EVENTS].sort());
    const groups = step(buildAlinaPathSheet(), "tratt").groups;
    expect(groups.at(-1)?.events.map((event) => event.path)).toContain("/kostnadsfri/<slug>/byggstart");
    expect(groups.flatMap((group) => group.events).filter((event) => event.timed).map((event) => event.name)).toContain("bygg-klick");
  });

  it("links only files that exist in the repository", () => {
    const files = alinaPathLinkedFiles(buildAlinaPathSheet());
    expect(files.length).toBeGreaterThan(20);
    const missing = files.filter((file) => !existsSync(join(process.cwd(), file)));
    expect(missing).toEqual([]);
    for (const item of buildAlinaPathSheet().steps) {
      expect(item.sources.length, item.id).toBeGreaterThan(0);
      expect(item.tests.length, item.id).toBeGreaterThan(0);
      for (const test of item.tests) expect(test, item.id).toMatch(/\.test\.tsx?$/);
    }
  });
});
