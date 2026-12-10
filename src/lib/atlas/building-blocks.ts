/**
 * Byggblocksvyn i adminatlasen (`/admin/byggblock`).
 *
 * Läser allt nerifrån, som promptatlasen: manifesten genom registret,
 * reglerna i `config/capability-policy.json`, ordlistan, mallarnas tillval,
 * bevisposterna i `data/dossiers/_evidence/` och färskhetsregeln i
 * `config/dossier-verification-policy.json`. Statusen räknas av samma kod som
 * `npm run dossiers:check-freshness`. Vyn har ingen egen kopia av fakta: ett
 * nytt block i katalogen syns här utan ändring.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import verificationPolicy from "@/../config/dossier-verification-policy.json";
import { evaluateVerificationFreshness } from "@/../scripts/dossiers/check-verification-freshness.mjs";
import { PROVIDER_LIVE_DOSSIERS } from "@/../scripts/dossiers/provider-live.mjs";
import {
  computeDossierContentHashFromDir,
  readEvidenceRecord,
} from "@/../scripts/dossiers/verification-evidence.mjs";
import { getCapabilityPolicy } from "@/lib/builder/customer-intent-capabilities";
import { resolveDossierGroup } from "@/lib/builder/dossier-groups";
import { CAPABILITY_VOCABULARY } from "@/lib/builder/follow-up-capability-vocabulary";
import { INFERRED_CAPABILITY_DOSSIER_BRIDGE } from "@/lib/gen/capability-dossier-bridge";
import { buildDossierAcceptanceProject } from "@/lib/gen/dossiers/acceptance-project";
import { getF2MutedIntegrationCapabilities } from "@/lib/gen/dossiers/f2-mute";
import { dossierOutputPathIdentity, resolveDossierFilePath } from "@/lib/gen/dossiers/output-path";
import { getAllDossiers, getDossierFileContent } from "@/lib/gen/dossiers/registry";
import { dossierRequiresF3, type DossierEntry } from "@/lib/gen/dossiers/types";
import { getVariantsForScaffold } from "@/lib/gen/scaffold-variants/registry";
import { getAllScaffolds } from "@/lib/gen/scaffolds/registry";
import { ROSA_ADVICE_OPTIONS } from "@/lib/openclaw/alina-rosa-options";

/** Utfallen i `evaluateVerificationFreshness`, ett ord per hink. */
export type BuildingBlockProofState =
  | "current"
  | "due-soon"
  | "stale"
  | "changed"
  | "invalid"
  | "unverified";

export const PROOF_STATE_LABEL: Record<BuildingBlockProofState, string> = {
  current: "Bekräftat",
  "due-soon": "Bekräftat, går snart ut",
  stale: "Bekräftelsen har gått ut",
  changed: "Ändrat efter bekräftelsen",
  invalid: "Ogiltigt bevis",
  unverified: "Inte bekräftat",
};

/** Bevisnivåerna i `verification-evidence.mjs`. */
const LEVEL_LABEL: Record<string, string> = { build: "bygge", demo: "demo", live: "live" };

export interface BuildingBlockEvidence {
  date: string;
  levels: string[];
  runUrl: string;
  commit: string;
  notes: string | null;
}

export interface BuildingBlockProof {
  state: BuildingBlockProofState;
  label: string;
  /** Varför statusen är den den är, en mening. */
  detail: string;
  /** Manifestets `lastVerified`. Bevis bara när statusen bygger på en bevispost. */
  lastVerified: string;
  evidence: BuildingBlockEvidence | null;
}

export interface BuildingBlockCommand {
  label: string;
  command: string;
}

export interface BuildingBlockRow {
  id: string;
  label: string;
  summary: string;
  kind: "hard" | "soft";
  providers: string[];
  dependencies: string[];
  keys: Array<{ key: string; required: boolean }>;
  files: Array<{ source: string; output: string; role: string; mode: string }>;
  capability: string;
  group: string;
  /** `dossierRequiresF3` eller Design-muten. */
  buildsInIntegrations: boolean;
  selection: {
    isDefault: boolean;
    /** Ord, leverantör och id som väljer blocket före förmågans standardblock. */
    markers: string[];
    policy: {
      whenToUse: string;
      notWhen: string[];
      defaultAlternative: string | null;
      requiresExplicitAsk: boolean;
      suggestable: boolean;
      rules: Array<{ id: string; text: string }>;
    } | null;
    wordPatterns: string[];
    vetoPatterns: string[];
    requiresOrderEvidence: boolean;
    inferenceFlags: string[];
    scaffolds: string[];
    suggestedByAlina: boolean;
  };
  relations: {
    /** Samma förmåga: väljaren tar ett block per förmåga. */
    excludes: string[];
    sameGroup: string[];
    sameProvider: string[];
    sharedFiles: Array<{ output: string; with: string[] }>;
    conflictingFiles: Array<{ output: string; with: string[] }>;
  };
  proof: BuildingBlockProof;
  ci: {
    /** Med i den nyckellösa matrisen i «Dossier acceptance» (block med filer). */
    keylessBuild: boolean;
    /**
     * Provprojektet visar blocket på en sida eller i en layout. `null` när
     * provprojektet inte gick att skriva.
     */
    usedOnPage: boolean | null;
    /** Med i «Provider live» med Sajtmaskins testkonton. */
    liveProbe: boolean;
  };
  commands: BuildingBlockCommand[];
}

export interface BuildingBlockAtlas {
  blocks: BuildingBlockRow[];
  counts: { total: number; hard: number; soft: number } & Record<BuildingBlockProofState, number>;
  policy: { hardMaxAgeDays: number; softMaxAgeDays: number; warningWindowDays: number };
  commands: BuildingBlockCommand[];
}

type FreshnessInput = {
  id: string;
  class: "hard" | "soft";
  lastVerified: unknown;
  verificationStatus?: unknown;
  evidence?: unknown;
  evidenceError?: string;
  contentHash?: string;
};

type FreshnessRow = { id: string; reason?: string; problems?: string[]; daysRemaining?: number; ageDays?: number };

const INVALID_REASON: Record<string, string> = {
  "missing-verification-status": "Manifestet saknar verificationStatus.",
  "invalid-verification-status": "Manifestets verificationStatus är okänd.",
  "unreadable-evidence": "Bevisposten går inte att läsa som JSON.",
  "missing-evidence": "Manifestet säger godkänt men bevisposten saknas.",
  "invalid-evidence": "Bevisposten är ofullständig.",
  "invalid-date": "lastVerified är inget giltigt datum.",
};

/**
 * Status per block ur `evaluateVerificationFreshness`, samma regel som
 * `npm run dossiers:check-freshness`. Ren funktion: indata är manifestens
 * status, bevisposterna och dagens innehållshash.
 */
export function resolveBuildingBlockProofs({
  dossiers,
  policy,
  now,
}: {
  dossiers: FreshnessInput[];
  policy: BuildingBlockAtlas["policy"];
  now?: Date;
}): Map<string, Omit<BuildingBlockProof, "lastVerified" | "evidence">> {
  const result = evaluateVerificationFreshness({ dossiers, policy, now }) as Record<string, FreshnessRow[]>;
  const out = new Map<string, Omit<BuildingBlockProof, "lastVerified" | "evidence">>();
  const put = (rows: FreshnessRow[], state: BuildingBlockProofState, detail: (row: FreshnessRow) => string) => {
    for (const row of rows) out.set(row.id, { state, label: PROOF_STATE_LABEL[state], detail: detail(row) });
  };
  put(result.current, "current", (row) => `Bevisposten stämmer med dagens innehåll, ${row.daysRemaining} dagar kvar.`);
  put(result.warnings, "due-soon", (row) => `Bevisposten stämmer, men bara ${row.daysRemaining} dagar kvar.`);
  put(result.stale, "stale", (row) => `Provet är ${row.ageDays} dagar gammalt. Gör om det.`);
  put(result.changed, "changed", () => "Manifest, instruktion eller fil har ändrats efter provet. Gör om det.");
  put(result.invalid, "invalid", (row) =>
    [INVALID_REASON[row.reason ?? ""] ?? "Bevisposten är ogiltig.", ...(row.problems ?? [])].join(" "),
  );
  put(result.future, "invalid", () => "lastVerified ligger i framtiden.");
  put(result.unverified, "unverified", () => "Manifestet säger obekräftat. Datumet i manifestet är inget bevis.");
  return out;
}

function repoRoot(): string {
  return resolve(process.cwd());
}

function dossierDir(entry: Pick<DossierEntry, "class" | "id">): string {
  return join(repoRoot(), "data", "dossiers", entry.class, entry.id);
}

function readRawManifest(entry: Pick<DossierEntry, "class" | "id">): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dossierDir(entry), "manifest.json"), "utf8")) as Record<string, unknown>;
}

function toEvidence(record: unknown): BuildingBlockEvidence | null {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const value = record as Record<string, unknown>;
  const text = (key: string) => (typeof value[key] === "string" ? (value[key] as string) : "");
  return {
    date: text("date"),
    levels: Array.isArray(value.levels)
      ? value.levels.filter((level): level is string => typeof level === "string").map((level) => LEVEL_LABEL[level] ?? level)
      : [],
    runUrl: text("runUrl"),
    commit: text("commit"),
    notes: text("notes") || null,
  };
}

function patternSources(capability: string, key: "patterns" | "vetoes"): string[] {
  return CAPABILITY_VOCABULARY.filter((entry) => entry.capability === capability).flatMap((entry) =>
    (entry[key] ?? []).map((pattern) => pattern.source),
  );
}

function optionalInScaffolds(id: string): string[] {
  const places: string[] = [];
  for (const scaffold of getAllScaffolds()) {
    if (scaffold.optionalDossierIds?.includes(id)) places.push(scaffold.id);
    for (const variant of getVariantsForScaffold(scaffold.id)) {
      if (variant.optionalDossierIds?.includes(id)) places.push(`${scaffold.id} / ${variant.id}`);
    }
  }
  return places;
}

/**
 * Filer som flera block lägger på samma plats i kundens projekt. Samma
 * innehåll delas; olika innehåll krockar, men bara mellan olika förmågor,
 * eftersom syskon under samma förmåga aldrig väljs tillsammans (samma regel
 * som `findDossierPoolOutputConflicts`).
 */
function fileOverlaps(entries: DossierEntry[]) {
  const claims = new Map<
    string,
    Array<{ id: string; capability: string; output: string; content: string | null }>
  >();
  for (const entry of entries) {
    for (const file of entry.files ?? []) {
      let output: string;
      try {
        output = resolveDossierFilePath(file.path).outputPath;
      } catch {
        continue;
      }
      const identity = dossierOutputPathIdentity(output);
      const list = claims.get(identity) ?? [];
      list.push({
        id: entry.id,
        capability: entry.capability,
        output,
        content: getDossierFileContent(entry.class, entry.id, file.path),
      });
      claims.set(identity, list);
    }
  }
  const shared = new Map<string, Array<{ output: string; with: string[] }>>();
  const conflicting = new Map<string, Array<{ output: string; with: string[] }>>();
  for (const list of claims.values()) {
    if (new Set(list.map((claim) => claim.id)).size < 2) continue;
    for (const claim of list) {
      const others = list.filter((other) => other.id !== claim.id);
      const same = others.filter((other) => other.content !== null && other.content === claim.content);
      const differ = others.filter((other) => !same.includes(other) && other.capability !== claim.capability);
      if (same.length) {
        (shared.get(claim.id) ?? shared.set(claim.id, []).get(claim.id)!).push({
          output: claim.output,
          with: same.map((other) => other.id),
        });
      }
      if (differ.length) {
        (conflicting.get(claim.id) ?? conflicting.set(claim.id, []).get(claim.id)!).push({
          output: claim.output,
          with: differ.map((other) => other.id),
        });
      }
    }
  }
  return { shared, conflicting };
}

/**
 * Importerar en sida eller layout i projektet blockets publika delar, utanför
 * blockets egna filer? Då visas blocket, inte bara byggs.
 */
export function projectShowsBlock(
  files: ReadonlyArray<{ path: string; content: string }>,
  entry: Pick<DossierEntry, "exposes" | "files">,
): boolean {
  const imports = [...new Set((entry.exposes ?? []).map((item) => item.import))];
  if (!imports.length) return false;
  const ownOutputs = new Set(
    (entry.files ?? []).flatMap((file) => {
      try {
        return [dossierOutputPathIdentity(resolveDossierFilePath(file.path).outputPath)];
      } catch {
        return [];
      }
    }),
  );
  return files.some(
    (file) =>
      /(^|\/)(page|layout)\.[jt]sx?$/.test(file.path) &&
      !ownOutputs.has(dossierOutputPathIdentity(file.path)) &&
      imports.some((path) => file.content.includes(`"${path}"`) || file.content.includes(`'${path}'`)),
  );
}

/**
 * Provprojektet som `dossier-acceptance.yml` bygger, inte en lista här. `null`
 * när projektet inte går att skriva; då är CI-bygget rött för blocket.
 */
function acceptanceProjectShowsBlock(entry: DossierEntry): boolean | null {
  try {
    return projectShowsBlock(buildDossierAcceptanceProject(entry.id).files, entry);
  } catch {
    return null;
  }
}

const MATERIALIZE_DIR = "../byggblocksprov";

function blockCommands(entry: DossierEntry, liveProbe: boolean): BuildingBlockCommand[] {
  const commands: BuildingBlockCommand[] = [];
  if ((entry.files ?? []).length > 0) {
    const out = `${MATERIALIZE_DIR}/${entry.id}`;
    commands.push(
      {
        label: "Skriv provprojektet (samma som CI bygger)",
        command: `npm run dossiers:acceptance:materialize -- --id=${entry.id} --out=${out}`,
      },
      {
        label: "Installera, typkontrollera och bygg utan nycklar",
        command: `npm --prefix ${out} install --no-audit --no-fund && npm --prefix ${out} run typecheck && npm --prefix ${out} run build`,
      },
    );
  } else {
    commands.push({
      label: "Blocket levererar inga filer. Det som går att prova utan bygge är manifestet",
      command: "npm run dossiers:validate-all",
    });
  }
  commands.push({
    label: "Blockets fingeravtryck i dag, att jämföra med bevispostens contentHash",
    command: `npm run dossiers:check-freshness -- --content-hash ${entry.id}`,
  });
  if (liveProbe) {
    commands.push({
      label: "Liveprov med testkonton (hela gruppen, bara från preview eller master, Jakobs beslut)",
      command: "gh workflow run provider-live.yml --ref preview",
    });
  }
  return commands;
}

/** Kommandon som gäller alla block. */
export const BUILDING_BLOCK_COMMANDS: readonly BuildingBlockCommand[] = [
  { label: "Status för alla block (samma regel som sidan)", command: "npm run dossiers:check-freshness" },
  { label: "Manifest, filer, bevisposter och paketversioner", command: "npm run dossiers:validate-all" },
  {
    label: "Bygg alla block med filer utan nycklar i CI",
    command: "gh workflow run dossier-acceptance.yml --ref preview",
  },
];

let cached: BuildingBlockAtlas | null = null;

/**
 * Alla byggblock med val, samband, bevis och provkommandon. Resultatet
 * sparas per serverprocess: allt det läser ändras bara med en ny version av
 * koden. `fresh` läser om (tester).
 */
export function buildBuildingBlockAtlas({ fresh = false, now }: { fresh?: boolean; now?: Date } = {}): BuildingBlockAtlas {
  if (cached && !fresh && !now) return cached;
  const entries = getAllDossiers();
  const policy = {
    hardMaxAgeDays: verificationPolicy.hardMaxAgeDays,
    softMaxAgeDays: verificationPolicy.softMaxAgeDays,
    warningWindowDays: verificationPolicy.warningWindowDays,
  };
  const root = repoRoot();
  const evidenceById = new Map<string, unknown>();
  const proofs = resolveBuildingBlockProofs({
    policy,
    now,
    dossiers: entries.map((entry) => {
      const manifest = readRawManifest(entry);
      const { record, error } = readEvidenceRecord(root, entry.id) as { record: unknown; error?: string };
      evidenceById.set(entry.id, record);
      return {
        id: entry.id,
        class: entry.class,
        lastVerified: manifest.lastVerified,
        verificationStatus: manifest.verificationStatus,
        evidence: record,
        ...(error ? { evidenceError: error } : {}),
        contentHash: computeDossierContentHashFromDir(dossierDir(entry), manifest),
      };
    }),
  });
  const capabilityPolicy = getCapabilityPolicy();
  const ruleText = new Map(capabilityPolicy.projectRules.map((rule) => [rule.id, rule.text]));
  const muted = getF2MutedIntegrationCapabilities();
  const live = new Set<string>(PROVIDER_LIVE_DOSSIERS);
  const alina = new Set<string>(ROSA_ADVICE_OPTIONS.dossiers);
  const { shared, conflicting } = fileOverlaps(entries);

  const blocks = entries
    .map((entry): BuildingBlockRow => {
      const policyEntry = capabilityPolicy.capabilities[entry.capability] ?? null;
      const group = resolveDossierGroup(entry.capability);
      const proof = proofs.get(entry.id) ?? {
        state: "invalid" as const,
        label: PROOF_STATE_LABEL.invalid,
        detail: "Statusen kunde inte räknas ut.",
      };
      const siblings = entries.filter((other) => other.id !== entry.id && other.capability === entry.capability);
      const providers = (entry.providers ?? []).map((provider) => provider.toLowerCase());
      const keylessBuild = (entry.files ?? []).length > 0;
      return {
        id: entry.id,
        label: entry.label,
        summary: entry.summarySv ?? entry.summary,
        kind: entry.class,
        providers: entry.providers ?? [],
        dependencies: entry.dependencies ?? [],
        keys: (entry.envVars ?? []).map(({ key, required }) => ({ key, required })),
        files: (entry.files ?? []).map((file) => {
          let output = file.path;
          try {
            output = resolveDossierFilePath(file.path).outputPath;
          } catch {
            // Validatorn fäller ogiltiga sökvägar; visa källan som den är.
          }
          return { source: file.path, output, role: file.role, mode: file.injectionMode ?? entry.codeFidelity };
        }),
        capability: entry.capability,
        group: group.label,
        buildsInIntegrations: dossierRequiresF3(entry) || muted.has(entry.capability),
        selection: {
          isDefault: entry.defaultForCapability,
          markers: siblings.length
            ? [...new Set([entry.id, ...(entry.relevanceKeywords ?? []), ...(entry.providers ?? [])])]
            : [],
          policy: policyEntry
            ? {
                whenToUse: policyEntry.whenToUse,
                notWhen: policyEntry.notWhen,
                defaultAlternative: policyEntry.defaultAlternative,
                requiresExplicitAsk: policyEntry.requiresExplicitAsk,
                suggestable: policyEntry.suggestable,
                rules: policyEntry.rules.map((id) => ({ id, text: ruleText.get(id) ?? "" })),
              }
            : null,
          wordPatterns: patternSources(entry.capability, "patterns"),
          vetoPatterns: patternSources(entry.capability, "vetoes"),
          requiresOrderEvidence: CAPABILITY_VOCABULARY.some(
            (item) => item.capability === entry.capability && item.requiresOrderEvidence === true,
          ),
          inferenceFlags: INFERRED_CAPABILITY_DOSSIER_BRIDGE.filter((bridge) =>
            (bridge.dossierCapabilities as readonly string[]).includes(entry.capability),
          ).map((bridge) => bridge.flag),
          scaffolds: optionalInScaffolds(entry.id),
          suggestedByAlina: alina.has(entry.id),
        },
        relations: {
          excludes: siblings.map((other) => other.id),
          sameGroup: entries
            .filter(
              (other) =>
                other.id !== entry.id &&
                other.capability !== entry.capability &&
                resolveDossierGroup(other.capability).id === group.id,
            )
            .map((other) => other.id),
          sameProvider: entries
            .filter(
              (other) =>
                other.id !== entry.id &&
                (other.providers ?? []).some((provider) => providers.includes(provider.toLowerCase())),
            )
            .map((other) => other.id),
          sharedFiles: shared.get(entry.id) ?? [],
          conflictingFiles: conflicting.get(entry.id) ?? [],
        },
        proof: {
          ...proof,
          lastVerified: entry.lastVerified,
          evidence: toEvidence(evidenceById.get(entry.id)),
        },
        ci: {
          keylessBuild,
          usedOnPage: keylessBuild ? acceptanceProjectShowsBlock(entry) : false,
          liveProbe: live.has(entry.id),
        },
        commands: blockCommands(entry, live.has(entry.id)),
      };
    })
    .sort((a, b) => (a.kind === b.kind ? a.label.localeCompare(b.label, "sv") : a.kind === "hard" ? -1 : 1));

  const counts = {
    total: blocks.length,
    hard: blocks.filter((block) => block.kind === "hard").length,
    soft: blocks.filter((block) => block.kind === "soft").length,
    current: 0,
    "due-soon": 0,
    stale: 0,
    changed: 0,
    invalid: 0,
    unverified: 0,
  };
  for (const block of blocks) counts[block.proof.state] += 1;

  const atlas = { blocks, counts, policy, commands: [...BUILDING_BLOCK_COMMANDS] };
  if (!now) cached = atlas;
  return atlas;
}
