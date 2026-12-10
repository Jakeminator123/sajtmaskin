/**
 * Byggblocksvyn i adminatlasen (`/admin/byggblock`).
 *
 * Läser allt nerifrån, som promptatlasen: manifesten genom registret,
 * reglerna i `config/capability-policy.json`, ordlistan, mallarnas tillval,
 * väljarens markörer, acceptansprovets sidor och matris, bevisposterna i
 * `data/dossiers/_evidence/` och färskhetsregeln i
 * `config/dossier-verification-policy.json`. Statusen räknas av samma kod och
 * på samma indata som `npm run dossiers:check-freshness`
 * (`verification-evidence.mjs`, som skripten också importerar). Vyn har ingen
 * egen kopia av fakta: ett nytt block i katalogen syns här utan ändring.
 * Inget här får importera från `scripts/` (`src/import-boundary.test.ts`).
 */
import { resolve } from "node:path";

import verificationPolicy from "@/../config/dossier-verification-policy.json";
import { getCapabilityPolicy } from "@/lib/builder/customer-intent-capabilities";
import { resolveDossierGroup } from "@/lib/builder/dossier-groups";
import { CAPABILITY_VOCABULARY } from "@/lib/builder/follow-up-capability-vocabulary";
import { INFERRED_CAPABILITY_DOSSIER_BRIDGE } from "@/lib/gen/capability-dossier-bridge";
import { ACCEPTANCE_MOUNT_BY_DOSSIER_ID, ACCEPTANCE_UNMOUNTED_DOSSIERS } from "@/lib/gen/dossiers/acceptance-mounts";
import { getF2MutedIntegrationCapabilities } from "@/lib/gen/dossiers/f2-mute";
import { dossierOutputPathIdentity, resolveDossierFilePath } from "@/lib/gen/dossiers/output-path";
import { findDossierPoolOutputConflicts, getAllDossiers, getDossierFileContent } from "@/lib/gen/dossiers/registry";
import { collectDossierMarkers, matchesRelevanceKeyword } from "@/lib/gen/dossiers/select";
import { dossierRequiresF3, type DossierEntry } from "@/lib/gen/dossiers/types";
import {
  acceptanceCatalog,
  evaluateVerificationFreshness,
  listDossiers,
  PROVIDER_LIVE_DOSSIERS,
} from "@/lib/gen/dossiers/verification-evidence.mjs";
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

/** Bevisnivåerna i `verification-evidence.mjs` (`EVIDENCE_LEVELS`), som sidan säger dem. */
export const EVIDENCE_LEVEL_LABEL: Record<string, string> = {
  build: "bygge",
  demo: "demo",
  config: "konfigurationsprov",
  live: "live",
};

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
    /** Ord, leverantör och id som ensamma väljer blocket före ett syskon (`select.ts`). */
    markers: string[];
    /** Markörer som väljaren inte godtar ensamma, till exempel en leverantör utan sammanhang. */
    weakMarkers: string[];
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
    /** Med i den nyckellösa matrisen i «Dossier acceptance» (`acceptanceCatalog`). */
    keylessBuild: boolean;
    /** Har en provsida i `acceptance-mounts.ts`. */
    acceptancePage: boolean;
    /** Skälet i `ACCEPTANCE_UNMOUNTED_DOSSIERS` när blocket medvetet saknar provsida. */
    unmountedReason: string | null;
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
  for (const [bucket, rows] of Object.entries(result)) {
    const known = FRESHNESS_BUCKETS[bucket];
    for (const row of rows ?? []) {
      // Ett nytt utfall i färskhetskontrollen visas som ogiltigt med sitt namn
      // tills vyn har en etikett för det; det tystnar aldrig.
      const state = known?.state ?? "invalid";
      const detail = known ? known.detail(row) : `Okänt utfall «${bucket}» i färskhetskontrollen.`;
      out.set(row.id, { state, label: PROOF_STATE_LABEL[state], detail });
    }
  }
  return out;
}

/** Hinkarna i `evaluateVerificationFreshness` och hur vyn säger dem. */
const FRESHNESS_BUCKETS: Record<
  string,
  { state: BuildingBlockProofState; detail: (row: FreshnessRow) => string } | undefined
> = {
  current: {
    state: "current",
    detail: (row) => `Bevisposten stämmer med dagens innehåll, ${row.daysRemaining} dagar kvar.`,
  },
  warnings: { state: "due-soon", detail: (row) => `Bevisposten stämmer, men bara ${row.daysRemaining} dagar kvar.` },
  stale: { state: "stale", detail: (row) => `Provet är ${row.ageDays} dagar gammalt. Gör om det.` },
  changed: { state: "changed", detail: () => "Manifest, instruktion eller fil har ändrats efter provet. Gör om det." },
  invalid: {
    state: "invalid",
    detail: (row) => [INVALID_REASON[row.reason ?? ""] ?? "Bevisposten är ogiltig.", ...(row.problems ?? [])].join(" "),
  },
  future: { state: "invalid", detail: () => "lastVerified ligger i framtiden." },
  unverified: {
    state: "unverified",
    detail: () => "Manifestet säger obekräftat. Datumet i manifestet är inget bevis.",
  },
};

/** Visas när färskhetskontrollen inte gav blocket något utfall. */
export const UNRESOLVED_PROOF_DETAIL = "Färskhetskontrollen gav inget utfall för blocket.";

function repoRoot(): string {
  // Samma rot som registret läser. turbopackIgnore: filerna är redan
  // force-inkluderade i next.config.ts, bundlern ska inte skanna repot.
  return resolve(/* turbopackIgnore: true */ process.cwd());
}

function toEvidence(record: unknown): BuildingBlockEvidence | null {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const value = record as Record<string, unknown>;
  const text = (key: string) => (typeof value[key] === "string" ? (value[key] as string) : "");
  return {
    date: text("date"),
    levels: Array.isArray(value.levels)
      ? value.levels.filter((level): level is string => typeof level === "string").map((level) => EVIDENCE_LEVEL_LABEL[level] ?? level)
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

type FileLink = { output: string; with: string[] };

function addLink(map: Map<string, FileLink[]>, id: string, link: FileLink) {
  const list = map.get(id) ?? [];
  list.push(link);
  map.set(id, list);
}

/**
 * Filer som flera block lägger på samma plats i kundens projekt. Krockarna
 * kommer från `findDossierPoolOutputConflicts`, samma regel som registret
 * använder: bara mellan olika förmågor, eftersom syskon under samma förmåga
 * aldrig väljs tillsammans. Delad är en fil med samma sökväg och samma innehåll.
 */
function fileOverlaps(entries: DossierEntry[]) {
  const shared = new Map<string, FileLink[]>();
  const conflicting = new Map<string, FileLink[]>();
  for (const conflict of findDossierPoolOutputConflicts(entries)) {
    for (const claim of conflict.claims) {
      const others = conflict.claims
        .filter(
          (other) =>
            other.dossierId !== claim.dossierId &&
            other.capability.toLowerCase() !== claim.capability.toLowerCase(),
        )
        .map((other) => other.dossierId);
      if (others.length) addLink(conflicting, claim.dossierId, { output: conflict.outputPath, with: [...new Set(others)] });
    }
  }
  const claims = new Map<string, Array<{ id: string; output: string; content: string | null }>>();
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
      list.push({ id: entry.id, output, content: getDossierFileContent(entry.class, entry.id, file.path) });
      claims.set(identity, list);
    }
  }
  for (const list of claims.values()) {
    for (const claim of list) {
      const same = list.filter(
        (other) =>
          other.id !== claim.id &&
          other.output === claim.output &&
          other.content !== null &&
          other.content === claim.content,
      );
      if (same.length) addLink(shared, claim.id, { output: claim.output, with: same.map((other) => other.id) });
    }
  }
  return { shared, conflicting };
}

/**
 * Väljarens egna markörer (`collectDossierMarkers`), delade efter om
 * `matchesRelevanceKeyword` godtar markören ensam. Vyn upprepar inte väljarens
 * undantag, den frågar väljaren.
 */
function selectionMarkers(entry: DossierEntry): { markers: string[]; weakMarkers: string[] } {
  const markers: string[] = [];
  const weakMarkers: string[] = [];
  for (const marker of collectDossierMarkers(entry)) {
    (matchesRelevanceKeyword(entry, marker) ? markers : weakMarkers).push(marker);
  }
  return { markers, weakMarkers };
}

const MATERIALIZE_DIR = "../byggblocksprov";

function blockCommands(entry: DossierEntry, keylessBuild: boolean, liveProbe: boolean): BuildingBlockCommand[] {
  const commands: BuildingBlockCommand[] = [];
  if (keylessBuild) {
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
      label: "Liveprov med testkonton för hela gruppen. Körs bara från preview eller master",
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

let cached: { day: string; atlas: BuildingBlockAtlas } | null = null;

/**
 * Alla byggblock med val, samband, bevis och provkommandon. Resultatet
 * sparas per serverprocess och UTC-dygn: filerna ändras bara med en ny version
 * av koden, men bevisstatusen räknas mot dagens datum (samma dygn som
 * färskhetskontrollen). `fresh` läser om (tester).
 */
export function buildBuildingBlockAtlas({ fresh = false, now }: { fresh?: boolean; now?: Date } = {}): BuildingBlockAtlas {
  const day = new Date().toISOString().slice(0, 10);
  if (cached && cached.day === day && !fresh && !now) return cached.atlas;
  const entries = getAllDossiers();
  const policy = {
    hardMaxAgeDays: verificationPolicy.hardMaxAgeDays,
    softMaxAgeDays: verificationPolicy.softMaxAgeDays,
    warningWindowDays: verificationPolicy.warningWindowDays,
  };
  const root = repoRoot();
  // Samma indata som `npm run dossiers:check-freshness`: manifest, bevispost och innehållshash.
  const freshnessInput = listDossiers(root) as FreshnessInput[];
  const evidenceById = new Map(freshnessInput.map((input) => [input.id, input.evidence]));
  const proofs = resolveBuildingBlockProofs({ policy, now, dossiers: freshnessInput });
  const matrix = new Set(acceptanceCatalog(root).map((item: { id: string }) => item.id));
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
        detail: UNRESOLVED_PROOF_DETAIL,
      };
      const siblings = entries.filter((other) => other.id !== entry.id && other.capability === entry.capability);
      const providers = (entry.providers ?? []).map((provider) => provider.toLowerCase());
      const keylessBuild = matrix.has(entry.id);
      const { markers, weakMarkers } = siblings.length ? selectionMarkers(entry) : { markers: [], weakMarkers: [] };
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
          markers,
          weakMarkers,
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
          acceptancePage: Object.hasOwn(ACCEPTANCE_MOUNT_BY_DOSSIER_ID, entry.id),
          unmountedReason: ACCEPTANCE_UNMOUNTED_DOSSIERS[entry.id] ?? null,
          liveProbe: live.has(entry.id),
        },
        commands: blockCommands(entry, keylessBuild, live.has(entry.id)),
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
  if (!now) cached = { day, atlas };
  return atlas;
}
