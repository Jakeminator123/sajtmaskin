import {
  getCustomerInitBuildChoices,
  storedInitBuildChoicesSchema,
  type InitBuildChoices,
} from "./init-build-choices";
import { CANONICAL_MODEL_IDS, type CanonicalModelId } from "@/lib/models/catalog";

const STORAGE_KEY = "sajtmaskin:pending-builder-draft";
const MAX_AGE_MS = 30 * 60 * 1000;
const MAX_TEXT_CHARS = 20_000;

export type PendingBuilderDraft = {
  text: string;
  returnTo: string;
  /** Public http(s) URLs only. Local `File` objects are not serializable. */
  attachmentUrls: string[];
  savedAt: number;
  /**
   * SM-144: the customer's own Byggval for the first build. Absent when they
   * were still the defaults, and in drafts saved before this field existed.
   */
  initBuildChoices?: InitBuildChoices;
  /** SM-144: the level the customer chose for the first build; absent for the default. */
  modelTier?: CanonicalModelId;
  /**
   * L5: the guest asked to prepare the build (byggunderlaget). After sign-in
   * the preparation opens again, and its first save uses `preparationSaveId`,
   * so a resent save writes the same revision. Such a draft may have no text.
   */
  preparationOpen?: true;
  preparationSaveId?: string;
};

const SAVE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The preparation fields as one pair: an open preparation always carries its save id. */
function readPreparationReturn(
  open: unknown,
  saveId: unknown,
): Pick<PendingBuilderDraft, "preparationOpen" | "preparationSaveId"> {
  if (open !== true || typeof saveId !== "string" || !SAVE_ID_PATTERN.test(saveId)) return {};
  return { preparationOpen: true, preparationSaveId: saveId };
}

/** The first build's choices a draft keeps (SM-144): only what the customer chose. */
export function pendingInitDraftChoices(
  customerModelTier?: CanonicalModelId | null,
): Pick<PendingBuilderDraft, "initBuildChoices" | "modelTier"> {
  const initBuildChoices = getCustomerInitBuildChoices();
  return {
    ...(initBuildChoices && { initBuildChoices }),
    ...(customerModelTier && { modelTier: customerModelTier }),
  };
}

function readModelTier(value: unknown): CanonicalModelId | undefined {
  return typeof value === "string" && (CANONICAL_MODEL_IDS as readonly string[]).includes(value)
    ? (value as CanonicalModelId)
    : undefined;
}

function readInitBuildChoices(value: unknown): InitBuildChoices | undefined {
  if (value === undefined) return undefined;
  const parsed = storedInitBuildChoicesSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function currentBuilderReturnTo(): string {
  if (typeof window === "undefined") return "/builder";
  const path = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return path.startsWith("/") ? path : "/builder";
}

export function googleOAuthStartHref(returnTo: string): string {
  return `/api/auth/google?redirect=${encodeURIComponent(returnTo)}`;
}

export function serializeAttachmentUrls(
  attachments?: Array<{ url?: string | null } | null> | null,
): string[] {
  if (!attachments?.length) return [];
  const urls: string[] = [];
  for (const attachment of attachments) {
    const url = typeof attachment?.url === "string" ? attachment.url.trim() : "";
    if (/^https?:\/\//i.test(url)) urls.push(url);
  }
  return urls;
}

function parseReturnTo(returnTo: string): URL | null {
  try {
    return new URL(returnTo, "https://sajtmaskin.local");
  } catch {
    return null;
  }
}

export function builderDraftMatchesContext(draftReturnTo: string, currentReturnTo: string): boolean {
  const draft = parseReturnTo(draftReturnTo);
  const current = parseReturnTo(currentReturnTo);
  if (!draft || !current) return false;
  if (draft.pathname !== current.pathname) return false;
  return (
    draft.searchParams.get("project") === current.searchParams.get("project") &&
    draft.searchParams.get("chatId") === current.searchParams.get("chatId")
  );
}

function readStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readPendingBuilderDraft(now: number = Date.now()): PendingBuilderDraft | null {
  const storage = readStorage();
  if (!storage) return null;
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingBuilderDraft>;
    const text = typeof parsed.text === "string" ? parsed.text : "";
    const returnTo = typeof parsed.returnTo === "string" ? parsed.returnTo : "";
    const savedAt = typeof parsed.savedAt === "number" ? parsed.savedAt : 0;
    const attachmentUrls = Array.isArray(parsed.attachmentUrls)
      ? parsed.attachmentUrls.filter(
          (url): url is string => typeof url === "string" && /^https?:\/\//i.test(url),
        )
      : [];
    const preparation = readPreparationReturn(parsed.preparationOpen, parsed.preparationSaveId);
    if ((!text.trim() && !preparation.preparationOpen) || !returnTo.startsWith("/") || now - savedAt > MAX_AGE_MS) {
      storage.removeItem(STORAGE_KEY);
      return null;
    }
    // A missing or unreadable choice field drops only that field, never the text.
    const initBuildChoices = readInitBuildChoices(parsed.initBuildChoices);
    const modelTier = readModelTier(parsed.modelTier);
    return {
      text, returnTo, attachmentUrls, savedAt,
      ...(initBuildChoices && { initBuildChoices }),
      ...(modelTier && { modelTier }),
      ...preparation,
    };
  } catch {
    storage.removeItem(STORAGE_KEY);
    return null;
  }
}

export function savePendingBuilderDraft(input: {
  text: string;
  returnTo?: string;
  attachmentUrls?: string[];
  now?: number;
  initBuildChoices?: InitBuildChoices;
  modelTier?: CanonicalModelId;
  preparationOpen?: true;
  preparationSaveId?: string;
}): PendingBuilderDraft | null {
  const storage = readStorage();
  if (!storage) return null;
  const text = input.text.trim().slice(0, MAX_TEXT_CHARS);
  const preparation = readPreparationReturn(input.preparationOpen, input.preparationSaveId);
  if (!text && !preparation.preparationOpen) return null;
  const initBuildChoices = readInitBuildChoices(input.initBuildChoices);
  const modelTier = readModelTier(input.modelTier);
  const draft: PendingBuilderDraft = {
    text,
    returnTo: input.returnTo?.trim() || currentBuilderReturnTo(),
    attachmentUrls: (input.attachmentUrls ?? []).filter((url) => /^https?:\/\//i.test(url)),
    savedAt: input.now ?? Date.now(),
    ...(initBuildChoices && { initBuildChoices }),
    ...(modelTier && { modelTier }),
    ...preparation,
  };
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    return null;
  }
  return draft;
}

export function touchPendingBuilderDraftReturnTo(returnTo: string): PendingBuilderDraft | null {
  const existing = readPendingBuilderDraft();
  if (!existing) return null;
  return savePendingBuilderDraft({
    text: existing.text,
    returnTo,
    attachmentUrls: existing.attachmentUrls,
    now: existing.savedAt,
    initBuildChoices: existing.initBuildChoices,
    modelTier: existing.modelTier,
    preparationOpen: existing.preparationOpen,
    preparationSaveId: existing.preparationSaveId,
  });
}

export function clearPendingBuilderDraft(): void {
  readStorage()?.removeItem(STORAGE_KEY);
}

export function consumeMatchingPendingBuilderDraft(
  currentReturnTo: string,
  now: number = Date.now(),
): PendingBuilderDraft | null {
  const draft = readPendingBuilderDraft(now);
  if (!draft || !builderDraftMatchesContext(draft.returnTo, currentReturnTo)) {
    return null;
  }
  clearPendingBuilderDraft();
  return draft;
}
