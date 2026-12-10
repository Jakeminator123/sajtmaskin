import { describe, expect, it } from "vitest";
import {
  MAX_AUDIT_HANDOFF_JSON_CHARS,
  auditHandoffPayloadSchema,
  buildAuditBriefContext,
  buildAuditCodegenPrompt,
  buildAuditDisplayPrompt,
  deriveAuditInitHints,
  extractAuditHandoffPayload,
  extractPublicAnalysHandoffPayload,
  publicAuditHandoffView,
} from "./audit-handoff";
import type { AuditResult } from "@/types/audit";
import type { PublicAnalysReport } from "@/lib/audit/public-report";

function sampleResult(): AuditResult {
  return {
    audit_type: "website_audit",
    company: "Granit & Co",
    domain: "granit.se",
    cost: { tokens: 1, sek: 0, usd: 0 },
    audit_scores: { seo: 62, ux: 71 },
    issues: ["Svag CTA", "Ingen kontaktsektion"],
    improvements: [{ item: "Tydligare hero-CTA", impact: "high", effort: "low", why: "Konvertering" }],
    site_content: {
      company_name: "Granit & Co",
      tagline: "Sten för offentliga rum",
      description: "Vi levererar granit och natursten till kommuner.",
      industry: "Bygg",
      location: "Kalmar",
      services: ["Granitleverans", "Bokning av konsultation"],
      unique_selling_points: ["Lokal sten"],
      sections: [
        { name: "Hero", content: "Granit som håller i generationer.", type: "hero" },
        { name: "Kontakt", content: "Skicka ett formulär så hör vi av oss.", type: "contact" },
        { name: "Galleri", content: "Se våra projekt.", type: "portfolio" },
      ],
      contact: { address: "Storgatan 1, Kalmar" },
    },
    color_theme: {
      primary_color: "#4b5563",
      secondary_color: "#1f2937",
      accent_color: "#d97706",
      background_color: "#f8fafc",
      text_color: "#111827",
      theme_type: "light",
      style_description: "Kal, modern, professionell",
      design_style: "corporate",
    },
    design_direction: {
      style: "Corporate och tydlig",
      color_psychology: "Trygg och varm accent",
      ui_patterns: ["Sticky header"],
      accessibility_level: "WCAG AA",
    },
    content_strategy: {
      key_pages: ["Startsida", "Tjänster", "Kontakt"],
    },
    template_data: {
      generation_prompt: "Bygg en modern sajt för Granit & Co med originalcopy.",
      must_have_sections: ["hero", "services", "contact"],
      style_notes: "Ljus bas, varm CTA",
      improvements_to_apply: ["Starkare CTA"],
    },
    scrape_summary: {
      sampled_urls: ["https://granit.se"],
      pages_sampled: 1,
      aggregated_word_count: 200,
      headings_count: 4,
      images_count: 3,
      images: [
        { url: "https://granit.se/hero.jpg", alt: "Fasad", kind: "content" },
        { url: "https://granit.se/logo.png", alt: "Logo", kind: "logo" },
      ],
      response_time_ms: 120,
      is_js_rendered: false,
    },
  };
}

describe("auditHandoffPayloadSchema", () => {
  it("accepts the structured audit subset and rejects unknown top-level keys", () => {
    const payload = extractAuditHandoffPayload(sampleResult(), "https://granit.se");
    expect(payload.company).toBe("Granit & Co");
    expect(payload.source_images).toHaveLength(2);
    expect(auditHandoffPayloadSchema.safeParse({ ...payload, extra: true }).success).toBe(false);
  });

  it("rejects an oversized structured handoff", () => {
    expect(
      auditHandoffPayloadSchema.safeParse({
        company: "x".repeat(MAX_AUDIT_HANDOFF_JSON_CHARS + 1),
      }).success,
    ).toBe(false);
  });
});

describe("buildAuditCodegenPrompt", () => {
  it("uses generation_prompt and original section text instead of a score dump", () => {
    const payload = extractAuditHandoffPayload(sampleResult(), "https://granit.se");
    const prompt = buildAuditCodegenPrompt(payload);
    expect(prompt).toContain("Bygg en modern sajt för Granit & Co med originalcopy.");
    expect(prompt).toContain("Granit som håller i generationer.");
    expect(prompt).not.toContain("=== BYGG NY SAJT BASERAD PÅ AUDIT ===");
  });
});

describe("deriveAuditInitHints", () => {
  it("derives colors, mode, pages and capability seeds", () => {
    const hints = deriveAuditInitHints(extractAuditHandoffPayload(sampleResult()));
    expect(hints.themeColors).toEqual({
      primary: "#4b5563",
      secondary: "#1f2937",
      accent: "#d97706",
    });
    expect(hints.colorModeHint).toBe("light");
    expect(hints.pageCountHint).toBe(3);
    expect(hints.requestedCapabilities).toEqual(
      expect.arrayContaining(["contact-form", "gallery-lightbox", "booking"]),
    );
    // The sample has an address but no map wording.
    expect(hints.requestedCapabilities).not.toContain("map-display");
  });

  it("ägarbeslut 2026-12-08: an address alone seeds no map, and its street name is not read as wording", () => {
    const withAddress = (address: string, sectionContent = "Välkommen till oss.") => {
      const result = sampleResult();
      result.site_content!.description = "Vi levererar natursten.";
      result.site_content!.services = ["Stenleverans"];
      result.site_content!.sections = [{ name: "Om oss", content: sectionContent, type: "about" }];
      result.site_content!.contact = { address };
      result.content_strategy!.key_pages = ["Startsida", "Om oss"];
      result.template_data!.must_have_sections = ["hero", "about"];
      return deriveAuditInitHints(extractAuditHandoffPayload(result)).requestedCapabilities;
    };

    expect(withAddress("Storgatan 1, Kalmar")).toEqual([]);
    expect(withAddress("Kartvägen 2, Mapleby")).not.toContain("map-display");
    expect(withAddress("Bokagatan 3, Kalmar")).not.toContain("booking");
    // Map wording in the analysed site still seeds the map.
    expect(withAddress("Storgatan 1, Kalmar", "Hitta hit med vår karta.")).toContain("map-display");
  });

  it.each([
    ["Se kartan längre ner.", "map-display"],
    ["Våra kartor visar varje butik.", "map-display"],
    ["Kartorna uppdateras varje vår.", "map-display"],
    ["Bokningen bekräftas per mejl.", "booking"],
    ["Bokningar tas emot dygnet runt.", "booking"],
    ["Bokningarna syns i kalendern.", "booking"],
    ["Galleriet visar våra projekt.", "gallery-lightbox"],
    ["Två gallerier med äldre arbeten.", "gallery-lightbox"],
    ["Bilderna öppnas i lightboxen.", "gallery-lightbox"],
    // The last part of a Swedish compound is its head word.
    ["Boka bord hos oss.", "booking"],
    ["Boka tid hos oss.", "booking"],
    ["Bordsbokning sker dygnet runt.", "booking"],
    ["Tidsbokning i appen.", "booking"],
    ["Onlinebokning finns.", "booking"],
    ["En vägkarta visar vägen.", "map-display"],
    ["Ett bildgalleri från bröllopet.", "gallery-lightbox"],
    ["Fotogalleriet visar våra projekt.", "gallery-lightbox"],
    // The joint form "boknings-" only occurs in words about booking.
    ["Vi har ett bokningssystem.", "booking"],
    ["Fyll i bokningsformulär nedan.", "booking"],
    ["Se lediga tider i bokningskalender.", "booking"],
    ["Vårt tidsbokningssystem är öppet.", "booking"],
    ["Bokningssystemet öppnar i vår.", "booking"],
    // ORDTRUBB2: genitive -s on the Swedish noun forms.
    ["Bokningens tid visas i mejlet.", "booking"],
    ["Alla bokningarnas tider syns här.", "booking"],
    ["Kartans markörer visar butikerna.", "map-display"],
    ["Galleriets bilder är nya.", "gallery-lightbox"],
    // ORDTRUBB2: present and passive verb forms, and Bokadirekt.
    ["Du bokar tid direkt här.", "booking"],
    ["Tider bokas online.", "booking"],
    ["Kunden avbokar via länken.", "booking"],
    ["Du ombokar enkelt.", "booking"],
    ["Vi finns på Bokadirekt.", "booking"],
  ] as const)("ORDTRUBB: the inflected form in %s still seeds %s", (content, id) => {
    const result = sampleResult();
    result.site_content!.description = "Vi säljer böcker.";
    result.site_content!.services = ["Bokförsäljning"];
    result.site_content!.sections = [{ name: "Om oss", content, type: "about" }];
    result.content_strategy!.key_pages = ["Startsida", "Om oss"];
    result.template_data!.must_have_sections = ["hero", "about"];
    expect(deriveAuditInitHints(extractAuditHandoffPayload(result)).requestedCapabilities).toEqual([id]);
  });

  it.each([
    "Sajten saknar sitemap.",
    "Vår roadmap för nästa år.",
    "Vi är en bokaffär i centrum.",
    "Vi driver en bokhandel.",
    "Vi hjälper till med bokföring.",
    "Vi gör bokslut åt småföretag.",
    "Vi säljer kartong och emballage.",
    "Kunden bokade förra året.",
    "Butiken ligger i gallerian.",
    "Vår gallerist visar konsten.",
    "Vi gör kartläggning av rutiner.",
    "Varje bokstav är handmålad.",
    "Spara sidan som bokmärke.",
    "Kunden har bokat sin plats.",
  ])("ORDTRUBB: a keyword only as the first part of a word, or an excepted English map word, seeds nothing in %s", (content) => {
    const result = sampleResult();
    result.site_content!.description = "Vi säljer böcker.";
    result.site_content!.services = ["Bokförsäljning"];
    result.site_content!.sections = [{ name: "Om oss", content, type: "about" }];
    result.content_strategy!.key_pages = ["Startsida", "Om oss"];
    result.template_data!.must_have_sections = ["hero", "about"];
    expect(deriveAuditInitHints(extractAuditHandoffPayload(result)).requestedCapabilities).toEqual([]);
  });

  it("ORDTRUBB: a word must end with the keyword, so sitemap and bokaffär seed nothing", () => {
    const withSection = (content: string) => {
      const result = sampleResult();
      result.site_content!.description = "Vi säljer böcker.";
      result.site_content!.services = ["Bokförsäljning"];
      result.site_content!.sections = [{ name: "Om oss", content, type: "about" }];
      result.content_strategy!.key_pages = ["Startsida", "Om oss"];
      result.template_data!.must_have_sections = ["hero", "about"];
      return deriveAuditInitHints(extractAuditHandoffPayload(result)).requestedCapabilities;
    };

    expect(withSection("Sajten saknar sitemap.xml och en tydlig sitemap.")).not.toContain("map-display");
    expect(withSection("Vi är en bokaffär i centrum.")).not.toContain("booking");
    expect(withSection("Kunden bokade förra året.")).not.toContain("booking");
    expect(withSection("Vår roadmap för nästa år.")).not.toContain("map-display");
    expect(withSection("Kunden har bokat sin plats.")).not.toContain("booking");
    expect(withSection("Vi säljer kartong och emballage.")).not.toContain("map-display");
    expect(withSection("Boka tid hos oss.")).toContain("booking");
    expect(withSection("Se vägen på Google Maps.")).toContain("map-display");
    expect(withSection("Bokningen sker via Cal.com.")).toContain("booking");
    expect(withSection("Se vårt galleri.")).toContain("gallery-lightbox");
  });

  it("H05: seeds contact-form only from form wording, not from a contact section or 'kontakt'", () => {
    const withSection = (content: string) => {
      const result = sampleResult();
      result.site_content!.sections = [{ name: "Kontakt", content, type: "contact" }];
      result.template_data!.must_have_sections = ["hero", "contact"];
      return deriveAuditInitHints(extractAuditHandoffPayload(result)).requestedCapabilities;
    };

    expect(withSection("Kontakta oss på 08-123 45 67. Mer information om priser.")).not.toContain(
      "contact-form",
    );
    expect(withSection("Fyll i vårt kontaktformulär så ringer vi upp.")).toContain("contact-form");
    expect(withSection("Begär en offert via formuläret.")).toContain("contact-form");
  });
});

describe("buildAuditBriefContext", () => {
  it("exposes brand, palette and seeded capabilities", () => {
    const context = buildAuditBriefContext(extractAuditHandoffPayload(sampleResult()));
    expect(context).toContain("Granit & Co");
    expect(context).toContain("#4b5563");
    expect(context).toContain("contact-form");
  });

  it("seeds no capability ids on auditCapabilities = interpretation, and keeps the facts", () => {
    const context = buildAuditBriefContext(extractAuditHandoffPayload(sampleResult()), { seedCapabilities: false });
    expect(context).toContain("Granit & Co");
    expect(context).not.toContain("Seed requestedCapabilities");
  });
});

describe("publicAuditHandoffView", () => {
  it("exposes only payloadKind and domain, never the payload body", () => {
    const payload = extractAuditHandoffPayload(sampleResult());
    const view = publicAuditHandoffView("audit", payload);
    expect(view).toEqual({ payloadKind: "audit", domain: "granit.se" });
    expect(JSON.stringify(view)).not.toContain("generation_prompt");
  });

  it("does not treat a parsable payload as audit unless source is audit", () => {
    const payload = extractAuditHandoffPayload(sampleResult());
    expect(publicAuditHandoffView("kostnadsfri", payload)).toEqual({
      payloadKind: null,
      domain: null,
    });
  });
});

describe("buildAuditDisplayPrompt", () => {
  it("stays a short human line", () => {
    expect(buildAuditDisplayPrompt(extractAuditHandoffPayload(sampleResult()))).toBe(
      "Bygg en förbättrad sajt för granit.se",
    );
  });
});

describe("extractPublicAnalysHandoffPayload", () => {
  it("maps only the public projection into the audit handoff allowlist", () => {
    const report = {
      company: "Publika AB",
      domain: "publika.se",
      audit_scores: { seo: 71, ux: 64, private_score: 99 },
      issues: ["Svag CTA"],
      improvements: [
        {
          item: "Tydligare CTA",
          impact: "high",
          effort: "low",
          category: "Marketing",
          why: "Konvertering",
          how: "Flytta knappen ovanför vikningen",
          cost: { usd: 99 },
          template_data: { generation_prompt: "privat" },
          internals: { traceId: "secret" },
        },
      ],
      seo: {
        foundation: "Beskriv tjänsten tydligare",
        key_pages: ["Tjänster", "Kontakt"],
        conversion_paths: ["Hero till offert"],
      },
      site_content: { company_name: "ska inte med" },
      cost: { usd: 99 },
      template_data: { generation_prompt: "hemlig" },
    } as unknown as PublicAnalysReport;

    const payload = extractPublicAnalysHandoffPayload(report, "https://publika.se");

    expect(payload).toEqual({
      domain: "publika.se",
      url: "https://publika.se",
      company: "Publika AB",
      content_strategy: {
        key_pages: ["Tjänster", "Kontakt"],
        seo_foundation: "Beskriv tjänsten tydligare",
        conversion_paths: ["Hero till offert"],
      },
      audit_scores: { seo: 71, ux: 64 },
      issues: ["Svag CTA"],
      improvements: [
        {
          item: "Tydligare CTA",
          impact: "high",
          effort: "low",
          category: "Marketing",
          why: "Konvertering",
          how: "Flytta knappen ovanför vikningen",
        },
      ],
    });
    expect(JSON.stringify(payload)).not.toContain("site_content");
    expect(JSON.stringify(payload)).not.toContain("hemlig");
    expect(JSON.stringify(payload)).not.toContain("99");
    expect(JSON.stringify(payload)).not.toContain("private_score");
    expect(JSON.stringify(payload)).not.toContain("template_data");
    expect(JSON.stringify(payload)).not.toContain("internals");
  });
});
