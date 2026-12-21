/**
 * Dossier pool blocks: Available Dossiers + Selected Instructions +
 * Verbatim Files.
 *
 * Split out of `system-prompt.ts` (OMTAG-03 wave-rest) — no behavior change.
 */

import {
  getDossierFileContent,
  type DossierEntry,
  type DossierSelectionResult,
} from "../../dossiers";
import { getFollowUpInstalledFileContract } from "../../dossiers/installed-file-contracts";
import { projectDossierIntegration } from "../../dossiers/integration";
import {
  findDivergentDossierOutputPathConflicts,
  resolveDossierFilePath,
} from "../../dossiers/output-path";
/**
 * Capabilities whose dossiers ship Vercel AI SDK 6 (ai@^6) code. When one is
 * selected we inject an explicit banned-symbols block (see
 * {@link renderAiSdkVersionGuardrail}) — the dossier templates are correct, but
 * the codegen LLM's freeform output drifts to stale v4 APIs (`CoreMessage`,
 * `maxSteps`, `chunk.textDelta`), which typecheck-fails the F3 build.
 */
const AI_SDK_CAPABILITIES = new Set(["ai-chat"]);

/**
 * Deterministic AI SDK 6 guardrail for rounds that select an AI-SDK dossier. Kept
 * OFF for every other round so the prompt doesn't bloat (the whole point of the
 * capability scope). The mappings mirror the deterministic server-repair hint
 * (`ai-sdk-v6-repair-hint.ts`) so prompt guidance and repair stay in lockstep.
 */
function renderAiSdkVersionGuardrail(): string[] {
  return [
    "## AI SDK version contract (ai@^6 / AI SDK 6)",
    "",
    "The selected AI dossier(s) use Vercel AI SDK 6 (`ai@^6`, `@ai-sdk/openai@^3`, `@ai-sdk/react@3`). Keep those majors; do NOT upgrade generated package.json to `ai@^7` / `@ai-sdk/*@^4`. NEVER emit stale v4 APIs — they fail typecheck and break the build:",
    "",
    "- Do NOT import or use `CoreMessage`. Use `UIMessage` at the client/route boundary, then call `const modelMessages = await convertToModelMessages(messages)` before the model call (`ModelMessage[]`). The conversion is async in AI SDK 6; omitting `await` is a build/runtime defect.",
    "- Do NOT pass `maxSteps` to `streamText`/`generateText`. Use `stopWhen: stepCountIs(n)` (import `stepCountIs` from `ai`).",
    '- Do NOT read `chunk.textDelta` from the stream. Text is delivered as `text-delta` parts whose payload is `part.delta` (use `part.type === "text-delta"` and `part.delta`).',
    "- Return the stream with `result.toUIMessageStreamResponse()`; on the client consume it with `useChat` from `@ai-sdk/react`.",
    "",
  ];
}

interface VerbatimFile {
  dossierId: string;
  dossierLabel: string;
  relPath: string;
  /** Output path in the generated project (without dossier `components/` prefix). */
  outputPath: string;
  /** File extension fence language for CodeProject blocks. */
  fence: string;
  content: string;
}

interface InstalledFile {
  dossierId: string;
  dossierLabel: string;
  outputPath: string;
  contract: string;
}

function assertSelectedOutputPathsDoNotConflict(dossierSel: DossierSelectionResult): void {
  const conflicts = findDivergentDossierOutputPathConflicts(
    dossierSel.selected.flatMap((selection) =>
      (selection.entry.files ?? []).map((file) => ({
        dossierId: selection.entry.id,
        capability: selection.entry.capability,
        sourcePath: file.path,
        content: getDossierFileContent(selection.entry.class, selection.entry.id, file.path),
      })),
    ),
  );
  if (conflicts.length === 0) return;
  const details = conflicts
    .map(
      (conflict) =>
        `${conflict.outputPath} <- ${conflict.claims
          .map((claim) => `${claim.dossierId}:${claim.sourcePath}`)
          .join(", ")}`,
    )
    .join("; ");
  throw new Error(`[dossiers] selected-output-conflict: ${details}`);
}

interface DossierRenderOptions {
  generationMode?: "init" | "followUp";
  requestedCapabilityTiers?: Record<string, string> | null;
  /**
   * Output paths already present in the previous version. When a verbatim
   * dossier file resolves to one of these paths we emit a compact pointer
   * instead of shipping the full `file="..."` block again — the file is
   * already available via `## Current Project Files` and duplicating it
   * inflates the auto-repair/follow-up prompt by ~5k chars per 3D pass.
   */
  previousFilePaths?: string[] | null;
  /**
   * The functions the customer chose themselves: the confirmed choices of an
   * init build (`initBuildChoices.dossierIds`, clicks and confirmed sketch
   * functions). Never what the brief or the model picked.
   */
  confirmedDossierIds?: readonly string[] | null;
}

/**
 * Leverans 4: a function the customer chose is delivered only when a page
 * uses it, not when its file exists (two test builds left the clicked gallery
 * as an unused file and wrote their own). Each confirmed soft dossier with a
 * component gets a line naming that component and where it goes: where the
 * build order places it, else on the start page. Brief or model picks get no
 * line; hard dossiers keep their own rules (placeholder UI until the customer
 * connects an account), and a dossier without a component has nothing to mount.
 */
export function renderConfirmedFunctionMounts(
  dossierSel: DossierSelectionResult,
  confirmedDossierIds: readonly string[] | null | undefined,
): string[] {
  const confirmed = new Set(confirmedDossierIds ?? []);
  const rows = dossierSel.selected.flatMap(({ entry }) => {
    if (!confirmed.has(entry.id) || entry.class === "hard") return [];
    const components = (entry.exposes ?? []).filter((item) => item.type === "component");
    if (components.length === 0) return [];
    const byImport = new Map<string, string[]>();
    for (const item of components) byImport.set(item.import, [...(byImport.get(item.import) ?? []), `\`${item.name}\``]);
    const names = [...byImport].map(([from, exported]) => `${exported.join(", ")} from \`${from}\``);
    const what = components.length === 1 ? names[0] : `at least one of ${names.join("; ")}`;
    const content = CONFIRMED_FUNCTION_CONTENT[entry.id];
    return [`- **${entry.label}** (\`${entry.id}\`): import and render ${what}.${content ? ` ${content}` : ""}`];
  });
  if (rows.length === 0) return [];
  return [
    "## Confirmed Functions To Mount",
    "",
    "The customer chose these functions themselves. Each one is delivered only when a page renders the dossier's own component; a file that no page imports does not count. Render it once, where the build order places it. When the order names no place for it, render it on the start page (`app/page.tsx`) as its own section. Use the dossier's own component file as shipped: do not rewrite it, add props or variants to it, or write your own version of the function; when you leave the file out, the pipeline installs it unchanged. Do not leave the component unused.",
    "",
    ...rows,
    "",
  ];
}

/**
 * What a confirmed function must show when the customer gave nothing of their
 * own (pilot 2, 2026-12-14: the gallery shipped with `items = []` because the
 * customer had no images and asked for no invented facts). Only functions
 * whose example content is harmless and spelled out here get a rule (R6 on
 * #2289: a map, table or QR code keeps the order's no-invented-facts rule).
 * The component's props are named because the prompt never carries the
 * rewritable file. Images come from the site's own image route
 * (`/placeholder.svg?…`, resolved by the server to a stock photo or the
 * neutral `/api/placeholder` graphic).
 */
const CONFIRMED_FUNCTION_CONTENT: Readonly<Record<string, string>> = {
  "gallery-lightbox":
    "Props: `items: GalleryImage[]` (`{ src, alt, caption? }`, type `GalleryImage` from the same import), optional `title` and `className`. "
    + "With APPROVED CUSTOMER PHOTOS, use exactly those items once each, even if fewer than six. Do not mix in stock or examples. Otherwise: "
    + "An empty list, or a «no images yet» state in its place, is not delivered: pass at least 6 items. "
    + "When the customer gave no images, use example images from the site's own image route: "
    + "`src: \"/placeholder.svg?width=1200&height=900&text=<specific English subject>\"`, an `alt` that says what the picture shows, "
    + "the caption «Exempelbild», and one visible line by the gallery: «Exempelbilder – byt till era egna». "
    + "Invent no client names, prices, dates or claims in alt texts or captions.",
};

function shouldUseFullInstructions(
  sel: DossierSelectionResult["selected"][number],
  opts: DossierRenderOptions,
): boolean {
  if (opts.generationMode !== "followUp") return false;
  if (sel.entry.id !== "three-fiber-canvas") return false;
  const tier = opts.requestedCapabilityTiers?.[sel.entry.capability];
  // Beyond-dossier means the user asks for behavior outside the standard
  // ThreeCanvasShell recipe. Keep the full author instructions for that rare
  // case; normal init/follow-up paths use compact manifest-derived guidance.
  return tier === "beyond-dossier";
}

/**
 * One-line key-less hint for a hard dossier, from the manifest's Swedish
 * `demoDescription`. Tells the model what the dossier's own code already does
 * without keys, so it keeps that behaviour instead of inventing a throwaway
 * mock. Keyless dossiers have no description and get no line.
 */
function describeKeylessBehaviour(entry: DossierEntry): string | null {
  const text = entry.demoDescription?.trim();
  if (!text) return null;
  return `Without keys the dossier's own code already does this (keep it, do not add another mock): ${text}`;
}

function renderCompactDossierInstructions(
  sel: DossierSelectionResult["selected"][number],
): string[] {
  const exposed = (sel.entry.exposes ?? [])
    .map((item) => `${item.name} from \`${item.import}\``)
    .join(", ");
  const dependencies = (sel.entry.dependencies ?? []).join(", ");
  const envVars = (sel.entry.envVars ?? [])
    .map((envVar) => {
      const required = envVar.required ? "required" : "optional";
      const enforcement = envVar.enforcement ?? "build";
      const purpose = envVar.purpose.trim();
      const compactPurpose = purpose.length > 180 ? `${purpose.slice(0, 177).trimEnd()}…` : purpose;
      return `${envVar.key} (${required}; ${enforcement}) — ${compactPurpose}`;
    })
    .join("; ");
  const configuredLine =
    sel.entry.class === "hard"
      ? sel.configured
        ? "- Configured hard dossier: real provider values may be used only in the Integrations build."
        : "- Unconfigured hard dossier: render placeholder-safe UI; never require real env values — the dossier's own key-less behaviour runs until keys are saved."
      : "- Soft dossier: use the pattern only where it directly supports the requested capability.";

  const lines = [
    `### ${sel.entry.label} (\`${sel.entry.id}\`) — compact instructions`,
    "",
    `- ${sel.entry.summary}`,
    configuredLine,
    ...(sel.entry.class === "hard" && describeKeylessBehaviour(sel.entry)
      ? [`- ${describeKeylessBehaviour(sel.entry)}`]
      : []),
    `- Capability: \`${sel.entry.capability}\`; class: ${sel.entry.class}; built in: ${projectDossierIntegration(sel.entry).requiresF3 ? "Integrations step" : "Design (directly)"}; code fidelity: ${sel.entry.codeFidelity}.`,
    dependencies
      ? `- Dependencies if used: ${dependencies}.`
      : "- Dependencies: none beyond the scaffold baseline.",
    envVars ? `- Env vars: ${envVars}.` : "- Env vars: none.",
    exposed ? `- Preserve exposed import(s): ${exposed}.` : "- No exposed imports.",
    "- Use this dossier only for the selected capability; do not let it expand unrelated scope.",
    "- If a verbatim file block follows, emit that file exactly and adapt behavior in separate/wrapper files.",
  ];
  if (sel.entry.id === "three-fiber-canvas") {
    lines.push(
      "- For a concrete requested object (duck, cup, mascot, product), emit ONE self-contained client component for that object/scene. Do not split it into extra `DuckMesh`/`DuckScene` files unless you also emit complete implementations for those files.",
      "- Put React hooks such as `useRef`, `useFrame`, and `useReducedMotion` inside React components only. Never leave hooks at module top-level.",
      "- Use lowercase React Three Fiber primitives (`<group>`, `<mesh>`, `<sphereGeometry>`, `<boxGeometry>`, `<coneGeometry>`). Never use `<Group>`, `<Mesh>`, `<HTMLDivElement>`, or `<HTMLElement>` as JSX tags.",
    );
  }
  lines.push("");
  return lines;
}

// "selected-sections" mode: surface the high-signal do/don't rules from
// instructions.md (which otherwise never reach the prompt — see
// `shouldUseFullInstructions`) without shipping the whole file. We pull the
// canonical guidance headings and cap the total so the prompt stays lean.
const SELECTED_INSTRUCTION_HEADINGS = ["When to use", "How to integrate", "Avoid"] as const;
// Per-section cap (NOT a shared running budget) so the later "Avoid" section is
// never starved by a long "When to use" / "How to integrate" (Codex #254 P2).
const SELECTED_SECTION_CHAR_CAP = 480;

/**
 * Remove fenced code blocks from a section body before the char cap is applied.
 * `selected-sections` surfaces the do/don't RULES, not runnable examples — and a
 * cap that sliced through a ```tsx fence would leave an unterminated code block
 * that makes the rest of the system prompt parse as code (Codex #254 P2).
 */
function stripCodeFences(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, "_(code example omitted — see the dossier's instructions.md)_")
    .trim();
}

/** Split instructions.md into its `# H1` sections (heading + trimmed body). */
function extractInstructionSections(markdown: string): Array<{ heading: string; body: string }> {
  const sections: Array<{ heading: string; body: string[] }> = [];
  let current: { heading: string; body: string[] } | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^#\s+(.+?)\s*$/.exec(line);
    if (m) {
      if (current) sections.push(current);
      current = { heading: m[1].trim(), body: [] };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) sections.push(current);
  return sections.map((s) => ({ heading: s.heading, body: s.body.join("\n").trim() }));
}

function renderSelectedSectionsInstructions(
  sel: DossierSelectionResult["selected"][number],
): string[] {
  const markdown = sel.entry.instructions?.trim();
  if (!markdown) return [];
  const sections = extractInstructionSections(markdown);
  if (sections.length === 0) return [];

  const picked: string[] = [];
  for (const wanted of SELECTED_INSTRUCTION_HEADINGS) {
    const needle = wanted.toLowerCase();
    const match = sections.find((s) => s.heading.toLowerCase().includes(needle));
    if (!match) continue;
    // Strip code fences BEFORE the cap so a truncation can never split a fence;
    // each section has its own cap so "Avoid" is always reached.
    let body = stripCodeFences(match.body);
    if (!body) continue;
    if (body.length > SELECTED_SECTION_CHAR_CAP) {
      body = `${body.slice(0, SELECTED_SECTION_CHAR_CAP).trimEnd()} …`;
    }
    picked.push(`#### ${match.heading}`, "", body, "");
  }
  if (picked.length === 0) return [];
  return [`### ${sel.entry.label} (\`${sel.entry.id}\`) — key instructions`, "", ...picked];
}

/**
 * Resolve which instruction-rendering mode applies to a selected dossier.
 * The legacy beyond-dossier 3D follow-up special case still wins (full author
 * instructions); otherwise the manifest's `promptInstructionMode` drives it,
 * defaulting to compact.
 */
function resolveInstructionMode(
  sel: DossierSelectionResult["selected"][number],
  opts: DossierRenderOptions,
): "compact" | "selected-sections" | "full" {
  if (shouldUseFullInstructions(sel, opts)) return "full";
  const mode = sel.entry.promptInstructionMode;
  if (mode === "full" || mode === "selected-sections") return mode;
  return "compact";
}

const SOURCE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"] as const;

/** `@/components/chat-panel` → `components/chat-panel` (project-relative). */
function exposesImportToProjectPath(importSpec: string): string | null {
  if (!importSpec.startsWith("@/")) return null;
  const path = importSpec.slice(2).replace(/\\/g, "/");
  return path.length > 0 ? path : null;
}

function projectPathPresent(paths: ReadonlySet<string>, projectPath: string): boolean {
  const candidates = [projectPath, `src/${projectPath}`];
  for (const candidate of candidates) {
    if (paths.has(candidate)) return true;
    for (const ext of SOURCE_EXTENSIONS) {
      if (paths.has(`${candidate}${ext}`)) return true;
      if (paths.has(`${candidate}/index${ext}`)) return true;
    }
  }
  return false;
}

interface OwnedSurface {
  dossierId: string;
  dossierLabel: string;
  capability: string;
  /** `exposes` component names the dossier owns for this capability. */
  componentNames: string[];
  /** Import specifier the rest of the project must use. */
  importSpec: string;
  /** Server contract paths (verbatim routes/middleware) in project form. */
  serverPaths: string[];
}

/**
 * Capability-surface ownership for a dossier that is being ADDED to a project
 * which does not yet contain its UI.
 *
 * Incident this closes (chat `747636c8`, 2026-07-13): the model built its own
 * `components/chatbot-widget.tsx` + `app/api/ai-chat/route.ts` in F2. A later
 * follow-up selected the `openai-chat` dossier for the same `ai-chat`
 * capability — and nothing told the model that the dossier now OWNS that
 * surface. The page ended up with two chat implementations and two routes, and
 * the hand-rolled one carried the `string | undefined` type error that failed
 * F3's ReleaseGate.
 *
 * The block is emit-time prevention, which is what the pipeline can actually
 * guarantee: the model decides what it writes. It cannot delete a file the
 * previous version already has — follow-up merge carries previous files
 * forward and only `removeExplicitlyRemovedDossierFiles` drops paths, and only
 * for dossiers the user explicitly removed. So the instruction is "route the
 * existing surface through the dossier's contract and stop calling your own
 * endpoint", not "delete it". A leftover unused route is then flagged by
 * `runProjectSanityChecks`' dangling-API-reference check if anything still
 * points at it.
 */
function renderCapabilitySurfaceOwnership(
  dossierSel: DossierSelectionResult,
  opts: DossierRenderOptions,
): string[] {
  if (opts.generationMode !== "followUp") return [];
  const previousPaths = new Set(
    (opts.previousFilePaths ?? []).map((path) => path.replace(/\\/g, "/").replace(/^\.\//, "")),
  );
  if (previousPaths.size === 0) return [];

  const owned: OwnedSurface[] = [];
  let anyAlreadyMaterialized = false;
  for (const sel of dossierSel.selected) {
    const entry = sel.entry;
    const components = (entry.exposes ?? []).filter((expose) => expose.type === "component");
    if (components.length === 0) continue;
    for (const expose of components) {
      const projectPath = exposesImportToProjectPath(expose.import);
      if (!projectPath) continue;
      const serverPaths = (entry.files ?? [])
        .filter((file) => file.role === "server")
        .map((file) => resolveDossierFilePath(file.path).outputPath);
      const alreadyPresent = projectPathPresent(previousPaths, projectPath);
      // Soft/UI-only surface already on disk → ownership is noise.
      // Hard dossiers with a server contract must keep emitting a rewire check:
      // F2 may have left a local useState demo at the same path while verbatim
      // restored `app/api/**` (prod 2026-08-11 openai-chat).
      if (alreadyPresent && serverPaths.length === 0) continue;
      if (alreadyPresent) anyAlreadyMaterialized = true;
      const existing = owned.find(
        (candidate) => candidate.dossierId === entry.id && candidate.importSpec === expose.import,
      );
      if (existing) {
        existing.componentNames.push(expose.name);
        continue;
      }
      owned.push({
        dossierId: entry.id,
        dossierLabel: entry.label,
        capability: entry.capability,
        componentNames: [expose.name],
        importSpec: expose.import,
        serverPaths,
      });
    }
  }
  if (owned.length === 0) return [];

  const parts: string[] = [
    "## Capability Surface Ownership — one owner per capability",
    "",
    anyAlreadyMaterialized
      ? "The dossier(s) below OWN this capability's surface. Their UI file may already exist from an earlier round (including a local demo from Design). Exactly ONE live implementation is allowed, and that UI MUST call the dossier's server contract — not a local useState/toast mock and not a hand-rolled endpoint."
      : "The dossier(s) below are being added to a project that does not yet contain their UI. From this round on the dossier OWNS that capability's surface. If you built your own version of it in an earlier round, exactly ONE implementation may be live when you are done.",
    "",
  ];
  for (const surface of owned) {
    parts.push(
      `- **${surface.dossierLabel}** \`${surface.dossierId}\` (capability: ${surface.capability}) owns ${surface.componentNames
        .map((name) => `\`${name}\``)
        .join(", ")} from \`${surface.importSpec}\`${
        surface.serverPaths.length > 0
          ? `, served by ${surface.serverPaths.map((path) => `\`${path}\``).join(", ")}`
          : ""
      }.`,
    );
  }
  parts.push(
    "",
    "Pick exactly one of these, per capability:",
    "",
    "- **Adapt** — keep the existing UI the user already saw, but point it at the dossier's server contract (the route path above) and stop calling the endpoint you wrote yourself (or any local demo submit handler). Re-emit the changed component in this round.",
    "- **Replace** — emit the dossier's component as the owner and re-emit the page/layout so the earlier component is no longer imported or rendered anywhere.",
    "",
    "Never leave both live. Two components rendering the same capability, or a component calling your own endpoint / local demo while the dossier's route also exists, is a defect: the user sees one surface but the other one carries its own bugs into the Integrations verification.",
    "",
    "Two hard rules for either choice:",
    "",
    '- Every component must call a route that EXISTS in your output or under `## Dossier Files Installed Automatically`. Do not leave a `fetch("/api/…")` pointing at a path you removed or that neither you nor the dossier provides.',
    "- Do not add a second route under `app/api/**` for a capability whose dossier already ships one.",
    "",
  );
  return parts;
}

function renderDossierConfigurationGuidance(dossierSel: DossierSelectionResult): string[] {
  const withGuidance = dossierSel.selected
    .map((selection) => ({
      entry: selection.entry,
      view: projectDossierIntegration(selection.entry),
    }))
    .filter(({ view }) => view.configInputs.length > 0 || view.providerSetup.length > 0);
  if (withGuidance.length === 0) return [];
  const parts = [
    "## Dossier Configuration Guidance — project values and provider steps",
    "",
    "These are owner setup instructions, not readiness or live acceptance evidence. Do not claim steps are completed, invent provider values or perform external setup on the owner's behalf. Env requirements remain owned by envVars; code inputs are project code, not new env keys.",
    "",
  ];
  for (const { entry, view } of withGuidance) {
    parts.push(`### \`${entry.id}\``, "");
    for (const input of view.configInputs) {
      parts.push(
        `- Project code input \`${input.id}\` (${input.label}; ${input.target}; binding \`${input.binding}\`): ${input.purpose}`,
      );
    }
    for (const [index, step] of view.providerSetup.entries()) {
      const refs = [
        ...step.referencedEnvVars.map((env) => `env \`${env.key}\``),
        ...step.referencedConfigInputs.map((input) => `code input \`${input.id}\``),
      ];
      parts.push(
        `${index + 1}. ${step.title}: ${step.instruction}${refs.length ? ` References: ${refs.join(", ")}.` : ""}${step.setupUrl ? ` Setup: ${step.setupUrl}` : ""}`,
      );
    }
    parts.push("");
  }
  return parts;
}

export function renderDossierBlocks(
  dossierSel: DossierSelectionResult | null | undefined,
  opts: DossierRenderOptions = {},
): string[] {
  if (!dossierSel || dossierSel.selected.length === 0) return [];
  assertSelectedOutputPathsDoNotConflict(dossierSel);

  const parts: string[] = [];

  // ── Available Dossiers + Selected Instructions (pool-modellen) ────────
  // Två block:
  //   ## Available Dossiers — kompakt lista av valda legoklossar (LLM ser
  //      vad som finns att stoppa in om prompten begär det)
  //   ## Selected Dossier Instructions — compact runtime instructions per vald
  //      dossier. Full instructions.md stays on disk for authors/debugging;
  //      verbatim code still renders in its own block below.
  // Drivs av FEATURES.useDossierPipeline; opt-in. Tomt → block hoppas över.
  parts.push(
    "## Available Dossiers",
    "",
    `Selected deterministically from the brief's requested capabilities (pool size: ${dossierSel.poolSize}). Each dossier maps to one capability the site needs.`,
    "",
  );
  for (const sel of dossierSel.selected) {
    const e = sel.entry;
    const configBadge =
      e.class === "hard"
        ? sel.configured
          ? " [configured]"
          : " [UNCONFIGURED — render placeholder UI]"
        : "";
    parts.push(
      `- **${e.label}** \`${e.id}\` (${e.class}, capability: ${e.capability}, ${e.codeFidelity})${configBadge}`,
    );
    parts.push(`  - ${e.summary}`);
  }
  parts.push("");
  const mounts = renderConfirmedFunctionMounts(dossierSel, opts.confirmedDossierIds);
  parts.push(...mounts);

  const withInstructions = dossierSel.selected.filter((s) => s.entry.instructions);
  if (withInstructions.length > 0) {
    parts.push(
      "## Selected Dossier Instructions",
      "",
      "Compact runtime instructions for each selected dossier. Adapt to the user's request — do not paste blindly.",
      "",
      // R5 on #2289: a mounted function's file stays as shipped; the permission must not say otherwise.
      `For dossier files whose \`codeFidelity\` is **rewritable**${mounts.length ? " (except the functions under Confirmed Functions To Mount, whose files stay as shipped)" : ""}: you MAY adapt these files, but you MUST preserve all \`export\` statements (named + default) listed in the dossier's \`exposes\`. Failure to export an exposed name will cause cross-file-import-checker to log a \`dossier_exposed_path\` warning.`,
      "",
    );
    for (const sel of withInstructions) {
      const mode = resolveInstructionMode(sel, opts);
      if (mode === "full") {
        parts.push(`### ${sel.entry.label} (\`${sel.entry.id}\`)`, "");
        parts.push(sel.entry.instructions!.trim(), "");
        continue;
      }
      if (mode === "selected-sections") {
        const selectedSections = renderSelectedSectionsInstructions(sel);
        if (selectedSections.length > 0) {
          parts.push(...selectedSections);
          continue;
        }
        // No extractable sections → fall back to compact (never emit nothing).
      }
      parts.push(...renderCompactDossierInstructions(sel));
    }
  }
  parts.push(...renderDossierConfigurationGuidance(dossierSel));

  // AI-SDK v4-drift guardrail (Task 5): only when an AI dossier is selected, so
  // the banned-symbols block is scoped and never bloats non-AI prompts.
  if (
    dossierSel.selected.some((sel) => AI_SDK_CAPABILITIES.has(sel.entry.capability.toLowerCase()))
  ) {
    parts.push(...renderAiSdkVersionGuardrail());
  }

  // ── Verbatim files (Fas 1.5: dossier-as-code) ─────────────────────────
  // Files marked `injectionMode: "verbatim"` (or defaulting to it for
  // integration api-routes/middleware/config/util) MUST be emitted by the
  // codegen LLM exactly as given. This protects integration glue (Stripe
  // webhook signing, auth middleware, SDK init) from accidental rewrites.
  // On a follow-up, server/shared files with a contract line in
  // `installed-file-contracts.ts` are listed by contract instead (H13).
  const verbatimFiles: VerbatimFile[] = [];
  const installedFiles: InstalledFile[] = [];
  const skippedExistingFiles: Array<
    Pick<VerbatimFile, "dossierId" | "dossierLabel" | "outputPath">
  > = [];
  const existingFilePaths = new Set(opts.previousFilePaths ?? []);
  for (const sel of dossierSel.selected) {
    const files = projectDossierIntegration(sel.entry).files;
    for (const file of files) {
      const mode = file.injectionMode;
      if (mode !== "verbatim") continue;
      const content = getDossierFileContent(sel.entry.class, sel.entry.id, file.path);
      if (content === null) {
        throw new Error(
          `[dossiers] verbatim-missing ${sel.entry.id}: file '${file.path}' was requested verbatim but cannot be read from data/dossiers/${sel.entry.class}/${sel.entry.id}/`,
        );
      }
      // Dossier files live under data/dossiers/<id>/components/<path-in-project>.
      // `resolveDossierFilePath` translates the staging path to the path the
      // user project expects (UI components keep `components/`, API routes
      // move to `app/api/`, middleware/instrumentation/sentry-config land at
      // root). See `dossiers/output-path.ts` for the rotorsaks-historik.
      const outputPath = file.outputPath;
      // On follow-up / auto-repair the file is already in the user's
      // project — re-shipping the full CodeProject block wastes ~2-5k
      // chars and tempts the LLM to return it unchanged when its real
      // work is elsewhere. Emit a short pointer instead; the
      // verbatim-policy layer still restores the canonical content at
      // save time if the model rewrote it.
      if (opts.generationMode === "followUp" && existingFilePaths.has(outputPath)) {
        skippedExistingFiles.push({
          dossierId: sel.entry.id,
          dossierLabel: sel.entry.label,
          outputPath,
        });
        continue;
      }
      // H13: a follow-up save installs server/shared verbatim files before
      // its import check (`finalize-merge.ts`, previous-files branch), so the
      // prompt carries their contract instead of the body. The content read
      // above still runs: installation needs the same readable file. A first
      // build keeps the body (its import check runs before the install), and
      // so does any file without a contract line.
      const contract =
        opts.generationMode === "followUp"
          ? getFollowUpInstalledFileContract(sel.entry.id, file)
          : null;
      if (contract) {
        installedFiles.push({
          dossierId: sel.entry.id,
          dossierLabel: sel.entry.label,
          outputPath,
          contract,
        });
        continue;
      }
      const ext = (outputPath.split(".").pop() ?? "ts").toLowerCase();
      const fence =
        ext === "tsx" || ext === "ts" || ext === "js" || ext === "jsx" || ext === "css"
          ? ext
          : "text";
      verbatimFiles.push({
        dossierId: sel.entry.id,
        dossierLabel: sel.entry.label,
        relPath: file.path,
        outputPath,
        fence,
        content: content.trimEnd(),
      });
    }
  }
  if (verbatimFiles.length > 0) {
    parts.push(
      "## Dossier Files To Emit Verbatim",
      "",
      "The following files come from selected dossiers and **MUST appear in your CodeProject output exactly as written below**. Do not paraphrase, refactor, rename, or remove any line — these contain integration glue or safety wrappers (auth, webhooks, SDK init, SSR-safe 3D shells) where deviation breaks the integration or runtime safety. Adjust only environment-variable comments if the user already provided a replacement value.",
      "",
      "Files marked **VERBATIM** below MUST be emitted exactly as shown. Any modification will be silently restored to the canonical version on save. If you need to ADAPT behavior, use a separate file or wrap the verbatim component.",
      "",
      "Emit one CodeProject block per file with the exact path shown.",
      "",
    );
    for (const vf of verbatimFiles) {
      parts.push(`### From \`${vf.dossierId}\` (${vf.dossierLabel}) → \`${vf.outputPath}\``);
      parts.push("");
      parts.push("```" + vf.fence + ` file="${vf.outputPath}"`);
      parts.push(vf.content);
      parts.push("```");
      parts.push("");
    }
  }
  if (installedFiles.length > 0) {
    parts.push(
      "## Dossier Files Installed Automatically",
      "",
      "The pipeline writes these dossier files into the project byte for byte when it saves this version. Do NOT emit them: anything you write at these paths is replaced. Wire your own code to the contract on each line, and do not add a second route for the same capability.",
      "",
    );
    for (const file of installedFiles) {
      parts.push(
        `- \`${file.outputPath}\` from \`${file.dossierId}\` (${file.dossierLabel}): ${file.contract}`,
      );
    }
    parts.push("");
  }
  parts.push(...renderCapabilitySurfaceOwnership(dossierSel, opts));

  if (skippedExistingFiles.length > 0) {
    parts.push(
      "## Dossier Verbatim Files Already in Project",
      "",
      "These verbatim dossier files exist in the previous version and are listed in `## Current Project Files` below. Do NOT re-emit them unless your change requires editing them — their canonical content is already deployed and will be restored automatically if you try to modify it in this pass.",
      "",
    );
    for (const vf of skippedExistingFiles) {
      parts.push(`- \`${vf.outputPath}\` — from \`${vf.dossierId}\` (${vf.dossierLabel})`);
    }
    parts.push("");
  }

  return parts;
}

/**
 * Plan 11 / open-question #12: when the follow-up was classified as
 * `capability-modify`, the upstream pipeline suppresses
 * `requestedDossierCapabilities` so the dossier-shell branch goes silent.
 * That alone would leave the LLM with no signal at all about the
 * referenced capability. This block restores the signal in a different
 * shape: it tells the model the user is pointing at an EXISTING on-page
 * element and that the right move is to mutate the existing scene file
 * (already present in the previous-files context) rather than emit a
 * fresh dossier shell on top of it.
 *
 * Rationale (Plan 01 smoke run B / chat `b71dafb3`):
 *
 *   "gör pricken till en kaffekopp som häller kaffe när jag nuddar
 *    den med musen"
 *
 *   - Capability detection fired `visual-3d` from "kaffekopp".
 *   - Without modify-reference detection the prompt was classified as
 *     `capability-add` → `selectDossiersForRequest` re-injected the
 *     `three-fiber-canvas` dossier shell + error-boundary on top of the
 *     working `floating-coffee-overlay.tsx`. The user saw the new shell
 *     render an empty canvas and thought the entire site broke.
 *
 *   - With this block the model gets the capability ids and the
 *     reference tokens that triggered the classification; combined with
 *     the previous-files context already supplied by the generation
 *     pipeline, that is enough for the model to locate the existing
 *     scene file and mutate it.
 */
export function renderCapabilityModifyHintBlock(
  hint: { capabilityIds: string[]; references: string[] } | null | undefined,
): string[] {
  if (!hint) return [];
  const capabilityIds = (hint.capabilityIds ?? []).filter(
    (id) => typeof id === "string" && id.trim().length > 0,
  );
  const references = (hint.references ?? []).filter(
    (ref) => typeof ref === "string" && ref.trim().length > 0,
  );
  if (capabilityIds.length === 0) return [];

  const capabilityList = capabilityIds.map((id) => `\`${id}\``).join(", ");
  const referenceList =
    references.length > 0
      ? references.map((ref) => `\`${ref}\``).join(", ")
      : '(no explicit token captured — the user used a generic deictic such as "den")';

  const parts: string[] = [];
  parts.push(
    "## Modify Existing Capability — Do NOT Re-Inject Dossier Shell",
    "",
    `The user is referring to an EXISTING on-page capability output. Detected capabilities: ${capabilityList}. Reference tokens that triggered this classification: ${referenceList}.`,
    "",
    "**What this means for your code output:**",
    "",
    "1. The previous version's files are listed in the file context further down — locate the scene/feature file that implements the referenced capability (e.g. for `visual-3d` look for `floating-*-overlay.tsx`, `*-canvas.tsx`, `*-scene.tsx`, `*-three.tsx`, or whatever component already mounts the dossier on the existing site).",
    "2. **Modify that existing file in place.** Emit it again as a CodeProject block at the same path with your behavioural change applied. Do not invent a new shell file alongside it.",
    "3. Do **not** emit a fresh dossier shell, error-boundary wrapper, or `Suspense` boilerplate — those already exist in the previous version. Re-emitting them would duplicate the mount and the user would see two copies (or a stale shell on top of the working one).",
    "4. Keep the rest of the previously-generated files intact unless the requested change forces a knock-on edit (e.g. updating `app/page.tsx` to pass a new prop).",
    "",
    "If you genuinely cannot find the existing capability file in the previous-files context, fall back to a minimal shell — but say so explicitly in the chat reply so the user knows the prior file was missing.",
    "",
  );
  return parts;
}
