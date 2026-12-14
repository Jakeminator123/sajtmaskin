/**
 * The build basis (byggunderlag): what the customer prepares before the first
 * build, saved as a draft per project and frozen as an immutable confirmed
 * row. Both live in `prompt_handoffs` (`src/lib/db/services/build-preparation.ts`),
 * no migration. The shapes here are the contract the start (PR C) and the
 * sketch (PR B) build against.
 */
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

export type PreparationBasisV1 = {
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
  /** The lab's library sketch, or `null` (`./sketch-basis`). Does not reach the build in L2. */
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
  /** `init-choices` with a sketch: the start does not carry the sketch (L4 does). Deferred, never counted. */
  | "sketch";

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

/** Row 2: an immutable confirmation. */
export type ConfirmedPreparationPayload = {
  v: 1;
  revision: number;
  /** The basis digest of the revision (same value as the draft's `digest`). */
  digest: string;
  /** `preparationDigest({ basis, facts })`: binds the facts snapshot to the confirmation. */
  confirmationDigest: string;
  basis: PreparationBasisV1;
  facts: PreparationFacts;
  capacity: CapacityReport;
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
  confirmedAt: string;
};
