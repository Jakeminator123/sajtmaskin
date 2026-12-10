import { FEATURES, SECRETS } from "@/lib/config";
import type { BuildSpec } from "@/lib/gen/build-spec";
import {
  createOpeningAiImageSession,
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

/**
 * BILD 2 B: startar byggets AI-bild i öppningen samtidigt som kodgenereringen,
 * i stället för i finalize. Bara när planen redan känner motivet:
 *
 * - planen begär motivet (`openingSubjectSource`), och en bildledd plan bara i
 *   ett första bygge (en ändring behåller oftast sin öppningsbild);
 * - inget kundfoto, inget namngivet Unsplash-id i ordern, ingen reparation;
 * - motivet ber om en AI-bild, eller förhandssökningen (1440×900, tom
 *   avoid/mood, samma ordning som i finalize) hittar inget foto.
 *
 * Returnerar byggets delade bildskapare, eller `undefined`: då gör finalize
 * exakt som förut. Flaggan, reglaget, nycklarna och taken gäller som förut.
 * Byggets `signal` avbryter bildanropet.
 */
export function startOpeningImagePrefetch(input: {
  chatId: string;
  imageGenerations?: boolean;
  buildSpec?: BuildSpec | null;
  originalPrompt?: string;
  isFollowUp: boolean;
  isRepair: boolean;
  signal: AbortSignal;
}): OpeningAiImageSession | undefined {
  const opening = input.buildSpec?.designPlan?.imagery?.opening;
  const subject = opening?.requestedSubject;
  const source = openingSubjectSource(input.buildSpec, input.originalPrompt);
  if (!opening || !subject?.trim() || !source || input.isRepair || input.signal.aborted) return undefined;
  if (source === "image-led" && input.isFollowUp) return undefined;
  const customerPhoto = opening.selected?.source === "customer-choice" || opening.selected?.source === "customer-upload";
  if (customerPhoto || explicitStockPhotoChoices(input.originalPrompt ?? "").length > 0) return undefined;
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
