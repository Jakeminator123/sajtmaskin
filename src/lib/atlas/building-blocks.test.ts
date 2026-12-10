import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { buildDossierAcceptanceProject } from "@/lib/gen/dossiers/acceptance-project";
import {
  BUILDING_BLOCK_COMMANDS,
  PROOF_STATE_LABEL,
  buildBuildingBlockAtlas,
  projectShowsBlock,
  resolveBuildingBlockProofs,
} from "./building-blocks";

const ROOT = resolve(__dirname, "../../..");

/** Katalogen på disk, läst utan registret, så att ett block som vyn tappar syns. */
function catalogOnDisk(): Array<{ id: string; kind: "hard" | "soft" }> {
  return (["hard", "soft"] as const).flatMap((kind) =>
    readdirSync(join(ROOT, "data", "dossiers", kind), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          !entry.name.startsWith("_") &&
          existsSync(join(ROOT, "data", "dossiers", kind, entry.name, "manifest.json")),
      )
      .map((entry) => ({ id: entry.name, kind })),
  );
}

const POLICY = { hardMaxAgeDays: 120, softMaxAgeDays: 180, warningWindowDays: 30 };
const HASH = `sha256:${"a".repeat(64)}`;
const evidence = (id: string, date: string, levels: string[]) => ({
  id,
  date,
  commit: "abcdef1",
  contentHash: HASH,
  levels,
  runUrl: "https://github.com/x/y/actions/runs/1",
});

describe("buildBuildingBlockAtlas", () => {
  const atlas = buildBuildingBlockAtlas({ fresh: true });
  const byId = new Map(atlas.blocks.map((block) => [block.id, block]));

  it("visar varje block i katalogen, hårda och mjuka åtskilda som mapparna", () => {
    const onDisk = catalogOnDisk();
    expect(onDisk.length).toBeGreaterThanOrEqual(40);
    // Ett nytt block i data/dossiers som vyn inte tar med fäller den här raden.
    expect(atlas.blocks.map(({ id, kind }) => ({ id, kind })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [...onDisk].sort((a, b) => a.id.localeCompare(b.id)),
    );
    expect(atlas.counts).toMatchObject({
      total: onDisk.length,
      hard: onDisk.filter(({ kind }) => kind === "hard").length,
      soft: onDisk.filter(({ kind }) => kind === "soft").length,
    });
    // Hårda först, så att sidan kan dela listan utan att sortera om.
    const firstSoft = atlas.blocks.findIndex((block) => block.kind === "soft");
    expect(atlas.blocks.slice(firstSoft).every((block) => block.kind === "soft")).toBe(true);
  });

  it("hårda block har leverantör, mjuka har ingen", () => {
    for (const block of atlas.blocks) {
      expect(block.providers.length > 0, block.id).toBe(block.kind === "hard");
    }
  });

  it("ett block utan bevispost visas som «inte bekräftat»", () => {
    const withoutEvidence = atlas.blocks.filter(
      (block) => !existsSync(join(ROOT, "data", "dossiers", "_evidence", `${block.id}.json`)),
    );
    expect(withoutEvidence.length).toBeGreaterThan(0);
    for (const block of withoutEvidence) {
      const manifest = JSON.parse(
        readFileSync(join(ROOT, "data", "dossiers", block.kind, block.id, "manifest.json"), "utf8"),
      ) as { verificationStatus?: string };
      // Utan bevispost: obekräftat, eller ogiltigt om manifestet påstår godkänt.
      expect(block.proof.label, block.id).toBe(
        manifest.verificationStatus === "accepted" ? PROOF_STATE_LABEL.invalid : "Inte bekräftat",
      );
      expect(block.proof.evidence, block.id).toBeNull();
    }
    expect(atlas.counts.unverified).toBe(atlas.blocks.filter((block) => block.proof.state === "unverified").length);
  });

  it("block med samma förmåga utesluter varandra åt båda håll, och ett av dem är standard", () => {
    for (const block of atlas.blocks) {
      for (const other of block.relations.excludes) {
        expect(byId.get(other)?.capability).toBe(block.capability);
        expect(byId.get(other)?.relations.excludes).toContain(block.id);
      }
      if (block.relations.excludes.length) {
        const family = [block, ...block.relations.excludes.map((id) => byId.get(id)!)];
        expect(family.filter((member) => member.selection.isDefault)).toHaveLength(1);
        expect(block.selection.markers).toContain(block.id);
      } else {
        expect(block.selection.markers).toEqual([]);
      }
    }
    expect(byId.get("supabase-auth")?.relations.excludes).toEqual(["clerk-auth"]);
    expect(byId.get("supabase-auth")?.selection.markers).toContain("supabase");
  });

  it("delade filer gäller åt båda håll, och syskon under samma förmåga räknas inte som krock", () => {
    for (const block of atlas.blocks) {
      for (const file of block.relations.sharedFiles) {
        for (const other of file.with) {
          expect(byId.get(other)?.relations.sharedFiles.map(({ output }) => output)).toContain(file.output);
        }
      }
      for (const file of block.relations.conflictingFiles) {
        for (const other of file.with) expect(byId.get(other)?.capability).not.toBe(block.capability);
      }
    }
    // clerk-auth och supabase-auth har var sin middleware.ts men väljs aldrig tillsammans.
    expect(byId.get("clerk-auth")?.relations.conflictingFiles).toEqual([]);
    expect(byId.get("clerk-auth")?.relations.excludes).toContain("supabase-auth");
  });

  it("varje block har en regel eller säger att den saknas, och reglernas texter är ifyllda", () => {
    for (const block of atlas.blocks) {
      for (const rule of block.selection.policy?.rules ?? []) expect(rule.text.length, rule.id).toBeGreaterThan(10);
    }
    expect(byId.get("calcom-booking")?.selection.policy?.requiresExplicitAsk).toBe(true);
  });

  it("CI-raden följer filerna: block utan filer byggs inte, block med filer får provkommandot", () => {
    for (const block of atlas.blocks) {
      const commands = block.commands.map(({ command }) => command).join("\n");
      expect(block.ci.keylessBuild, block.id).toBe(block.files.length > 0);
      if (block.files.length) {
        expect(commands).toContain(`npm run dossiers:acceptance:materialize -- --id=${block.id} --out=`);
      } else {
        expect(block.ci.usedOnPage).toBe(false);
        expect(commands).toContain("npm run dossiers:validate-all");
      }
      expect(block.ci.usedOnPage, block.id).not.toBeNull();
      expect(commands).toContain(`npm run dossiers:check-freshness -- --content-hash ${block.id}`);
      expect(commands.includes("provider-live.yml"), block.id).toBe(block.ci.liveProbe);
    }
    // Monterad på en egen provsida i acceptance-project.ts.
    expect(byId.get("record-csv-export")?.ci.usedOnPage).toBe(true);
  });
});

describe("projectShowsBlock", () => {
  const entry = {
    exposes: [{ name: "Widget", type: "component" as const, import: "@/components/widget" }],
    files: [{ path: "components/widget.tsx", role: "client" as const }],
  };
  it("räknar en sida eller layout som importerar blocket", () => {
    expect(projectShowsBlock([{ path: "app/page.tsx", content: 'import { Widget } from "@/components/widget";' }], entry)).toBe(true);
    expect(projectShowsBlock([{ path: "app/layout.tsx", content: "import { Widget } from '@/components/widget';" }], entry)).toBe(true);
  });
  it("räknar inte blockets egen fil, en vanlig komponent eller ett block utan publika delar", () => {
    expect(projectShowsBlock([{ path: "components/widget.tsx", content: '"@/components/widget"' }], entry)).toBe(false);
    expect(projectShowsBlock([{ path: "components/hero.tsx", content: 'import "@/components/widget";' }], entry)).toBe(false);
    expect(projectShowsBlock([{ path: "app/page.tsx", content: "export default function Page() {}" }], entry)).toBe(false);
    expect(projectShowsBlock([{ path: "app/page.tsx", content: '"@/components/widget"' }], { ...entry, exposes: [] })).toBe(false);
  });
});

describe("resolveBuildingBlockProofs", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const proofs = resolveBuildingBlockProofs({
    policy: POLICY,
    now,
    dossiers: [
      { id: "utan-bevis", class: "soft", lastVerified: "2026-12-01", verificationStatus: "unverified", evidence: null },
      {
        id: "godkand",
        class: "hard",
        lastVerified: "2026-12-09",
        verificationStatus: "accepted",
        evidence: evidence("godkand", "2026-12-09", ["build", "demo", "live"]),
        contentHash: HASH,
      },
      {
        id: "andrad",
        class: "hard",
        lastVerified: "2026-12-09",
        verificationStatus: "accepted",
        evidence: evidence("andrad", "2026-12-09", ["build", "demo", "live"]),
        contentHash: `sha256:${"b".repeat(64)}`,
      },
      { id: "saknas", class: "soft", lastVerified: "2026-12-09", verificationStatus: "accepted", evidence: null },
      {
        id: "gammal",
        class: "hard",
        lastVerified: "2026-06-01",
        verificationStatus: "accepted",
        evidence: evidence("gammal", "2026-06-01", ["build", "demo", "live"]),
        contentHash: HASH,
      },
      {
        id: "snart",
        class: "soft",
        lastVerified: "2026-06-30",
        verificationStatus: "accepted",
        evidence: evidence("snart", "2026-06-30", ["build", "demo"]),
        contentHash: HASH,
      },
      {
        id: "hard-utan-live",
        class: "hard",
        lastVerified: "2026-12-09",
        verificationStatus: "accepted",
        evidence: evidence("hard-utan-live", "2026-12-09", ["build", "demo"]),
        contentHash: HASH,
      },
    ],
  });

  it("ger samma utfall som färskhetskontrollen, med svensk etikett", () => {
    expect(Object.fromEntries([...proofs].map(([id, proof]) => [id, proof.label]))).toEqual({
      "utan-bevis": "Inte bekräftat",
      godkand: "Bekräftat",
      andrad: "Ändrat efter bekräftelsen",
      saknas: "Ogiltigt bevis",
      gammal: "Bekräftelsen har gått ut",
      snart: "Bekräftat, går snart ut",
      "hard-utan-live": "Ogiltigt bevis",
    });
    expect(proofs.get("saknas")?.detail).toContain("bevisposten saknas");
    expect(proofs.get("hard-utan-live")?.detail).toContain("levels saknar live");
  });
});

describe("provkommandona finns i repot", () => {
  const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> })
    .scripts;
  const atlas = buildBuildingBlockAtlas();
  const all = [...BUILDING_BLOCK_COMMANDS, ...atlas.blocks.flatMap((block) => block.commands)].map(({ command }) => command);

  it("varje npm run-skript och varje arbetsflöde som sidan visar finns", () => {
    for (const command of all) {
      for (const [, script] of command.matchAll(/npm run ([\w:-]+)/g)) expect(scripts, command).toHaveProperty(script);
      for (const [, workflow] of command.matchAll(/gh workflow run ([\w.-]+)/g)) {
        const text = readFileSync(join(ROOT, ".github", "workflows", workflow), "utf8");
        expect(text, workflow).toMatch(/workflow_dispatch/);
      }
    }
    expect(readFileSync(join(ROOT, "scripts", "dossiers", "check-verification-freshness.mjs"), "utf8")).toContain(
      '"--content-hash"',
    );
  });

  it("provprojektet har skripten typecheck och build som kommandot kör", () => {
    const block = atlas.blocks.find((row) => row.files.length > 0)!;
    const pkg = buildDossierAcceptanceProject(block.id).files.find((file) => file.path === "package.json")!;
    expect(Object.keys((JSON.parse(pkg.content) as { scripts: Record<string, string> }).scripts)).toEqual(
      expect.arrayContaining(["typecheck", "build"]),
    );
  });
});
