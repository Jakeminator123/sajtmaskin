import { FEATURES, SECRETS } from "@/lib/config";
import type { BuildSpec } from "@/lib/gen/build-spec";
import { OPENING_PHOTO_SLOT_INSTRUCTION } from "@/lib/gen/build-spec/design-plan";
import {
  createOpeningAiImageSession,
  openingAiImageAvailable,
  openingImagePreference,
  type OpeningAiImageRequest,
  type OpeningAiImageSession,
} from "./ai-opening-image";
import { explicitStockPhotoChoices, resolvePriorityStockPhoto } from "./priority-stock-photo";
import { stockPhotoOrder } from "./stock-photo-exclusions";

/**
 * Om planen begär öppningens motiv: en bildledd plan (utom textändringar) eller
 * kundens egen order om öppningens bild. Delas av finalizens bildsteg
 * (`image-phase.ts`) och förhandsbilden nedan, så båda läser samma villkor.
 */
export function openingSubjectSource(
  buildSpec: BuildSpec | null | undefined,
  originalPrompt: string | undefined,
): "image-led" | "customer-order" | null {
  const plan = buildSpec?.designPlan;
  const requestedSubject = plan?.imagery?.opening?.requestedSubject;
  // The order first: an image-led follow-up that also orders the opening is an order.
  if (plan?.sectionDecisions.some((decision) => decision.aspect === "imagery" && decision.action === "change" &&
    decision.description === requestedSubject &&
    (!decision.route || decision.route === "/") && originalPrompt?.includes(decision.evidence))) return "customer-order";
  return buildSpec?.changeScope !== "copy" && plan?.composition?.direction === "image-led" ? "image-led" : null;
}

/** Öppningens standardformat i materializern (`role=hero` utan mått). */
const OPENING_WIDTH = 1440;
const OPENING_HEIGHT = 900;
const OPENING_MOBILE = { mobileWidth: 375, mobileHeight: 500 };

type PrefetchPlanInput = {
  imageGenerations?: boolean;
  buildSpec?: BuildSpec | null;
  originalPrompt?: string;
  isFollowUp: boolean;
  isRepair: boolean;
};

/**
 * Om bygget startar öppningens AI-bild med kodgenereringen, utan sökningen:
 *
 * - flaggan, kundens reglage och nycklarna (`openingAiImageAvailable`). Ingen
 *   chatt: ett första bygge skriver prompten innan chatten skapas, och
 *   `startOpeningImagePrefetch` får den riktiga chatten;
 * - planen begär motivet (`openingSubjectSource`), och en bildledd plan bara i
 *   ett första bygge (en ändring behåller oftast sin öppningsbild);
 * - inget kundfoto, inget namngivet Unsplash-id i ordern, ingen reparation.
 *
 * AIBILDSPILL: prompten läser samma villkor innan den skrivs, och ger då
 * öppningen en fotoplats (`OPENING_PHOTO_SLOT_INSTRUCTION`) i stället för en
 * ritad reserv. Med flaggan av är svaret alltid nej, och prompten som förut.
 */
export function plansOpeningImagePrefetch(input: PrefetchPlanInput): boolean {
  const opening = input.buildSpec?.designPlan?.imagery?.opening;
  const source = openingSubjectSource(input.buildSpec, input.originalPrompt);
  if (!opening?.requestedSubject?.trim() || !source || input.isRepair) return false;
  if (source === "image-led" && input.isFollowUp) return false;
  const customerPhoto = opening.selected?.source === "customer-choice" || opening.selected?.source === "customer-upload";
  if (customerPhoto || explicitStockPhotoChoices(input.originalPrompt ?? "").length > 0) return false;
  return openingAiImageAvailable(input);
}

/**
 * BILD 2 B: startar byggets AI-bild i öppningen samtidigt som kodgenereringen,
 * i stället för i finalize. Bara när planen redan känner motivet
 * (`plansOpeningImagePrefetch`), när systemprompten har bett modellen om
 * öppningens fotoplats (`OPENING_PHOTO_SLOT_INSTRUCTION`), och när motivet ber
 * om en AI-bild eller förhandssökningen (1440×900, tom avoid/mood, samma
 * ordning som i finalize) hittar inget foto. Utan fotoplatsen skulle bilden
 * skapas och kastas (`opening_image_unused`).
 *
 * Returnerar byggets delade bildskapare, eller `undefined`: då gör finalize
 * exakt som förut. Flaggan, reglaget, nycklarna och taken gäller som förut.
 * Byggets `signal` avbryter bildanropet.
 */
export function startOpeningImagePrefetch(input: PrefetchPlanInput & {
  chatId: string;
  /** The code generation's system prompt: the image starts only when it asks for the opening's slot. */
  systemPrompt: string;
  signal: AbortSignal;
}): OpeningAiImageSession | undefined {
  if (input.signal.aborted || !input.systemPrompt.includes(OPENING_PHOTO_SLOT_INSTRUCTION) ||
    !plansOpeningImagePrefetch(input)) return undefined;
  const opening = input.buildSpec!.designPlan!.imagery!.opening;
  const subject = opening.requestedSubject!;
  const session = createOpeningAiImageSession({
    chatId: input.chatId,
    imageGenerations: input.imageGenerations,
    signal: input.signal,
  });
  if (!session) return undefined;

  const preference = openingImagePreference(subject);
  const excluded = stockPhotoOrder(subject).excluded;
  const request: OpeningAiImageRequest = {
    subject,
    avoid: excluded.filter(Boolean).join(", "),
    mood: "",
    width: OPENING_WIDTH,
    height: OPENING_HEIGHT,
    style: preference.style,
    reason: preference.preferred ? "preferred" : "missing-photo",
  };
  session.prefetch((async () => {
    if (preference.preferred) return request;
    const order = input.originalPrompt ?? "";
    const accessKey = FEATURES.useUnsplash ? SECRETS.unsplashAccessKey ?? "" : "";
    const intent = { role: "hero" as const, subject, avoid: "", mood: "", width: OPENING_WIDTH, height: OPENING_HEIGHT, ...OPENING_MOBILE };
    if (await resolvePriorityStockPhoto(intent, accessKey, order)) return null;
    if (opening.searchQuery && !input.signal.aborted &&
      await resolvePriorityStockPhoto({ ...intent, subject: opening.searchQuery, avoid: request.avoid ?? "" }, accessKey, order)) {
      return null;
    }
    return input.signal.aborted ? null : request;
  })());
  return session;
}
