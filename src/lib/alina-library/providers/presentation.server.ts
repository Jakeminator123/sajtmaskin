/**
 * The two tools through which Alina hands structured results to the app:
 * `present_proposals` (cards in front of the customer) and
 * `write_build_directive` (the exact order for the code generation chain).
 *
 * No text parsing: the arguments are validated with zod, every library item
 * is looked up by the server (`readLibraryItemFacts`), and the result is
 * emitted as an event. The model gets a compact verdict back, so it can swap
 * out an id the library does not have.
 */
import { z } from "zod";
import {
  LIBRARY_DIRECTIVE_ACTIONS,
  LIBRARY_LIMITS,
  libraryItemId,
  type LibraryBuildDirective,
  type LibraryDirectiveStep,
  type LibraryItemFacts,
  type LibraryItemRef,
  type LibraryProposal,
} from "../contract";
import { normalizeLibraryRef, readLibraryItemFacts } from "../library-facts.server";
import { SKETCH_EFFECT_IDS } from "../sketch/model";
import type { LibraryFunctionTool, LibraryToolContext, LibraryToolProvider, LibraryToolResult } from "../tool-provider";

export const PRESENT_PROPOSALS_TOOL = "present_proposals";
export const WRITE_DIRECTIVE_TOOL = "write_build_directive";

const FACT_CONCURRENCY = 4;
const PRESET_MAX_CHARS = 8_000;
const REGISTRY_PATTERN = "^@?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$";
const NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$";
const STYLE_PATTERN = "^[A-Za-z0-9][A-Za-z0-9-]{0,59}$";
const ROUTE_PATTERN = "^(\\*|/[^\\s?#]{0,119})$";
const PART_PATTERN = "^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$";
const CAPABILITY_PATTERN = "^[a-z0-9][a-z0-9-]{1,63}$";
const NPM_PATTERN = "^(@[A-Za-z0-9][\\w.-]*/)?[A-Za-z0-9][\\w.-]*(@[^\\s]{1,40})?$";

const refFields = {
  registry: z.string().trim().regex(new RegExp(REGISTRY_PATTERN)),
  name: z.string().trim().regex(new RegExp(NAME_PATTERN)),
  style: z.string().trim().regex(new RegExp(STYLE_PATTERN)).nullish(),
};
const refSchema = z.strictObject(refFields);
const textList = (max: number, items: number) => z.array(z.string().trim().min(1).max(max)).max(items);

const proposalItemSchema = z.strictObject({
  ...refFields,
  title: z.string().trim().min(1).max(80),
  why: z.string().trim().min(1).max(400),
  placement: z.string().trim().max(160).nullish(),
  adaptations: textList(200, 6).optional(),
});

export const presentProposalsSchema = z.strictObject({
  items: z.array(proposalItemSchema).min(1).max(LIBRARY_LIMITS.maxProposals),
});

const stepSchema = z
  .strictObject({
    route: z.string().trim().regex(new RegExp(ROUTE_PATTERN)),
    placement: z.string().trim().min(1).max(200),
    action: z.enum(LIBRARY_DIRECTIVE_ACTIONS),
    source: refSchema.nullish(),
    instruction: z.string().trim().min(1).max(2_000),
    adaptations: textList(200, 8).optional(),
    dependencies: z.array(z.string().trim().regex(new RegExp(NPM_PATTERN))).max(20).optional(),
    part: z.string().trim().regex(new RegExp(PART_PATTERN)).nullish(),
    effects: z.array(z.enum(SKETCH_EFFECT_IDS)).max(SKETCH_EFFECT_IDS.length).optional(),
    capabilityId: z.string().trim().regex(new RegExp(CAPABILITY_PATTERN)).nullish(),
  })
  .superRefine((step, context) => {
    if (step.action === "effect" && !step.effects?.length) {
      context.addIssue({ code: "custom", path: ["effects"], message: "ett effektsteg behöver minst en effekt." });
    }
  });

export const writeDirectiveSchema = z.strictObject({
  summary: z.string().trim().min(1).max(400),
  steps: z.array(stepSchema).min(1).max(LIBRARY_LIMITS.maxDirectiveSteps),
  design: z
    .strictObject({
      notes: z.string().trim().max(1_000).nullish(),
      preset: z
        .record(z.string(), z.unknown())
        .refine((preset) => JSON.stringify(preset).length <= PRESET_MAX_CHARS, {
          message: `förinställningen får vara högst ${PRESET_MAX_CHARS} tecken.`,
        })
        .nullish(),
    })
    .nullish(),
  deferred: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(120),
        capabilityId: z.string().trim().min(1).max(80).nullish(),
        reason: z.string().trim().min(1).max(400),
      }),
    )
    .max(8)
    .optional(),
});

const refJsonSchema = {
  registry: { type: "string", pattern: REGISTRY_PATTERN, description: "Namespace, e.g. @shadcn, @magicui, @tailark-oss." },
  name: { type: "string", pattern: NAME_PATTERN, description: "Exact item name from a lookup." },
  style: {
    type: "string",
    pattern: STYLE_PATTERN,
    description: "Style; new-york-v4 for @shadcn, radix-nova for @reui. Omit for other registries.",
  },
};

const TOOLS: LibraryFunctionTool[] = [
  {
    type: "function",
    function: {
      name: PRESENT_PROPOSALS_TOOL,
      description:
        "Show the customer 2–4 real alternatives as cards. Each item must be an exact id you got from a lookup. " +
        "The server reads the facts itself and tells you which ids exist; replace missing ones and call again. " +
        "Write title, why and placement in Swedish for this customer.",
      parameters: {
        type: "object",
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: LIBRARY_LIMITS.maxProposals,
            items: {
              type: "object",
              properties: {
                ...refJsonSchema,
                title: { type: "string", maxLength: 80, description: "Short Swedish card title." },
                why: { type: "string", maxLength: 400, description: "Swedish reason for this customer." },
                placement: { type: "string", maxLength: 160, description: 'Where it would go, e.g. "Startsidan, under hero".' },
                adaptations: {
                  type: "array",
                  maxItems: 6,
                  items: { type: "string", maxLength: 200 },
                  description: "What has to change before it fits the site, in Swedish.",
                },
              },
              required: ["registry", "name", "title", "why"],
              additionalProperties: false,
            },
          },
        },
        required: ["items"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: WRITE_DIRECTIVE_TOOL,
      description:
        "Write the build directive for the code generation chain, only after the customer chose or agreed, or asked " +
        "for it. Each step is self-contained: route, placement, action, library source (or null), instruction. " +
        "The server validates it strictly and reads every source from the library.",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", maxLength: 400, description: "One or two Swedish sentences the customer can read." },
          steps: {
            type: "array",
            minItems: 1,
            maxItems: LIBRARY_LIMITS.maxDirectiveSteps,
            items: {
              type: "object",
              properties: {
                route: { type: "string", pattern: ROUTE_PATTERN, description: 'Route on the site, e.g. "/" or "/priser"; "*" for the whole site.' },
                placement: { type: "string", maxLength: 200, description: "Where on the route, in plain words." },
                action: { type: "string", enum: [...LIBRARY_DIRECTIVE_ACTIONS] },
                source: {
                  anyOf: [
                    {
                      type: "object",
                      properties: refJsonSchema,
                      required: ["registry", "name"],
                      additionalProperties: false,
                    },
                    { type: "null" },
                  ],
                  description: "The library item to build from, or null.",
                },
                instruction: { type: "string", maxLength: 2_000, description: "Self-contained instruction to the code model." },
                adaptations: { type: "array", maxItems: 8, items: { type: "string", maxLength: 200 } },
                dependencies: {
                  type: "array",
                  maxItems: 20,
                  items: { type: "string", pattern: NPM_PATTERN },
                  description: "npm packages the step needs.",
                },
                part: {
                  anyOf: [{ type: "string", pattern: PART_PATTERN }, { type: "null" }],
                  description: "Id of the sketch part the step builds (p1, p2 …), or null outside a sketch.",
                },
                effects: {
                  type: "array",
                  items: { type: "string", enum: [...SKETCH_EFFECT_IDS] },
                  description: "Effect ids the step carries. Required for action effect.",
                },
                capabilityId: {
                  anyOf: [{ type: "string", pattern: CAPABILITY_PATTERN }, { type: "null" }],
                  description: "Capability id for action capability, exactly as a lookup gave it.",
                },
              },
              required: ["route", "placement", "action", "instruction"],
              additionalProperties: false,
            },
          },
          design: {
            type: "object",
            properties: {
              notes: { type: "string", maxLength: 1_000, description: "Shared design choices in Swedish." },
              preset: { type: "object", description: "A preset from library_create_design_preset, when one was made." },
            },
            additionalProperties: false,
          },
          deferred: {
            type: "array",
            maxItems: 8,
            description: "Things left for a later step, e.g. connections that need an external account.",
            items: {
              type: "object",
              properties: {
                title: { type: "string", maxLength: 120 },
                capabilityId: { anyOf: [{ type: "string", maxLength: 80 }, { type: "null" }] },
                reason: { type: "string", maxLength: 400, description: "Swedish reason the customer can read." },
              },
              required: ["title", "reason"],
              additionalProperties: false,
            },
          },
        },
        required: ["summary", "steps"],
        additionalProperties: false,
      },
    },
  },
];

/** A zod issue as a Swedish line the model can act on. */
export function issueText(issue: z.ZodError["issues"][number]): string {
  const path = issue.path.length ? issue.path.map(String).join(".") : "argumenten";
  switch (issue.code) {
    case "invalid_type":
      return `${path}: saknas eller har fel typ (väntade ${issue.expected}).`;
    case "too_small":
      return `${path}: för kort eller för få (minst ${String(issue.minimum)}).`;
    case "too_big":
      return `${path}: för långt eller för många (högst ${String(issue.maximum)}).`;
    case "invalid_format":
      return `${path}: ogiltigt format.`;
    case "invalid_value":
      return `${path}: måste vara ett av ${issue.values.map(String).join(", ")}.`;
    case "unrecognized_keys":
      return `${path}: okända fält ${issue.keys.join(", ")}.`;
    case "custom":
      return `${path}: ${issue.message}`;
    default:
      return `${path}: ogiltigt värde.`;
  }
}

function invalid(problems: string[], summary: string): LibraryToolResult {
  return { ok: false, value: { ok: false, problems: problems.slice(0, 12) }, summary };
}

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function toRef(input: { registry: string; name: string; style?: string | null }): LibraryItemRef {
  return normalizeLibraryRef({ registry: input.registry, name: input.name, ...(input.style && { style: input.style }) });
}

/** Facts per unique id, read with bounded concurrency. */
async function readFacts(refs: LibraryItemRef[], context: LibraryToolContext): Promise<Map<string, LibraryItemFacts>> {
  const unique = [...new Map(refs.map((ref) => [`${libraryItemId(ref)}@${ref.style ?? ""}`, ref])).entries()];
  const facts = await mapLimited(unique, FACT_CONCURRENCY, ([, ref]) => readLibraryItemFacts(ref, context.signal));
  return new Map(unique.map(([key], index) => [key, facts[index]]));
}

function factsKey(ref: LibraryItemRef): string {
  return `${libraryItemId(ref)}@${ref.style ?? ""}`;
}

async function presentProposals(args: Record<string, unknown>, context: LibraryToolContext): Promise<LibraryToolResult> {
  const parsed = presentProposalsSchema.safeParse(args);
  if (!parsed.success) return invalid(parsed.error.issues.map(issueText), "Förslagen var ogiltiga");

  const seen = new Set<string>();
  const items = parsed.data.items.flatMap((item) => {
    const ref = toRef(item);
    const id = libraryItemId(ref);
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ item, ref, id }];
  });
  const facts = await readFacts(items.map(({ ref }) => ref), context);
  const proposals: LibraryProposal[] = items.map(({ item, ref, id }) => ({
    id,
    ref,
    title: item.title,
    why: item.why,
    placement: item.placement?.trim() || null,
    adaptations: item.adaptations ?? [],
    facts: facts.get(factsKey(ref))!,
  }));
  context.emit({ type: "proposals", proposals });

  const missing = proposals.filter((proposal) => !proposal.facts.exists).map((proposal) => proposal.id);
  return {
    ok: true,
    value: {
      shown: proposals.length,
      items: proposals.map((proposal) => ({
        id: proposal.id,
        exists: proposal.facts.exists,
        compatibility: proposal.facts.compatibility,
        reasons: proposal.facts.compatibilityReasons.slice(0, 3),
      })),
      ...(missing.length && {
        next: `Biblioteket saknar ${missing.join(", ")}. Byt ut dem mot riktiga id:n ur dina uppslag och anropa present_proposals igen.`,
      }),
      ...(parsed.data.items.length !== proposals.length && { note: "Dubbletter togs bort." }),
    },
    summary: `${proposals.length} förslag visade${missing.length ? `, ${missing.length} saknas i biblioteket` : ""}`,
  };
}

async function writeDirective(
  args: Record<string, unknown>,
  context: LibraryToolContext,
  sketchRevision: () => number | null,
): Promise<LibraryToolResult> {
  const parsed = writeDirectiveSchema.safeParse(args);
  if (!parsed.success) return invalid(parsed.error.issues.map(issueText), "Byggdirektivet var ogiltigt");

  const steps = parsed.data.steps.map((step) => ({ step, ref: step.source ? toRef(step.source) : null }));
  const facts = await readFacts(steps.flatMap(({ ref }) => (ref ? [ref] : [])), context);
  const problems = steps.flatMap(({ ref }, index) => {
    const found = ref ? facts.get(factsKey(ref)) : null;
    return ref && found && !found.exists
      ? [`steps.${index}.source: ${libraryItemId(ref)} finns inte i biblioteket (${found.compatibilityReasons[0] ?? "okänd orsak"}).`]
      : [];
  });
  if (problems.length) return invalid(problems, "Byggdirektivet pekade på poster som saknas");

  const directive: LibraryBuildDirective = {
    version: 1,
    summary: parsed.data.summary,
    steps: steps.map(({ step, ref }): LibraryDirectiveStep => {
      const stepFacts = ref ? (facts.get(factsKey(ref)) ?? null) : null;
      return {
        target: { route: step.route, placement: step.placement, action: step.action },
        source: ref,
        instruction: step.instruction,
        adaptations: step.adaptations ?? [],
        dependencies: [...new Set([...(step.dependencies ?? []), ...(stepFacts?.dependencies ?? [])])],
        facts: stepFacts,
        part: step.part ?? null,
        effects: [...new Set(step.effects ?? [])],
        capabilityId: step.capabilityId ?? null,
      };
    }),
    design: { notes: parsed.data.design?.notes?.trim() || null, preset: parsed.data.design?.preset ?? null },
    deferred: (parsed.data.deferred ?? []).map((entry) => ({
      title: entry.title,
      capabilityId: entry.capabilityId ?? null,
      reason: entry.reason,
    })),
    sketchRevision: sketchRevision(),
  };
  context.emit({ type: "directive", directive });
  return {
    ok: true,
    value: { ok: true, steps: directive.steps.length, deferred: directive.deferred.length, note: "Byggdirektivet visas för kunden." },
    summary: `Byggdirektiv med ${directive.steps.length} steg`,
  };
}

export interface PresentationProviderOptions {
  /** Revision of the sketch as it stands when the directive is written; null without a sketch. */
  sketchRevision: () => number | null;
}

export function createPresentationToolProvider(options: PresentationProviderOptions): LibraryToolProvider {
  return {
    id: "presentation",
    async tools() {
      return TOOLS;
    },
    async run(name, args, context) {
      if (name === PRESENT_PROPOSALS_TOOL) return presentProposals(args, context);
      if (name === WRITE_DIRECTIVE_TOOL) return writeDirective(args, context, options.sketchRevision);
      return { ok: false, value: { error: `Okänt verktyg: ${name}` }, summary: `Okänt verktyg ${name}` };
    },
  };
}
