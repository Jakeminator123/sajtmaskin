import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { getAllDossiers } from "@/lib/gen/dossiers/registry";

import {
    DOSSIER_GROUPS,
    DOSSIER_GROUP_ORDER,
    resolveDossierGroup,
} from "./dossier-groups";

interface CapabilityMapFile {
  capabilities?: Record<string, unknown>;
  groups?: Record<string, { label?: string; capabilities?: string[] }>;
}

function readCapabilityMap(): CapabilityMapFile {
  const path = join(process.cwd(), "data", "dossiers", "_index", "capability-map.json");
  return JSON.parse(readFileSync(path, "utf8")) as CapabilityMapFile;
}

function readCapabilityMapCapabilities(): string[] {
  return Object.keys(readCapabilityMap().capabilities ?? {});
}

/**
 * Capabilities that ACTUALLY exist on disk, read through the same registry
 * runtime uses. The guarantee-tests below deliberately do NOT read
 * `capability-map.json` for this: CI keeps that generated Backoffice/tooling
 * projection fresh, but the manifests remain the runtime owner. Deriving from
 * the manifests keeps the executable group guarantee non-load-bearing on the
 * projection.
 */
function liveCapabilities(): string[] {
  return [...new Set(getAllDossiers().map((entry) => entry.capability))].sort();
}

describe("resolveDossierGroup", () => {
  it("assigns every capability present in the dossier pool to a real (non-Övrigt) group", () => {
    const capabilities = liveCapabilities();
    expect(capabilities.length).toBeGreaterThan(0);
    const unassigned = capabilities.filter(
      (capability) => resolveDossierGroup(capability).id === "other",
    );
    expect(unassigned).toEqual([]);
  });

  it("falls back to 'Övrigt' for an unknown capability", () => {
    const group = resolveDossierGroup("some-capability-that-does-not-exist");
    expect(group.id).toBe("other");
    expect(group.label).toBe("Övrigt");
  });

  it("is case-insensitive and tolerates empty/nullish input", () => {
    expect(resolveDossierGroup("PAYMENTS").id).toBe("commerce");
    expect(resolveDossierGroup("  database  ").id).toBe("data-content");
    expect(resolveDossierGroup("").id).toBe("other");
    expect(resolveDossierGroup(null).id).toBe("other");
    expect(resolveDossierGroup(undefined).id).toBe("other");
  });

  it("matches the documented capability→group table exactly (docs/contracts/dossier-system.md)", () => {
    // Full canonical mapping — one entry per capability in the docs table.
    // A capability landing in the wrong bucket (not just "Övrigt") must fail.
    const expectedGroupByCapability: Record<string, string> = {
      database: "data-content",
      // cms left the table 2026-09-02 with the parked sanity-cms dossier.
      auth: "auth",
      // subscriptions left the table 2026-08-06 (etapp 2) with the parked
      // paddle-billing dossier — commerce holds one-off payments only.
      payments: "commerce",
      "contact-form": "contact",
      "newsletter-subscribe": "contact",
      booking: "contact",
      "ai-chat": "ai",
      "reading-progress": "data-content",
      "content-comparison": "data-content",
      "playable-piano": "interactive",
      "site-search": "search-maps",
      "map-display": "search-maps",
      "command-palette": "search-maps",
      "gallery-lightbox": "media",
      "video-embed": "media",
      carousel: "media",
      "media-storage": "media",
      "visual-3d": "interactive",
      "physics-3d": "interactive",
      "interactive-game": "interactive",
      "dashboard-charts": "interactive",
      "scroll-story": "interactive",
      "physics-2d": "interactive",
      "spatial-canvas": "interactive",
      // realtime / error-tracking / image-generation left the table
      // 2026-08-06 with their parked sole-provider dossiers.
      "record-csv-export": "data-content",
      "password-requirements": "auth",
      "product-comparison": "commerce",
      "local-text-draft": "data-content",
      "theme-toggle": "interactive",
      motion: "interactive",
      "data-table": "data-content",
      "markdown-content": "data-content",
      "before-after-slider": "media",
      "qr-code": "contact",
      "animated-logo": "interactive",
      "cookie-consent": "ops",
      analytics: "ops",
    };

    for (const [capability, expectedGroupId] of Object.entries(expectedGroupByCapability)) {
      expect({ capability, group: resolveDossierGroup(capability).id }).toEqual({
        capability,
        group: expectedGroupId,
      });
    }

    // Every capability in the LIVE pool must be covered by the canonical table
    // above — a NEW dossier whose capability has no decided bucket fails here
    // instead of silently landing in "Övrigt" in the builder.
    const mapped = new Set(Object.keys(expectedGroupByCapability));
    const uncovered = liveCapabilities().filter((cap) => !mapped.has(cap));
    expect(uncovered).toEqual([]);
  });

  it("uses the documented Swedish labels", () => {
    expect(resolveDossierGroup("database").label).toBe("Data & innehåll");
    expect(resolveDossierGroup("auth").label).toBe("Inloggning & konton");
    expect(resolveDossierGroup("payments").label).toBe("Betalning & handel");
    expect(resolveDossierGroup("contact-form").label).toBe("Kontakt & utskick");
    expect(resolveDossierGroup("ai-chat").label).toBe("AI");
    expect(resolveDossierGroup("site-search").label).toBe("Sök & karta");
    expect(resolveDossierGroup("carousel").label).toBe("Media & galleri");
    expect(resolveDossierGroup("visual-3d").label).toBe("Interaktivt & 3D");
    expect(resolveDossierGroup("analytics").label).toBe("Drift & mätning");
  });

  it("has 10 groups in the documented order", () => {
    expect(DOSSIER_GROUP_ORDER.map((group) => group.id)).toEqual([
      "data-content",
      "auth",
      "commerce",
      "contact",
      "ai",
      "search-maps",
      "media",
      "interactive",
      "ops",
      "other",
    ]);
  });

  it("every mapped group id is present in the render order", () => {
    const orderIds = new Set(DOSSIER_GROUP_ORDER.map((group) => group.id));
    for (const group of Object.values(DOSSIER_GROUPS)) {
      expect(orderIds.has(group.id)).toBe(true);
    }
  });

  it("the committed capability-map `groups` view matches this canonical map (drift-guard)", () => {
    // Guards the generated view backoffice reads: labels, group order and
    // per-capability placement must equal what resolveDossierGroup computes.
    // Fails when dossier-groups.ts changes without `dossiers:capability-map:write`.
    const map = readCapabilityMap();
    expect(map.groups, "groups view missing — run npm run dossiers:capability-map:write").toBeTruthy();
    const groups = map.groups ?? {};

    expect(Object.keys(groups)).toEqual(DOSSIER_GROUP_ORDER.map((group) => group.id));
    for (const group of DOSSIER_GROUP_ORDER) {
      expect(groups[group.id]?.label).toBe(group.label);
    }
    for (const [groupId, info] of Object.entries(groups)) {
      for (const capability of info.capabilities ?? []) {
        expect({ capability, group: resolveDossierGroup(capability).id }).toEqual({
          capability,
          group: groupId,
        });
      }
    }
    const listed = Object.values(groups).flatMap((info) => info.capabilities ?? []);
    expect([...listed].sort()).toEqual(readCapabilityMapCapabilities().sort());
  });
});
