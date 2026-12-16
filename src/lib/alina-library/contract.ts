/**
 * Shared contract for Alina's component library ("registerbiblioteket").
 *
 * The library is the Shadcn Registry Studio MCP server (about 10 500 registry
 * items with source, docs, design options and Sajtmaskin dossier metadata).
 * Alina reaches it as client-supplied function tools on the OpenClaw gateway's
 * chat completions endpoint: the app executes each tool call against the
 * library and returns the result, so every lookup is visible to the app.
 *
 * Client-safe: types and limits only, no server imports.
 */

import type { LibrarySketch } from "./sketch/model";

/** Exact pointer to one registry item. `style` only matters for `@shadcn`. */
export interface LibraryItemRef {
  /** Namespace such as `@shadcn`, `@magicui`, `@reui`. */
  registry: string;
  name: string;
  style?: string;
}

export type LibraryCompatibility = "candidate" | "needs-adaptation" | "incompatible" | "unknown";

/** Facts the server read from the library itself. Never taken from the model. */
export interface LibraryItemFacts {
  /** False when the library could not return the item: the card says so. */
  exists: boolean;
  type: string | null;
  description: string | null;
  fileCount: number;
  /** Paths of the item's own files, in registry order. */
  files: string[];
  /** npm packages the item declares. */
  dependencies: string[];
  /** Other registry items the item declares. */
  registryDependencies: string[];
  license: string | null;
  /** Official item whose structured Studio metadata points at the upstream repository license. */
  verifiedShadcnItem?: string;
  sourceUrl: string | null;
  compatibility: LibraryCompatibility;
  /** Why the static check landed where it did, in the library's own words. */
  compatibilityReasons: string[];
}

/** One suggestion Alina puts in front of the customer before anything is added. */
export interface LibraryProposal {
  /** `@registry/name`, unique within one answer. */
  id: string;
  ref: LibraryItemRef;
  /** Short Swedish title for the card. */
  title: string;
  /** Alina's reason, in Swedish, for this customer. */
  why: string;
  /** Where it would go, e.g. "Startsidan, under hero". */
  placement: string | null;
  /** What has to change before it fits the site. */
  adaptations: string[];
  facts: LibraryItemFacts;
}

export const LIBRARY_DIRECTIVE_ACTIONS = ["add", "replace", "restyle", "effect", "capability"] as const;
export type LibraryDirectiveAction = (typeof LIBRARY_DIRECTIVE_ACTIONS)[number];

/** One exact instruction for the code generation chain. */
export interface LibraryDirectiveStep {
  target: {
    /** Route on the customer site, e.g. `/` or `/priser`. */
    route: string;
    /** Where on the route, in plain words. */
    placement: string;
    action: LibraryDirectiveAction;
  };
  /** The library item to build from; null for a step without a library source. */
  source: LibraryItemRef | null;
  /** Self-contained instruction to the code model. */
  instruction: string;
  adaptations: string[];
  /** npm packages the step needs declared in the customer project. */
  dependencies: string[];
  /** Server-read facts for `source`; null when there is none. */
  facts: LibraryItemFacts | null;
  /** Id of the sketch part the step builds (`data-sajtmaskin-part`); null outside a sketch. */
  part: string | null;
  /** Effect ids the step carries, e.g. `scroll-parallax`. They go into the site's effect manifest. */
  effects: string[];
  /** The capability the step adds (Sajtmaskin's capability catalogue id), for action `capability`. */
  capabilityId?: string | null;
}

/** Something on the sketch that is not built in this order, e.g. a connection that needs an account. */
export interface LibraryDirectiveDeferred {
  title: string;
  capabilityId: string | null;
  /** Swedish reason the customer can read. */
  reason: string;
}

/**
 * Alina's build directive ("byggdirektiv"): the exact order she hands to the
 * LLM chain once she has looked things up and the customer has agreed.
 */
export interface LibraryBuildDirective {
  version: 1;
  /** One or two Swedish sentences the customer can read. */
  summary: string;
  steps: LibraryDirectiveStep[];
  /** Shared design choices (typeface, colour, radius) when Alina settled any. */
  design: { notes: string | null; preset: Record<string, unknown> | null };
  /** Left for a later, separate step (connections with external accounts and keys). */
  deferred: LibraryDirectiveDeferred[];
  /** Revision of the sketch the directive was compiled from; null when Alina wrote it freely. */
  sketchRevision: number | null;
}

export const LIBRARY_LIMITS = {
  /** Gateway rounds per customer question. */
  maxRounds: 10,
  /** Library tool calls per customer question. */
  maxToolCalls: 24,
  /** Characters of one tool result handed back to the model. */
  maxToolResultChars: 24_000,
  maxProposals: 6,
  maxDirectiveSteps: 8,
  maxQuestionChars: 4_000,
} as const;

export const LIBRARY_LANES = ["fast", "balanced", "strong"] as const;
export type LibraryLane = (typeof LIBRARY_LANES)[number];

/** One library lookup, shown in the lab's "Visa vad som hände" view. */
export interface LibraryTraceEvent {
  round: number;
  tool: string;
  args: unknown;
  ok: boolean;
  ms: number;
  /** Size of the full result before truncation. */
  bytes: number;
  truncated: boolean;
  /** One line a person can read, e.g. "12 träffar i @shadcn, @magicui". */
  summary: string;
}

export interface LibraryUsage {
  lane: LibraryLane;
  rounds: number;
  toolCalls: number;
  promptTokens: number;
  completionTokens: number;
  ms: number;
}

/** A sketch change as Alina's sketch tools emit it during a turn. */
export interface LibrarySketchChange {
  type: "sketch";
  sketch: LibrarySketch;
  label: string;
}

/** The events a turn emits; the chat route stamps the request's `baseRevision` on each sketch change. */
export type LibraryTurnEvent = Exclude<LibraryChatEvent, { type: "sketch" }> | LibrarySketchChange;

/**
 * NDJSON events streamed by `POST /api/admin/alina-library/chat`.
 * `session` carries the ticket for the next question; null means the
 * conversation cannot be continued and the next question starts a new one.
 * A question that ends without `done` also ends its conversation.
 * `sketch` carries the build basis revision the question was asked from
 * (`LibraryChatRequest.baseRevision`), so the lab can tell a late change from
 * a fresh one: a change from an older revision becomes a proposal.
 */
export type SourcePhotoOffer = {
  pageUrl: string;
  photos: {
    url: string; sourceKey: string; alt: string; recommended: boolean;
    larger?: { url: string; sourceKey: string }[];
  }[];
};

export type LibraryChatEvent =
  | ({ type: "source_photos" } & SourcePhotoOffer)
  | { type: "session"; session: string | null }
  | { type: "round"; round: number }
  | { type: "source_approval"; url: string }
  | { type: "source_contact"; host: string; email?: string; phone?: string }
  | { type: "trace"; event: LibraryTraceEvent }
  | {
      type: "proposals";
      proposals: LibraryProposal[];
      /** The customer's preparation (L5c PR N): the draft revision the question was asked from. Absent in the lab. */
      baseRevision?: number | null;
    }
  | { type: "directive"; directive: LibraryBuildDirective }
  | (LibrarySketchChange & { baseRevision: number | null })
  | { type: "answer"; text: string }
  | { type: "done"; usage: LibraryUsage }
  | { type: "error"; message: string };

export interface LibraryChatRequest {
  /** The admin's new message. */
  question: string;
  /** Session ticket from an earlier `session` event; omit to start a new conversation. */
  session?: string;
  lane?: LibraryLane;
  /** Optional project context Alina should design for (free text, max 4 000 chars). */
  project?: string;
  /** The sketch on the workbench, when there is one. Alina reads and changes it through her sketch tools. */
  sketch?: LibrarySketch;
  /**
   * The build basis revision the sketch was read from when the question was
   * asked (`GET /api/projects/[id]/preparation`); null before the project's
   * first draft or without a project. Echoed on every `sketch` event.
   */
  baseRevision?: number | null;
}

/** Answer of `GET /api/admin/alina-library/status`. */
export interface LibraryStatus {
  configured: boolean;
  reachable: boolean;
  serverName: string | null;
  serverVersion: string | null;
  tools: { name: string; title: string | null; description: string }[];
  /** Reason in Swedish when `reachable` is false. */
  problem: string | null;
}

/**
 * Answer of `GET /api/admin/alina-library/item?registry=&name=&style=`:
 * the item's real source plus everything a preview needs to resolve imports.
 */
export interface LibraryItemSource {
  ref: LibraryItemRef;
  facts: LibraryItemFacts;
  files: { path: string; content: string; type: string | null }[];
  /** Files of registry dependencies, resolved transitively. `item` is `@registry/name`. */
  dependencyFiles: { item: string; path: string; content: string }[];
  /** Every npm package the item and its registry dependencies declare. */
  npm: string[];
  /** Incomplete resolution, missing items and the like, in the library's words. */
  warnings: string[];
}

export function libraryItemId(ref: LibraryItemRef): string {
  return `${ref.registry}/${ref.name}`;
}
