import { describe, expect, it } from "vitest";
import type { BuildSpec } from "../build-spec";
import { selectDossiersForRequest } from "../dossiers/select";
import { renderF2ContractBlock } from "../system-prompt/sections/session-contracts";
import {
  filterDossierCapabilitiesForPrompt,
  filterDossierCapabilitiesForPromptWithMutes,
} from "./capability-prompt-filter";

const f2 = { stage: "design" } as BuildSpec;
const f3 = { stage: "integrations" } as BuildSpec;

const MAILCHIMP_PROMPT =
  "koppla på nyhetsbrev via Mailchimp och lägg till en /personal-sida";

describe("filterDossierCapabilitiesForPromptWithMutes", () => {
  it("mutes a named integration in the design stage and reports it as deferred", () => {
    const result = filterDossierCapabilitiesForPromptWithMutes({
      capabilities: ["newsletter-subscribe", "contact-form"],
      prompt: MAILCHIMP_PROMPT,
      stage: f2.stage,
    });

    expect(result.capabilities).not.toContain("newsletter-subscribe");
    expect(result.mutedCapabilities).toContain("newsletter-subscribe");
    expect(result.mutedCapabilities).toContain("contact-form");
  });

  it("keeps the capability and reports nothing deferred in the integrations stage", () => {
    const result = filterDossierCapabilitiesForPromptWithMutes({
      capabilities: ["newsletter-subscribe"],
      prompt: MAILCHIMP_PROMPT,
      stage: f3.stage,
    });

    expect(result.capabilities).toContain("newsletter-subscribe");
    expect(result.mutedCapabilities).toEqual([]);
  });

  it("does not report prompt-gated capabilities (never asked for) as deferred", () => {
    const result = filterDossierCapabilitiesForPromptWithMutes({
      capabilities: ["carousel"],
      prompt: "gör rubriken större",
      stage: f2.stage,
    });

    expect(result.capabilities).not.toContain("carousel");
    expect(result.mutedCapabilities).toEqual([]);
  });

  it("keeps the legacy single-list export in sync with the filtered set", () => {
    const params = {
      capabilities: ["newsletter-subscribe", "contact-form"],
      prompt: MAILCHIMP_PROMPT,
      stage: f2.stage,
    };

    expect(filterDossierCapabilitiesForPrompt(params)).toEqual(
      filterDossierCapabilitiesForPromptWithMutes(params).capabilities,
    );
  });
});

describe("F2 prompt naming Mailchimp", () => {
  it("selects no dossier that would deliver a file under app/api/", () => {
    const filtered = filterDossierCapabilitiesForPromptWithMutes({
      capabilities: ["newsletter-subscribe"],
      prompt: MAILCHIMP_PROMPT,
      stage: f2.stage,
    });

    const selection = selectDossiersForRequest({
      requestedCapabilities: filtered.capabilities,
      promptText: MAILCHIMP_PROMPT,
    });

    const apiFiles = selection.selected.flatMap((selected) =>
      (selected.entry.files ?? [])
        .map((file) => file.path.replace(/^components\/api\//, "app/api/"))
        .filter((path) => path.startsWith("app/api/")),
    );
    expect(apiFiles).toEqual([]);
    expect(selection.selected.map((selected) => selected.entry.id)).not.toContain(
      "mailchimp-newsletter",
    );
  });

  it("tells the model to render the surface without a route or an SDK import", () => {
    const block = renderF2ContractBlock(f2, ["newsletter-subscribe"]).join("\n");

    expect(block).toContain("newsletter-subscribe");
    expect(block).toContain("app/api/**");
    expect(block).toMatch(/Do NOT import its SDK/);
  });

  it("renders no deferred-integration section when nothing was muted", () => {
    const block = renderF2ContractBlock(f2, []).join("\n");

    expect(block).not.toContain("Deferred integrations");
  });
});

describe("carousel word gate", () => {
  it.each([
    "Besökarna ska kunna bläddra mellan bilderna",
    "Rullande bilder från våra projekt på startsidan",
    "Ett bildspel med kundcase",
    "Lägg karusellen överst",
  ])("keeps carousel for %s", (prompt) => {
    expect(filterDossierCapabilitiesForPrompt({ capabilities: ["carousel"], prompt, stage: f2.stage }))
      .toContain("carousel");
  });

  it("drops a suggested carousel for a plain heading edit", () => {
    expect(filterDossierCapabilitiesForPrompt({ capabilities: ["carousel"], prompt: "Bläddra inte i menyn, gör rubriken större", stage: f2.stage }))
      .toEqual([]);
  });
});

describe("B6: the planner owns the carousel and 3D gate", () => {
  const planned = { plannerOwnsIntent: true, stage: f2.stage } as const;

  it("drops a topic-word scene the planner did not choose", () => {
    expect(filterDossierCapabilitiesForPrompt({
      ...planned, capabilities: ["visual-3d", "physics-3d"], prompt: "Sajt för vår butik med 3D-skrivare",
    })).toEqual([]);
  });

  it("drops a carousel the planner did not choose even when the word is in the prompt", () => {
    expect(filterDossierCapabilitiesForPromptWithMutes({
      ...planned, capabilities: ["carousel"], prompt: "Behåll karusellen som den är, gör rubriken större",
    }).capabilities).toEqual([]);
  });

  it("keeps the planner's own choice and a capability the version already carries", () => {
    expect(filterDossierCapabilitiesForPromptWithMutes({
      ...planned, capabilities: ["visual-3d", "carousel"], explicitCapabilities: ["visual-3d"],
      presentCapabilities: ["carousel"], prompt: "Gör rubriken större",
    }).capabilities).toEqual(["visual-3d", "carousel"]);
  });

  it("keeps the literal word as the gate without an interpretation", () => {
    expect(filterDossierCapabilitiesForPrompt({
      capabilities: ["visual-3d", "carousel"], prompt: "En 3D-scen och en bildkarusell", stage: f2.stage,
    })).toEqual(["visual-3d", "carousel"]);
  });
});
