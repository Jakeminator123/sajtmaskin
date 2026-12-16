/**
 * The build basis (byggunderlag): what the customer prepares before the first
 * build, saved as a draft per project and frozen as an immutable confirmed
 * row. Both live in `prompt_handoffs` (`src/lib/db/services/build-preparation.ts`),
 * no migration. The shapes here are the contract the start (PR C) and the
 * sketch (PR B) build against.
 */
import type { LibraryCompatibility, LibraryItemRef } from "@/lib/alina-library/contract";
import type { InitBuildChoices } from "@/lib/builder/init-build-choices";
import type { ThemeColors } from "@/lib/builder/theme-palette";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import type { SketchBasis } from "./sketch-basis";

/** Where the customer came in. Kept on the basis so a later step can tell the routes apart. */
export type PreparationEntry = "builder" | "guided-init" | "mail-quickstart" | "lab";

/** Who wrote a draft revision. Only the customer may confirm. */
export type PreparationAuthor = "customer" | "alina" | "prefill";

export type PreparationRegisterAddressSuggestion = {
  street: string;
  postalCode: string;
  city: string;
  source: "register";
  /** Never confirmed automatically: the confirmed facts come only from `project_data.meta.business` (B9). */
  status: "unconfirmed";
};

export const MAX_SOURCE_PHOTOS = 6;

/** Approved project copies only. Never persist links to unapproved candidates or web text. */
export type SourcePhoto = { id: string | number; url: string; sourceKey: string; hero?: true };

export type PreparationBasisV1 = {
  sourcePhotos?: SourcePhoto[];
  version: 1;
  entry: PreparationEntry;
  /** The customer's order text, at most `PREPARATION_PROMPT_MAX_CHARS`. */
  prompt: string;
  /** Validated with `guidedBuildChoicesSchema` (pageCount at most 3). */
  choices: InitBuildChoices;
  theme: { designThemePreset: string | null; themeColors: ThemeColors | null };
  /** What the customer confirmed in their own words. */
  requirements: { goals: string[]; tone: string | null; include: string[]; exclude: string[] };
  /** Alina's unconfirmed suggestions. Never reach the build in L2. */
  suggestions: { id: string; text: string; by: "alina" }[];
  factSuggestions: { registerAddress: PreparationRegisterAddressSuggestion | null };
  /** The lab's library sketch, or `null` (`./sketch-basis`). Reaches the build from L4 PR F (`planSketchBuild`). */
  sketch: SketchBasis;
};

/** The project's confirmed facts at confirmation, read from `project_data.meta.business` only. */
export type PreparationFacts = {
  business: BusinessFactsPersisted | null;
  lastSetAt: string | null;
};

/** The pointer from the draft to its latest confirmation (row 2). */
export type PreparationConfirmation = {
  revision: number;
  /** The basis digest of the confirmed revision: equal to the draft's digest while nothing changed. */
  digest: string;
  /** Id of the immutable confirmed row. */
  id: string;
  /** The client's `x-build-request-id` that claimed this confirmation for a build, if any. */
  startedBy: string | null;
};

/** Row 1: one draft per project, mutable, never consumed. */
export type PreparationDraftPayload = {
  v: 1;
  /** 1 at the first save, +1 per accepted save. */
  revision: number;
  /** `preparationDigest(basis)` for this revision. */
  digest: string;
  basis: PreparationBasisV1;
  /** The client's id for the save that wrote this revision: the same id resent is idempotent. */
  lastSaveId: string;
  updatedBy: PreparationAuthor;
  /** ISO time, the server's clock. */
  updatedAt: string;
  confirmed: PreparationConfirmation | null;
};

/**
 * The transport the build start uses. L2 starts through `InitBuildChoices`
 * (`"init-choices"`); the agent's `start_build` order (`"agent-order"`) is the
 * sketch's transport (PR B, L4). Each has its own limits.
 */
export type CapacityTransport = "init-choices" | "agent-order";

export type CapacityItemKey =
  | "pages"
  | "softFunctions"
  | "effects"
  | "hardConnections"
  | "components"
  | "orderText"
  /** `init-choices` with a sketch (L4 PR F): what the sketch build's plan reports besides pages, functions and connections. */
  | "sketch"
  /** The sketch's frozen sources (L4 PR E): parts that travel only as structure or description. Only with sources. */
  | "sources";

export type CapacityItem = {
  key: CapacityItemKey;
  /** The transport's limit, `null` when the class has none. */
  limit: number | null;
  requested: number;
  outcome: "fits" | "deferred" | "reduced" | "rejected";
  /** The ids that are deferred, reduced or rejected (empty when everything fits). */
  ids: string[];
  /** Swedish, shown to the customer before confirming. */
  customerText: string;
};

export type CapacityReport = {
  transport: CapacityTransport;
  items: CapacityItem[];
  /** `preparationDigest({ transport, items })`: the customer acknowledges exactly this report. */
  digest: string;
};

/**
 * How the build may use a sketch part's library source (L4 PR E, contract §3):
 * `reference` = the code is a model in the build prompt; `structure` = title,
 * file names and exports, no code; `none` = built from the part's title and note.
 */
export type SourceUse = "reference" | "structure" | "none";

/**
 * One library item a sketch part is built from, as read at confirmation.
 * Digests and facts only: the code itself is never stored in the row, so
 * licensed source stays out of the database.
 */
export type FrozenSourceV1 = {
  /** `@registry/name`. */
  item: string;
  /** The normalised ref the item was read with (`normalizeLibraryRef`). */
  ref: LibraryItemRef;
  /** `catalogue`: Sajtmaskin's own registries; `studio`: the library (Shadcn Registry Studio). */
  provider: "catalogue" | "studio";
  type: string | null;
  /** sha256 of the sorted `[key, sha256(content)]` pairs of `fileDigests`: the item's identity (Studio has no versions). */
  contentDigest: string;
  /** sha256 per file: own files by path, registry dependency files as `<item>#<path>`. */
  fileDigests: Record<string, string>;
  npm: string[];
  registryDependencies: string[];
  license: string | null;
  compatibility: LibraryCompatibility;
  /** False when a registry dependency came back without files; the seed says so. */
  complete: boolean;
  warnings: string[];
  use: SourceUse;
  /** Swedish, for the customer and the receipt. */
  reason: string;
  /** Characters of the item's own files: what `reference` puts in the build prompt. */
  chars: number;
};

export type FrozenSourcesV1 = {
  v: 1;
  /** One per distinct item, in the sketch's page order (the order the budget is spent in). */
  items: FrozenSourceV1[];
  /** `preparationDigest` of the items' `[item, contentDigest, use]`: part of the confirmation id. */
  digest: string;
  /** The source budget the `reference` items were fitted into. */
  budgetChars: number;
};

/** Row 2: an immutable confirmation. */
export type ConfirmedPreparationPayload = {
  v: 1;
  revision: number;
  /** The basis digest of the revision (same value as the draft's `digest`). */
  digest: string;
  /**
   * `preparationDigest({ basis, facts })`: binds the facts snapshot to the
   * confirmation. With frozen sources also their digest
   * (`{ basis, facts, sources: sources.digest }`), so changed sources give a
   * new confirmation; without them the formula is unchanged.
   */
  confirmationDigest: string;
  basis: PreparationBasisV1;
  facts: PreparationFacts;
  capacity: CapacityReport;
  /** The sketch's sources, read at confirmation (L4 PR E). Absent without a sketch with sources, and on older rows. */
  sources?: FrozenSourcesV1;
  confirmedAt: string;
  confirmedBy: "customer";
};

/** What a claimed start builds from: row 2 as confirmed, nothing from the client. */
export type FrozenPreparation = {
  id: string;
  revision: number;
  digest: string;
  confirmationDigest: string;
  basis: PreparationBasisV1;
  facts: PreparationFacts;
  capacity: CapacityReport;
  /** The frozen sources; `claimPreparationStart` always sets it, `null` without any. */
  sources?: FrozenSourcesV1 | null;
  confirmedAt: string;
};
