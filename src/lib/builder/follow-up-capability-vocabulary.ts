/**
 * Capability vocabulary for follow-up detection.
 *
 * Source-of-truth for the available capability ids: dossier manifests read by
 * `src/lib/gen/dossiers/registry.ts`. The keys here MUST match those ids
 * verbatim — they are forwarded to `selectDossiersForRequest` which looks
 * dossiers up by capability. Not every capability in the pool needs an entry
 * here: `physics-3d` arrives via the
 * inferred-capability bridge. The capability count is intentionally NOT stated
 * here — it drifts; `follow-up-capability-vocabulary.test.ts` guards every
 * entry's id against the live registry instead. The CI-gated capability-map is
 * a Backoffice/tooling projection, not the runtime owner.
 *
 * Every pattern uses Unicode-aware look-arounds rather than ASCII `\b`, so
 * Swedish words with `å/ä/ö` boundary correctly. Mirrors the convention in
 * `capability-inference.ts` and `follow-up-clarification.ts`.
 *
 * **Curation rules:**
 *  - Patterns must be high-precision. False positives (e.g. matching the
 *    word "auth" inside "author") would cause stray dossier injections on
 *    every follow-up that mentions a hospitality / editorial noun.
 *  - When two capabilities can match the same phrase, the more specific one
 *    is listed first in the array. `detectFollowUpCapabilities` keeps the
 *    first tier per capability and returns capabilities in this order.
 *  - `vetoes`: optional patterns that suppress the match. Used to undo
 *    accidental hits when the prompt clearly belongs to a different domain
 *    (e.g. `payments` vetoes generic "betala räkningen" without a card
 *    instrument noun).
 *
 * **Parallel implementations — INTENTIONALLY SEPARATE:**
 * The 3D / physics / canvas signal families also live in two other
 * files because each consumer has a different decision threshold. Do NOT
 * merge them blindly into one shared regex bank — they emit different
 * outputs:
 *  - `src/lib/gen/capability-inference.ts` — `needs3D` / `needsPhysics` /
 *    `needsGame` boolean flags for prompt/build-spec/context-policy. Uses
 *    ASCII `\b` in some rules, Unicode boundaries in others.
 *  - `src/lib/providers/own-engine/follow-up-clarification.ts` —
 *    scaffold-freeze policy. NOTE (2026-07-03): the former
 *    `FOLLOW_UP_MAJOR_CHANGE_UNLOCK_PATTERNS` game/canvas auto-unlock was
 *    removed — a game follow-up now KEEPS the frozen scaffold (adds a new
 *    route) and only explicit clear-redesign wording unlocks a rematch. This
 *    vocabulary still detects `visual-3d`/`needsGame` for capability injection;
 *    it just no longer drives scaffold rematch.
 *
 * Touching one consumer's tokens? Read the regression matrix in
 * `src/lib/providers/own-engine/follow-up-clarification.test.ts` (describe
 * "follow-up signal regression matrix") before merging.
 */

import { PLAYABLE_GAME_ORDER_PATTERNS } from "./playable-game-intent";
import { uWord, uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { isTermFullyNegated, KASSA_CHECKOUT_STEP_RE, negatedWindowRanges } from "./prompt-negation";

export interface CapabilityVocabularyEntry {
  /** Require the original customer order, a catalog choice, or saved project files. */
  requiresOrderEvidence?: true;
  /** Must match a capability id declared by a dossier manifest in the runtime registry. */
  capability: string;
  /** At least one pattern must match the message for the capability to detect. */
  patterns: RegExp[];
  /** Optional veto patterns; if any matches, the capability is suppressed. */
  vetoes?: RegExp[];
  /**
   * Positive patterns that can survive a veto in another independent clause.
   * A survivor in the same clause as a veto remains suppressed.
   */
  vetoSurvivors?: RegExp[];
}

const UNICODE_WORD_START_SOURCE = String.raw`(?<![\p{L}\p{N}_])`;
const UNICODE_WORD_END_SOURCE = String.raw`(?![\p{L}\p{N}_])`;

/**
 * Reservation inventory excluded from the appointment-booking dossier.
 *
 * This bilingual source is shared by every booking veto so post-positive,
 * resource-first and direct-verb word orders cannot drift to different
 * resource coverage. Keep the alternatives context-free: each consuming
 * regex supplies the booking relationship that makes the veto precise.
 */
const BOOKING_INVENTORY_RESOURCE_SOURCE = String.raw`(?:(?:konferens|mötes|behandlings|hotell)rum(?:met|men|s)?|(?:event|konferens|mötes)lokal(?:en|er|erna|s)?|restaurangens\s+bord|hotellets\s+rum|restaurangbord(?:et|en|s)?|hotellrum(?:met|men|s)?|hyrutrustning(?:en|s)?|biluthyrning(?:en|s)?|cykeluthyrning(?:en|s)?|(?:padel|tennis|golf|sport)ban(?:a|an|or|orna|e|s)?|sportfält(?:et|en)?|restaurang(?:en|er)?|hotell(?:et)?|utrustning(?:en|ar|arna|s)?|fordon(?:et|en|s)?|bil(?:en|ar|arna|s)?|cykel(?:n|ar|arna|s)?|lokal(?:en|er|erna|s)?|biljett(?:en|er|erna|s)?|boende(?:t)?|bord(?:et|en|s)?|rum(?:met|men|s)?|(?:rental|hire)[-\s]+(?:cars?|vehicles?|equipment|bikes?)|(?:football|soccer|sports?)[-\s]+(?:fields?|courts?)|(?:event|conference)[-\s]+(?:spaces?|venues?|rooms?)|(?:hotel|meeting|treatment)[-\s]+rooms?|(?:restaurant[-\s]+)?tables?|(?:tennis|padel)[-\s]+courts?|restaurants?|hotels?|rooms?|courts?|fields?|spaces?|equipment|vehicles?|cars?|bikes?|venues?|tickets?|accommodation|lodging)`;

/**
 * Genuine appointment objects. Both the vocabulary and the detector's
 * capability-add gate build their action pattern from this exact source.
 * "ett" and `samtal` (2026-12-10) cover the kube's own buttons «Boka ett möte»
 * and «Boka ett första samtal». In the campaign's first build such a phrase is
 * a booking request, not an order for the hosted scheduler (dokument 05 §3B,
 * {@link ordersHostedBooking}).
 */
export const BOOKING_APPOINTMENT_OBJECT_SOURCE = String.raw`(?:(?:(?:an?|the|their|our|your|his|her)\s+)?appointments?|(?:(?:a|the|their|our|your)\s+)?(?:consultations?|meetings?|services?)|(?:(?:en|ett|sin|sina|vår|våra|er|era|deras)\s+)?(?:(?:nästa|första)\s+)?(?:ledig(?:a)?\s+)?(?:tid(?:en|er|erna)?|konsultation(?:en|er|erna)?|möte(?:t|n)?|möten(?:a)?|samtal(?:et|en)?|behandling(?:en|ar|arna)?))`;

const BOOKING_PROVIDER_PATTERN = /(?<![\p{L}\p{N}_])(?:cal\.com|calcom)(?![\p{L}\p{N}_])/iu;
const BOOKING_SYSTEM_NOUN_PATTERN =
  /(?<![\p{L}\p{N}_])(?:bokningssystem(?:et)?|bokningskalender(?:n)?|online[-\s]?bokning|online[-\s]?booking|booking[-\s]?(?:calendar|system))(?![\p{L}\p{N}_])/iu;
/** Not in the vocabulary: alone it names no booking the detector would add. */
const BOOKING_LIVE_CALENDAR_PATTERN =
  /(?<![\p{L}\p{N}_])(?:kalender|live|realtids)[-\s]?bokning(?:en|ar)?(?![\p{L}\p{N}_])/iu;

/*
 * A booking system the customer already has is no order (SM-185), but an
 * explicit order is never dropped (B7): in a truly ambiguous case the mention
 * orders. Each mention of a booking-system noun is read in its clause («men» and
 * «but» start a new one), in this order:
 *  1. an order that points back from the rest of the sentence part or the next
 *     one («men vill ha ett nytt», «bygg ett nytt», «but want a new one») orders
 *     one, also after «inget»; never from further on, where it may mean a logo;
 *  2. a negated mention («inget bokningssystem») orders nothing, and a swap
 *     word right before the noun («byt ut vårt gamla», «ersätt», «replace our»)
 *     orders one;
 *  3. an owner word right before the noun («vårt», «befintliga», «som», «vi har
 *     redan ett», «our», «existing», «as», «we have a») names their system, and
 *     so does a genitive right before it or a name right after it (SM-218);
 *  4. an order word earlier in the clause («lägg till», «vill ha», «nytt», «add»,
 *     «want», «new») orders one;
 *  5. a use word earlier in the clause («använder», «redan», «behåll»,
 *     «already», «keep»), or «(som) vi använder/har» or «redan» right after
 *     the noun, names their system;
 *  6. otherwise the mention orders one, as before.
 */
const BOOKING_ORDER_NOUN = new RegExp(
  `${BOOKING_SYSTEM_NOUN_PATTERN.source}|${BOOKING_LIVE_CALENDAR_PATTERN.source}`,
  "giu",
);
const BOOKING_CLAUSE_BREAK = new RegExp(String.raw`[.!?;:,\n]|${uWord("men|but")}`, "giu");
/** A swap word right before the noun, with at most an owner word and an adjective between. */
const BOOKING_SWAP_BEFORE_NOUN = new RegExp(
  uWord(String.raw`byt(?:a|er)?\s+(?:ut|till)|ersätt(?:a|er)?|replace|switch|swap`) +
    String.raw`\s+(?:(?:vårt|vår|ert|er|our|their|the|my|mitt|min)\s+)?(?:(?:gamla|nuvarande|befintliga|old|current|existing)\s+)?$`,
  "iu",
);
const BOOKING_ORDER_POINTING_BACK = new RegExp(
  uWord(String.raw`(?:vill\s+(?:ha|få)|behöver|lägg\s+till|bygg(?:a)?|skapa|want|need|add|build|create|get)\s+(?:(?:ett|en)(?:\s+(?:nytt|ny|eget|egen))?|(?:a\s+)?new\s+one|one|another(?:\s+one)?)`) +
    String.raw`(?=\s*(?:$|[.!?,;]|tack|please))`,
  "iu",
);
const CUSTOMER_OWNS_BEFORE_NOUN = new RegExp(
  uWord([
    String.raw`(?:vårt|vår|mitt|min|sitt|sin|deras|our|their|my)(?:\s+(?:nuvarande|befintliga|gamla|egna|eget|current|existing|old|own))?`,
    "befintliga|nuvarande|existing|current",
    String.raw`som(?:\s+är)?(?:\s+(?:ett|en))?|as(?:\s+(?:a|the))?`,
    String.raw`(?:vi|jag|we|i)\s+(?:har|kör|have|run)(?:\s+(?:redan|already))?(?:\s+(?:ett|en|a|an))?(?:\s+(?:eget|egen|own))?`,
  ].join("|")) + String.raw`\s+$`,
  "iu",
);
const BOOKING_ORDER_WORD = uWordRegex([
  String.raw`lägg(?:a|er)?\s+(?:till|in)|vill\s+(?:ha|få)(?!\s+kvar)|önskar|behöver|bygg(?:a|er)?|skapa|sätt(?:a)?\s+upp|nytt?|nya`,
  String.raw`add|want|would\s+like|need|build|create|set\s+up|new`,
].join("|"));
const CUSTOMER_USES_BEFORE_NOUN = uWordRegex([
  String.raw`använder|kör\s+med|redan(?!\s+nu)|befintlig(?:a|t)?|nuvarande|behåll(?:a|er)?|ha\s+kvar`,
  String.raw`(?:we|i)\s+(?:already\s+)?(?:use|run)|uses|using|already|existing|currently|keep`,
].join("|"));
/**
 * SM-218: a name right after the noun («bokningssystemet Timma») or a genitive
 * right before it («Bokadirekts bokningssystem», «Timma's booking system»)
 * names a system someone already runs. «I» is no name.
 */
const BOOKING_NAME_AFTER_NOUN = /^[^\S\n]+(?!I(?![\p{L}\p{N}_]))\p{Lu}[\p{L}\p{N}.-]*/u;
const BOOKING_GENITIVE_BEFORE_NOUN =
  /(?<![\p{L}\p{N}_])(?:\p{Lu}[\p{L}\p{N}.-]*s|[\p{L}\p{N}.-]+['’]s)\s+$/u;
const CUSTOMER_USES_AFTER_NOUN = new RegExp(
  String.raw`^\s*` + uWord(String.raw`(?:som\s+)?(?:vi|jag|we|i)\s+(?:redan\s+|already\s+)?(?:använder|har|kör|use|have|run)|[\p{L}\p{N}.-]+\s+använder\s+(?:vi|jag)|redan|already`),
  "iu",
);

function bookingMentionOrders(text: string, start: number, end: number, negated: boolean): boolean {
  let from = 0;
  let to = text.length;
  for (const brk of text.matchAll(BOOKING_CLAUSE_BREAK)) {
    const at = brk.index ?? 0;
    if (at + brk[0].length <= start) from = at + brk[0].length;
    else if (at >= end) {
      to = at;
      break;
    }
  }
  const before = text.slice(from, start);
  // The rest of the mention's sentence part and the next one, never further.
  const nextClause = text.slice(end).split(/[.!?;,\n]/u).slice(0, 2).join(",");
  if (BOOKING_ORDER_POINTING_BACK.test(nextClause)) return true;
  if (negated) return false;
  if (BOOKING_SWAP_BEFORE_NOUN.test(before)) return true;
  if (CUSTOMER_OWNS_BEFORE_NOUN.test(before)) return false;
  if (BOOKING_GENITIVE_BEFORE_NOUN.test(before) || BOOKING_NAME_AFTER_NOUN.test(text.slice(end, to))) return false;
  if (BOOKING_ORDER_WORD.test(before)) return true;
  return !CUSTOMER_USES_BEFORE_NOUN.test(before) && !CUSTOMER_USES_AFTER_NOUN.test(text.slice(end, to));
}

/**
 * An explicit order for the hosted scheduler (`calcom-booking`): the provider's
 * name, a booking system or calendar, or calendar or live booking, not negated.
 * An appointment phrase alone («Boka ett möte», «Boka en tid») is a booking
 * request (dokument 05 §3B, F17); the campaign's first build reads it so
 * (`resolve-base.ts`). When the text names the provider, that mention decides
 * alone, so «Inte Cal.com, men ett riktigt bokningssystem» orders nothing; and a
 * system the customer already has («Vi använder bokningssystemet Timma», «Vi har
 * redan ett bokningssystem») is no order (rules above).
 */
export function ordersHostedBooking(text: string): boolean {
  if (BOOKING_PROVIDER_PATTERN.test(text)) return !isTermFullyNegated(text, BOOKING_PROVIDER_PATTERN);
  const negated = negatedWindowRanges(text);
  return [...text.matchAll(BOOKING_ORDER_NOUN)].some((mention) => {
    const start = mention.index ?? 0;
    const inNegation = negated.some((window) => start >= window.start && start < window.end);
    return bookingMentionOrders(text, start, start + mention[0].length, inNegation);
  });
}

const BOOKING_APPOINTMENT_NOUN_PATTERN =
  /(?<![\p{L}\p{N}_])(?:tidsbokning(?:en)?|appointment[-\s]?(?:booking|scheduling))(?![\p{L}\p{N}_])/iu;
const BOOKING_APPOINTMENT_ACTION_PATTERN = new RegExp(
  String.raw`${UNICODE_WORD_START_SOURCE}(?:boka|book|schedule)\s+${BOOKING_APPOINTMENT_OBJECT_SOURCE}${UNICODE_WORD_END_SOURCE}`,
  "iu",
);

export const GALLERY_LIGHTBOX_PATTERNS = [
  /(?<![\p{L}\p{N}_])(?:lightbox|bild[-\s]?galleri|bildgalleri|foto[-\s]?galleri|fotogalleri|photo[-\s]?(?:wall|gallery)|image[-\s]?gallery|product[-\s]?gallery)(?![\p{L}\p{N}_])/iu,
  /(?<![\p{L}\p{N}_])(?:förstora\s+bilder(?:na)?|zooma\s+(?:in\s+)?(?:på\s+)?bilder(?:na)?|klickbara\s+bilder|klicka\s+för\s+att\s+förstora)(?![\p{L}\p{N}_])/iu,
];

export const CAPABILITY_VOCABULARY: CapabilityVocabularyEntry[] = [
  {
    capability: "visual-3d",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:3d|tre[-\s]*dimension(?:er|ell(?:a|t)?)?|three\.?js|@?react-three(?:\/(?:fiber|drei|rapier))?|webgl|r3f)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])3d-?[\p{L}\p{N}_]+/iu,
      // `interaktiv canvas` left this entry 2026-09-02: a bare canvas is not a
      // 3D ask (a pannable node canvas is `spatial-canvas`). 3D needs a 3D token.
      /(?<![\p{L}\p{N}_])(?:3d-?canvas|3d-?scen|3d-?objekt|3d-?modell|3d-?animation)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:gltf|glb|usegltf|use-gltf)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:bubbla|bubblan|sfär(?:en)?|orb(?:en)?|cirkel(?:n)?)[\s\S]{0,120}(?:flyg(?:a|er|ande)?|sväv(?:a|er|ande)?|hovr(?:a|ar|ande)?|ovanför|över)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:flyg(?:a|er|ande)?|sväv(?:a|er|ande)?|hovr(?:a|ar|ande)?|ovanför|över)[\s\S]{0,120}(?:bubbla|bubblan|sfär(?:en)?|orb(?:en)?|cirkel(?:n)?|hamburgare|burger)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Matter.js DOM physics (matter-physics-2d, 2026-09-02). Explicit-ask-only:
    // the bare physics verbs ("studsar", "faller") stay with `needsPhysics` →
    // `physics-3d`; this entry needs a 2D/DOM/Matter marker or a physics word
    // tied to page objects (kort/bilder/etiketter). A narrow 3D token vetoes.
    capability: "physics-2d",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:matter\.?js|matter-js|2d[-\s]?(?:physics|fysik(?:en)?)|(?:physics|fysik)[-\s]?(?:i\s+)?2d|dom[-\s]?(?:physics|fysik(?:en)?))(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])fysik(?:drivna|styrda|baserade)?\s+(?:kort(?:en)?|bilder(?:na)?|produktbilder(?:na)?|etiketter(?:na)?|element(?:en)?|knappar(?:na)?|objekt(?:en)?|brickor(?:na)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])physics[-\s]?(?:driven|based)?\s+(?:cards?|images?|tags?|labels?|elements?|buttons?|objects?|tiles?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:kort|bilder|produktbilder|etiketter|brickor)(?:na|en)?\s+som\s+(?:faller|ramlar|trillar|studsar|staplas|kan\s+(?:dras|kastas|släpas))(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:cards?|images?|tags?|tiles?)\s+that\s+(?:fall|drop|tumble|bounce|stack|can\s+be\s+(?:dragged|thrown|tossed))(?![\p{L}\p{N}_])/iu,
    ],
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:3d|three\.?js|@?react-three(?:\/[\p{L}\p{N}-]+)?|webgl|r3f|rapier|gltf|glb)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Pinned-scene scrollytelling (scroll-story-orchestrator, 2026-09-02).
    // Explicit-ask-only: "parallax", "scroll reveal", "sticky header" and mood
    // words never reach here — plain parallax stays freehand (`needsParallax`).
    capability: "scroll-story",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:scrolly-?telling|scroll[-\s]?stor(?:y|ies)|scroll-?berättelse(?:n|r)?|scrollstyrd(?:a)?\s+berättelse(?:n|r)?|scroll-?driven\s+stor(?:y|ies))(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:fastnålade?|fästa|pinnade?|sticky|pinned)\s+(?:scener(?:na)?|kapitel(?:en)?|scenes?|chapters?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:scener(?:na)?|kapitel(?:en)?|scenes?|chapters?)\s+som\s+(?:byts|växlar|bläddras)\s+(?:när|medan|i\s+takt\s+med\s+att)\s+(?:man|du|besökaren|användaren)\s+scrollar(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:scenes?|chapters?)\s+that\s+(?:change|switch|advance)\s+(?:as|while)\s+(?:you|the\s+(?:user|visitor))\s+scrolls?(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])apple-?(?:liknande|style|like)\s+(?:produkt|product)[-\s]?(?:presentation(?:en)?|showcase)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Pannable/zoomable React Flow canvas (xyflow-spatial-canvas, 2026-09-02).
    // Explicit-ask-only: a static flowchart, an org chart illustration, a
    // geographic map or a chart never reach here. `tankekarta` is safe from
    // `map-display` (its `karta` pattern is word-bounded).
    capability: "spatial-canvas",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:react[-\s]?flow|xy-?flow|@xyflow(?:\/react)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:oändlig|infinite|zoombar|panorerbar|pannable|zoomable)\s+(?:canvas|arbetsyta(?:n)?|yta(?:n)?|whiteboard|board|workspace)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:tankekarta(?:n)?|mind-?map(?:s)?|mindmapp(?:en|ar)?|nod-?graf(?:en)?|node[-\s]?graph|nod-?karta(?:n)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:workflow[-\s]?editor|flödes-?editor|flödesredigerare|whiteboard)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:panorera|zooma|pan|zoom)(?:\s*(?:,|och|and|\/)\s*(?:panorera|zooma|pan|zoom|dra|drag))+[^.!?]{0,60}(?:kort(?:en)?|noder(?:na)?|objekt(?:en)?|cards?|nodes?|objects?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:kort(?:en)?|noder(?:na)?|objekt(?:en)?|cards?|nodes?)\s+(?:som\s+)?(?:man|du|besökaren|you|visitors?)\s+kan\s+(?:panorera|zooma|dra\s+runt)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])minimap(?![\p{L}\p{N}_])/iu,
    ],
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:3d|three\.?js|webgl|r3f|rapier|gltf|glb)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:flödesschema(?:t)?|processchema(?:t)?|organisationsschema(?:t)?|org-?chart|flow-?chart|process\s+diagram)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:google\s+maps|hitta\s+hit|vägbeskrivning|geografisk|gatuadress|kartnål(?:ar)?)(?![\p{L}\p{N}_])/iu,
    ],
  },
  // Parallax entries removed 2026-07-22: the parallax dossier pair was parked
  // (utfasade-träd borttaget 2026-08-10; återställ via git-historik). Parallax intent is still
  // detected by `capability-inference.ts` (`needsParallax`) which now drives
  // freehand parallax guidance instead of dossier injection.
  {
    capability: "interactive-game",
    patterns: PLAYABLE_GAME_ORDER_PATTERNS,
    requiresOrderEvidence: true,
  },
  {
    capability: "payments",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:stripe(?:-?betalning|-?checkout)?|klarna|swish|paypal|adyen|mollie|braintree)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:checkout|kassa|kortbetalning|kortköp|kortbetala|kreditkort)(?![\p{L}\p{N}_])/iu,
      // Inflected kassa only as the checkout step ("gå till kassan"); see the
      // owner in prompt-negation.ts.
      KASSA_CHECKOUT_STEP_RE,
      // One-off payment vocabulary only. Recurring terms (prenumeration,
      // membership, subscription-billing) belonged to the `subscriptions`
      // capability, which left 2026-08-06 with the parked paddle-billing
      // dossier — they are deliberately NOT folded back in here, since routing
      // a recurring ask to one-off Stripe checkout was the exact bug the #475
      // split fixed. A recurring ask is ordinary page content until a
      // subscriptions dossier exists again.
      /(?<![\p{L}\p{N}_])(?:betalningsfl(?:ö|o)de|betalningsl(?:ö|o)sning|payment[-\s]?flow|checkout[-\s]?flow)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])betala\s+med\s+(?:kort|kreditkort|swish|klarna|stripe|paypal|visa|mastercard|apple\s*pay|google\s*pay)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])k(?:ö|o)p(?:a)?\s+med\s+(?:kort|kreditkort|stripe|klarna|swish|checkout)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Auth (one capability since 2026-07-22): clerk-auth is the capability
    // default; supabase-auth is a provider SIBLING under the same `auth`
    // capability. An explicit Supabase ask still reaches the Supabase dossier
    // — via the manifest `relevanceKeywords` in select.ts (the raw prompt
    // contains "supabase"), not via a separate capability. A Supabase phrase
    // also matches the plain auth cues below ("supabase login" contains
    // "login"), so no dedicated Supabase patterns are needed here.
    capability: "auth",
    patterns: [
      // `log[-\s]?in` covers the bare English "login" / "log in" forms
      // (test-sync finding 2026-07-22: "add supabase login" detected nothing).
      /(?<![\p{L}\p{N}_])(?:auth|authentication|inloggning|registrera\s+konto|logga\s+in|log[-\s]?in|sign[-\s]?in|sign[-\s]?up|register|clerk|next-?auth|auth\.js|supabase[-\s]?auth)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:lösenord|password|forgot[-\s]?password|reset[-\s]?password|återställ\s+lösenord)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:oauth|jwt|magic\s+link|session\.(?:store|cookie|token))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Chatbot surface. openai-chat is the sole dossier under `ai-chat`
    // (ai-tool-calling-chat / rag-chat parked 2026-08-06, etapp 4). Tool-
    // calling and document-Q&A / RAG phrasing still trigger THIS capability:
    // an "AI assistant with tools" or "chatbot that answers from our
    // documents" ask is a chatbot ask; implementation is ours (same
    // precedent as MongoDB→`database` in etapp 3).
    capability: "ai-chat",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:ai-?chatt|ai-?chat|chattbot|chatbot|ai-?assistent|ai-?bot|llm-?chat|chat[-\s]?ui|chat[-\s]?widget)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:openai\s+chat|gpt-?chat|claude-?chat|chatgpt-?widget)(?![\p{L}\p{N}_])/iu,
      // Tool-calling / function-calling (folded from parked ai-tool-calling).
      /(?<![\p{L}\p{N}_])(?:tool-?calling|tool-?call(?:s|er)?|function-?calling|verktygsanrop|funktionsanrop|tool-?roundtrips?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:ai|llm|chatt?bot|assistent(?:en)?|assistant)[\s\S]{0,60}(?:använd(?:er|a|e)?\s+verktyg|anropa(?:r)?\s+(?:verktyg|funktioner|api:?er)|call(?:s|ing)?\s+tools|uses?\s+tools|execute(?:s)?\s+tools|kör(?:a)?\s+verktyg)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:agent(?:isk)?\s+(?:chat|chatt|assistent|assistant)|ai-?agent\s+som\s+(?:kan\s+)?(?:utför|bokar|söker|hämtar|slår\s+upp))(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:assistent|assistant|chatt?bot|ai)[\s\S]{0,80}(?:som\s+kan\s+(?:utföra|boka|slå\s+upp|hämta\s+(?:live|real)-?(?:data|tid))|that\s+can\s+(?:perform|execute|look\s+up|book|fetch\s+live))(?![\p{L}\p{N}_])/iu,
      // RAG / document Q&A (folded from parked rag-chat).
      /(?<![\p{L}\p{N}_])(?:rag|rag-?chat|rag-?bot|retrieval-?augmented(?:\s+generation)?)(?![\p{L}\p{N}_])/iu,
      // Vector-store nouns — `database` vetoes these on purpose (a vector
      // store is not a database ask); they land here as chatbot intent.
      /(?<![\p{L}\p{N}_])(?:pgvector|(?:vector|vektor)[-\s]?(?:databas(?:en)?|database|db|store|search)|semantisk\s+sökning|semantic\s+search)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:kunskapsbas(?:en)?[-\s]?(?:chat|chatt|bot|assistent)|knowledge[-\s]?base\s+(?:chat|bot|assistant)|chatt?a?\s+(?:med|mot)\s+(?:vår\s+|er\s+)?kunskapsbas(?:en)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:chatt?a?\s+med\s+(?:våra|egna|era|sina|dina)\s+(?:dokument|filer|pdf:?er)|chat\s+with\s+(?:our|your)\s+(?:docs|documents|files))(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:dokument|document)[-\s]?q\s*&\s*a(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:chatt?bot|assistent(?:en)?|assistant|ai)[\s\S]{0,60}(?:som\s+svarar\s+(?:utifrån|från|ur|baserat\s+på)|that\s+answers\s+(?:from|based\s+on)|answering\s+from)\s+(?:våra|vara|egna|era|sina|dina|our|your|the\s+site'?s?)?\s*(?:dokument|innehåll|kunskapsbas(?:en)?|artiklar|filer|documents?|docs|content|knowledge)(?![\p{L}\p{N}_])/iu,
    ],
  },
  // `realtime` (ably-realtime) and `image-generation` (fal-image-generation)
  // left the vocabulary 2026-08-06 when their sole provider dossiers were
  // parked 2026-08-06 (träd borttaget 2026-08-10; git-historik) — a capability id
  // without a backing dossier selects nothing, so detecting it only mutes a
  // surface the model may as well freehand as ordinary page content.
  {
    // Persistent server-side data storage — postgres-drizzle is the sole
    // dossier under `database` (neon-postgres / mongodb-atlas parked
    // 2026-08-06). Mongo/Neon brand names still trigger THIS capability: a
    // MongoDB-ask is a database-ask; implementation is ours. NOT vector
    // stores (a vector-store ask is not a database ask — those phrases fold
    // into `ai-chat` since etapp 4; rag-chat no longer exists) and NOT
    // analytics/tracking.
    capability: "database",
    patterns: [
      // Core nouns, Swedish + English inflections.
      /(?<![\p{L}\p{N}_])(?:databas(?:en|er|erna)?|databases?|sql[-\s]?databas(?:en)?|sql\s+database)(?![\p{L}\p{N}_])/iu,
      // Brand / stack names that unambiguously mean a database layer.
      // Bare "neon" is intentionally NOT matched — it is a common design word
      // (neonfärger, neon-skyltar); Neon-the-DB needs a DB-flavoured
      // compound or the neon.tech domain.
      /(?<![\p{L}\p{N}_])(?:postgres(?:ql)?|drizzle(?:-?orm)?|mongo(?:db)?(?:[-\s]?atlas)?|neon[-\s]?(?:postgres(?:ql)?|db|databas(?:en)?|database)|neon\.tech)(?![\p{L}\p{N}_])/iu,
      // Verb phrases: "lagra/spara ... i (en) databas", "store/save ... in a database".
      /(?<![\p{L}\p{N}_])(?:lagra(?:r|de)?|spara(?:r|de)?|persistera(?:r|de)?)[\s\S]{0,60}i\s+(?:en\s+)?databas(?:en)?(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:store|save|persist)[\s\S]{0,60}(?:in|to)\s+(?:a\s+|the\s+)?database(?![\p{L}\p{N}_])/iu,
    ],
    // Vetoes:
    //  - Vector stores are NOT a database ask (rag-chat is parked; the
    //    phrases fold into `ai-chat` instead).
    //  - Analytics/tracking asks route to `analytics` — "spåra besökare i en
    //    databas" is a visitor-tracking request, not a persistence layer.
    //  - An explicit competing ORM/BaaS choice (Prisma, Mongoose, Supabase,
    //    Firebase, …) must not pull in the Drizzle stack — same precedent
    //    as the Chart.js veto on `dashboard-charts`.
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:(?:vector|vektor)[-\s]?(?:databas(?:en)?|database|db|store|search)|pgvector|pinecone|weaviate|qdrant|chroma(?:db)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:plausible|google[-\s]?analytics|posthog|mixpanel|fathom|matomo|statcounter|vercel[-\s]?analytics|webbanalys|webb-?analys|besöksstatistik(?:en)?|spåra\s+besökare|track\s+visitors?|page[-\s]?views|sidvisningar)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:prisma|mongoose|sequelize|typeorm|kysely|supabase|firebase|firestore|planetscale)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "contact-form",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:kontaktform(?:ulär)?|contact[-\s]?form|kontaktsida\s+med\s+formulär|skicka\s+e-?post|skicka\s+mail|email[-\s]?form|resend)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Hosted APPOINTMENT scheduling (calcom-booking), not generic reservation
    // inventory for restaurant tables, hotel rooms, tickets or equipment.
    capability: "booking",
    patterns: [
      BOOKING_PROVIDER_PATTERN,
      BOOKING_SYSTEM_NOUN_PATTERN,
      BOOKING_APPOINTMENT_NOUN_PATTERN,
      // Match the appointment action wherever it appears in a sentence, so
      // subjects, modals and possessive objects work too.
      BOOKING_APPOINTMENT_ACTION_PATTERN,
    ],
    vetoes: [
      // Booking noun followed by its inventory resource.
      new RegExp(
        String.raw`${UNICODE_WORD_START_SOURCE}(?:(?:bokningssystem(?:et)?|bokningskalender(?:n)?|tidsbokning(?:en)?|online[-\s]?bokning|bokning)\s+(?:för|av|till)\s+(?:(?:vår|våra|er|era|vårt|ert|sin|sina|ett|en)\s+)?|(?:cal\.com[-\s]?(?:booking|scheduling)|appointment[-\s]?(?:booking|scheduling)|booking[-\s]?(?:calendar|system)|online[-\s]?booking)\s+(?:for|of)\s+(?:(?:a|an|the|our|your|their)\s+)?)${BOOKING_INVENTORY_RESOURCE_SOURCE}${UNICODE_WORD_END_SOURCE}(?![-\s]+(?:staff|team|personnel)[-\s]+(?:meetings?|appointments?|consultations?))`,
        "iu",
      ),
      // Inventory-first English order and Swedish compounds. The resource
      // directly modifies the booking noun, so a later appointment location
      // ("appointments in a hotel room") cannot trigger this veto.
      new RegExp(
        String.raw`${UNICODE_WORD_START_SOURCE}${BOOKING_INVENTORY_RESOURCE_SOURCE}[-\s]*(?:bokning(?:en)?|bokningssystem(?:et)?|bokningskalender(?:n)?|booking(?:[-\s]+(?:calendar|system))?)${UNICODE_WORD_END_SOURCE}`,
        "iu",
      ),
      // Direct reservation verbs are also unambiguous resource context while
      // still allowing appointment locations such as "boka tid i ett rum".
      new RegExp(
        String.raw`${UNICODE_WORD_START_SOURCE}(?:boka|book)\s+(?:(?:ett|en|a|an|the|våra?|era?|our|your)\s+)?${BOOKING_INVENTORY_RESOURCE_SOURCE}${UNICODE_WORD_END_SOURCE}`,
        "iu",
      ),
      // Bare sport names are inventory intent only in a bounded reservation
      // relationship. Keeping them out of the shared noun bank avoids
      // suppressing appointment phrases such as "tennis coaching".
      new RegExp(
        String.raw`${UNICODE_WORD_START_SOURCE}(?:(?:(?:bokningssystem(?:et)?|online[-\s]?bokning|bokning)\s+(?:för|av|till)|(?:booking[-\s]?(?:calendar|system)|online[-\s]?booking)\s+(?:for|of))\s+(?:(?:a|an|the|our|your|ett|en|vår|vårt)\s+)?(?:padel|tennis|golf)(?=$|[.,;!?])|(?:padel|tennis|golf)[-\s]+(?:bokning(?:en)?|bokningssystem(?:et)?|booking(?:[-\s]+(?:calendar|system))?)|(?:boka|book)\s+(?:padel|tennis|golf)(?=$|[.,;!?]))`,
        "iu",
      ),
    ],
    vetoSurvivors: [
      BOOKING_APPOINTMENT_NOUN_PATTERN,
      BOOKING_APPOINTMENT_ACTION_PATTERN,
    ],
  },
  {
    capability: "newsletter-subscribe",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:nyhetsbrev|newsletter|prenumerera\s+på\s+nyhetsbrev|subscribe[-\s]?form|email[-\s]?signup|mailchimp|brevo|mailerlite)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "analytics",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:analytics|webbanalys|webb-?analys|plausible|vercel[-\s]?analytics|google[-\s]?analytics|posthog|mixpanel|fathom)(?![\p{L}\p{N}_])/iu,
      // "Besöksstatistik" är den user-synliga etiketten för analytics-dossiern
      // (Codex P2 på #482): användare skriver etiketten de ser i panelen.
      /(?<![\p{L}\p{N}_])besök(?:s|ar)-?statistik(?:en)?(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:spåra\s+besökare|track[-\s]?visitors|page[-\s]?views|sidvisningar)(?![\p{L}\p{N}_])/iu,
      // visitor-counter (2026-09-02): the owner-visible default asks for a
      // "räknare" or "hur många besökare" rather than the word analytics.
      /(?<![\p{L}\p{N}_])(?:besöks-?räknare|besökar-?räknare|visitor[-\s]?counter|hit[-\s]?counter|statistik-?sida)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:räknare\s+(?:för|på|över)|räkna(?:r)?|mät(?:a|er)?)\s+(?:hur\s+många\s+)?(?:besökare|besök(?:en)?|användare|personer)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])hur\s+många\s+(?:(?:besökare|användare|personer)\s+)?(?:som\s+)?(?:besöker|besökt|kommer\s+(?:in\s+)?(?:på|till)|tittar\s+på|går\s+in\s+på)(?![\p{L}\p{N}_])/iu,
    ],
  },
  // `error-tracking` (sentry-error-tracking) left the vocabulary 2026-08-06
  // with its parked dossier — same rationale as the realtime/image-generation
  // note further up.
  {
    // Swipeable/auto-advancing slider. `image-gallery` / `product-gallery`
    // were intentionally REMOVED from here: a "gallery" the user wants to
    // click-to-enlarge belongs to `gallery-lightbox`, not a carousel. The
    // explicit carousel/slider/slideshow words below keep genuine slider
    // requests routing here; `explicitlyRequestsCarousel` in orchestrate.ts is
    // the F2/F3 gate that still requires one of these words before injection.
    capability: "carousel",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:carousel|karusell(?:en)?|bild[-\s]?karusell(?:en)?|produkt[-\s]?karusell(?:en)?|slider|swipe|swipa|slideshow|bildspel(?:et)?|bildslinga(?:n)?|hero[-\s]?slider|embla)(?![\p{L}\p{N}_])/iu,
      // Customer phrasing without the component name ("bläddra mellan bilderna",
      // "rullande bilder"). Kept to image/case objects so plain navigation stays out.
      /(?<![\p{L}\p{N}_])(?:bläddra\s+(?:mellan|bland|igenom|i)\s+(?:[\p{L}-]+\s+){0,2}(?:bilder(?:na)?|foton(?:a)?|fotografier(?:na)?|kundcase(?:n)?|case|projekt(?:en)?|referenser(?:na)?)|rullande\s+(?:bilder|foton|bildspel|kundcase|logotyper)|(?:scroll|swipe|flip)\s+through\s+(?:the\s+)?(?:images|photos|pictures|slides))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "record-csv-export",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:csv[-\s]?export(?:en)?|(?:exportera|ladda\s+ned)\s+[^.!?]{1,60}\s+(?:som|till)\s+(?:en\s+)?csv|export\s+[^.!?]{1,60}\s+(?:as|to)\s+csv)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "password-requirements",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:(?:visa|förklara)\s+[^.!?]{0,40}lösenordskrav(?:en)?|(?:show|display)\s+[^.!?]{0,40}password\s+requirements)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "product-comparison",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:produktjämförelse(?:n)?|jämför(?:a)?\s+(?:(?:två|valda)\s+)?(?:produkter(?:na)?|varor(?:na)?)|product[-\s]?compar(?:e|ison)|compare\s+(?:two\s+)?products)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "local-text-draft",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:lokal(?:t|a)?\s+(?:text)?utkast(?:et)?|spara\s+[^.!?]{0,35}utkast\s+(?:lokalt|i\s+webbläsaren)|local(?:ly)?\s+text\s+draft|save\s+[^.!?]{0,35}draft\s+(?:locally|in\s+the\s+browser))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "command-palette",
    patterns: [
      // `[-\s+]?` so the literal "cmd+k" / "ctrl+k" spellings match too
      // (test-sync finding 2026-07-22: the old class lacked `+`).
      /(?<![\p{L}\p{N}_])(?:command[-\s]?palette|kommandopalett|(?:cmd|ctrl)[-\s+]?k|cmdk|spotlight[-\s]?search|sökpalett|command[-\s]?menu)(?![\p{L}\p{N}_])/iu,
    ],
    // A content-search ask ("sök på sajten", "sök bland produkterna") belongs
    // to `site-search` below — the palette is an app-navigation surface.
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:sök(?:a)?\s+(?:på|i|bland)\s+(?:sajten|sidan|webbplatsen|innehållet|produkter(?:na)?|artiklar(?:na)?)|search\s+(?:the\s+)?(?:site|content|products?|articles?))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Local site search over the site's own content (MiniSearch — key-free).
    // Distinct from `command-palette` (app navigation/actions) and chat-style
    // answers from documents (`ai-chat` since etapp 4). New capability 2026-07-22.
    capability: "site-search",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:sökfunktion(?:en)?|sökfält(?:et)?|sökruta(?:n)?|site[-\s]?search|sök(?:a)?\s+(?:på|i|bland)\s+(?:sajten|sidan|webbplatsen|innehållet|menyn|produkter(?:na)?|artiklar(?:na)?)|search\s+(?:the\s+)?(?:site|content|menu|products?|articles?)|quick[-\s]?search|minisearch|fuse\.js)(?![\p{L}\p{N}_])/iu,
    ],
    // Explicit palette or RAG intent routes to those capabilities instead.
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:command[-\s]?palette|kommandopalett|cmd[-\s]?k|cmdk|command[-\s]?menu)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:rag|retrieval-?augmented|semantisk\s+sökning|semantic\s+search|pgvector|(?:vector|vektor)[-\s]?(?:databas(?:en)?|database|db|store|search))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Map display (MapLibre + OpenFreeMap — key-free). Showing a map with
    // markers; NOT geocoding/routing/"near me" (future location-services
    // capability). New capability 2026-07-22.
    capability: "map-display",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:karta(?:n)?|kartor(?:na)?|kartvy(?:n)?|maplibre|openfreemap|open[-\s]?street[-\s]?map|google\s+maps|mapbox)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:map|maps)(?![\p{L}\p{N}_])(?![-\s]?(?:reduce|filter))/iu,
      /(?<![\p{L}\p{N}_])(?:visa\s+(?:vår\s+|butikens\s+)?(?:adress|plats|läge)\s+på\s+(?:en\s+)?karta|show\s+(?:the\s+|our\s+)?(?:location|address|store)s?\s+on\s+(?:a\s+)?map|store\s+locator|butiks-?karta)(?![\p{L}\p{N}_])/iu,
    ],
    // Sitemaps and heatmaps are not maps of places.
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:sitemap(?:s)?|site-?map|heat-?map(?:s)?|road-?map(?:s)?|färdplan)(?![\p{L}\p{N}_])/iu,
    ],
  },
  // Section-capability entries (faq/pricing/testimonials/logo-cloud/marquee/
  // stats-counter/feature-grid/cta-section/stepper) removed 2026-07-22: their
  // dossiers were parked 2026-07-22 (träd borttaget 2026-08-10; git-historik) — plain
  // content sections the codegen LLM writes better freehand, so a follow-up
  // like "lägg till en FAQ" is now an ordinary content edit, not a dossier
  // injection.

  {
    capability: "content-comparison",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:jämförelsetabell(?:en)?|jämförelsematris(?:en)?|comparison[-\s](?:table|matrix))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "reading-progress",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:läsförlopp(?:et)?|läsprogress(?:en)?|läsmätar(?:e|en)|reading[-\s]progress)(?![\p{L}\p{N}_])/iu,
    ],
  },
  // playable-piano left with its dossier 2026-12-06 (ägarbeslut D2, H14): a
  // playable instrument is ordinary generated code, not a catalog block.
  {
    capability: "video-embed",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:native-video-embed|video[-\s]embed|videoinbäddning(?:en)?|videospelare(?:n)?|video[-\s]player|bakgrunds[-\s]?(?:video|film)(?:en|n)?|videobakgrund(?:en)?|hero[-\s](?:video|film)|background[-\s]video|video[-\s]background|videogalleri(?:et)?|video[-\s]gallery)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:bädda\s+in|spela\s+upp|lägg\s+(?:in|till|tillbaka)|infoga|visa|använd|generera|skapa)\s+(?:(?:en|ett|den|det|vår|våra|min|mina|egna|bifogad(?:e)?|uppladdad(?:e)?|sparad(?:e)?|befintlig(?:a)?|kort)\s+){0,4}(?:video(?:n|r|rna)?|videoklipp(?:et)?|film(?:en|er|erna)?|mp4(?:-fil(?:en)?)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:embed|play|add|insert|show|use|generate|create|restore)\s+(?:(?:a|an|the|our|my|own|uploaded|attached|saved|existing|short|promo|hero|background)\s+){0,4}(?:videos?|clips?|mp4)(?![\p{L}\p{N}_]|[-\s]+(?:games?|calls?|chat|conferencing|production|editing)(?![\p{L}\p{N}_]))/iu,
      /https?:\/\/[^\s?#<>()"']+\.(?:mp4|webm|m4v|ogv|mov)(?=$|[?#\s<>()"'])/iu,
    ],
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:youtube|youtu\.be|vimeo|tiktok)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Hosted storage for the owner's OWN heavy media (vercel-blob-media,
    // 2026-09-02): their MP4s / growing photo library served from a Blob store
    // instead of the repo. High-precision on purpose — a plain "lägg till en
    // video i heron" is an embed/content edit, and a click-to-enlarge gallery
    // is `gallery-lightbox` (listed after this entry so both can co-detect on
    // "ladda upp egna bilder till bildgalleriet").
    capability: "media-storage",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:mediabibliotek(?:et)?|media[-\s]?library|vercel[-\s]?blob|blob[-\s]?(?:storage|store|lagring)|fil[-\s]?lagring(?:en)?|file[-\s]?storage|media[-\s]?lagring(?:en)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])ladda\s+upp\s+(?:(?:egna|våra|mina|nya)\s+)?(?:bilder(?:na)?|foton|filmer(?:na)?|videor(?:na)?|videos?|videoklipp|filer(?:na)?|mp4(?:-?filer)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])upload\s+(?:(?:our|my|their|own|new)\s+)?(?:photos|images|pictures|videos?|files|clips)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:egna|våra|mina)\s+(?:video)?filmer(?:na)?(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:egna|våra|mina|own)\s+mp4(?:-?(?:filer|filmer|video(?:r|s)?))?(?![\p{L}\p{N}_])/iu,
    ],
    // Embedding a third-party video/feed is page content, not storage; and
    // visitor uploads (UGC) are explicitly outside the dossier.
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:youtube|vimeo|instagram|tiktok|facebook)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:besökar(?:e|na)|kunder(?:na)?|användar(?:e|na))\s+(?:ska\s+|kan\s+|får\s+)?(?:kunna\s+)?ladda\s+upp(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:visitors?|users?|customers?)\s+(?:can|should|may)\s+upload(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Click-to-enlarge image gallery / lightbox. Inherits the image-gallery
    // tokens that used to live on `carousel`, so "ett bildgalleri där man kan
    // förstora bilder" reaches the lightbox dossier instead of a swipe slider.
    capability: "gallery-lightbox",
    patterns: GALLERY_LIGHTBOX_PATTERNS,
    // Codex P2: a gallery with a carousel/slider/swipe cue should route to
    // `carousel`, not the click-to-enlarge lightbox. Suppress on slider cues.
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:carousel|karusell|slider|slideshow|swipe|swipa|bildspel|auto-?play|autoplay)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Client-side dashboard chart primitives (Recharts wrapper + chart card).
    // Distinct from `analytics` (visitor tracking) and `stats-counter` (animated
    // KPI number band) — this is for actual data charts/graphs on the page.
    capability: "dashboard-charts",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:dashboard(?:-?(?:sida|page|sektion|section|vy|view))?|kpi-?dashboard|analytics-?dashboard|admin-?dashboard|instrumentpanel(?:en)?)(?![\p{L}\p{N}_])/iu,
      // Bugbot (PR #422): the bare chart/diagram/graf nouns exclude a trailing
      // size adjective so a refine like "gör diagrammet större" stays a tweak
      // (same guard class as the cta-section "gör CTA större" fix). Codex P2
      // round 2: the guard also skips an intensity adverb ("gör diagrammet
      // MYCKET större" / "make the chart WAY bigger"). "chart" also refuses a
      // ".js"/" js"/"-js" suffix so Chart.js (any spelling) routes via the
      // library veto below instead of matching as a chart-section noun.
      /(?<![\p{L}\p{N}_])(?:charts?(?![-.\s]?js(?![\p{L}\p{N}_]))|diagram(?:men|met)?|graf(?:er|erna|en)?|linjediagram|stapeldiagram|cirkeldiagram|line-?charts?|bar-?charts?|pie-?charts?|area-?charts?|sparklines?)(?![\p{L}\p{N}_])(?!\s+(?:mycket\s+|lite\s+(?:grann\s+)?|något\s+|betydligt\s+|rejält\s+|väldigt\s+|aningen\s+|much\s+|way\s+|slightly\s+|a\s+(?:bit|little)\s+)?(?:större|mindre|bredare|smalare|högre|lägre|tjockare|snyggare|bigger|smaller|larger|wider|taller))/iu,
      /(?<![\p{L}\p{N}_])(?:visualisera\s+(?:data|siffror|statistik)|data-?visualisering|data-?visualization)(?![\p{L}\p{N}_])/iu,
    ],
    // Flow/org diagrams are structural drawings, not data charts. Analytics
    // provider requests route to `analytics`, not a chart section. Another
    // named chart library (Chart.js, Highcharts, …) means the user has chosen a
    // stack — injecting the Recharts dossier would fight that choice.
    vetoes: [
      // Codex/VADE P2 (PR #422): also cover the space-separated English forms
      // ("flow chart", "org chart", "organizational chart"), which the bare
      // `chart` noun would otherwise match.
      /(?<![\p{L}\p{N}_])(?:flow[-\s]?charts?|flödesschema(?:t)?|org[-\s]?charts?|organi[sz]ations?[-\s]?charts?|organi[sz]ational[-\s]?charts?|organisationsschema(?:t)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:plausible|google[-\s]?analytics|posthog|mixpanel|fathom|matomo|statcounter|vercel[-\s]?analytics)(?![\p{L}\p{N}_])/iu,
      // Codex P2 round 2: cover spaced/hyphenated Chart.js spellings too
      // ("chart js", "chart-js") — the bare noun guard alone must not be the
      // only thing standing between an explicit library choice and the dossier.
      /(?<![\p{L}\p{N}_])(?:chart[-.\s]?js|react-?chartjs(?:-2)?|highcharts|apexcharts|plotly|nivo|d3(?:\.js)?)(?![\p{L}\p{N}_])/iu,
    ],
  },
  // Capability-bound packages (2026-12-03): each id below is delivered by a soft
  // dossier and only arrives when the customer's own order names it.
  {
    capability: "theme-toggle",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:dark[-\s]?mode|light[-\s]?(?:and|\/)[-\s]?dark|theme[-\s]?(?:toggle|switch(?:er)?)|(?:mörkt|mörka)\s+(?:läge(?:t)?|tema(?:t)?)|(?:ljust|ljusa)\s+(?:och|eller)\s+(?:mörkt|mörka)|tema[-\s]?(?:växlar(?:e|en)|knapp(?:en)?|val(?:et)?)|växla\s+(?:mellan\s+)?(?:ljust|mörkt|tema(?:t)?))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "motion",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:animationer(?:na)?|animering(?:ar|arna)?|scroll[-\s]?(?:reveal|animation(?:er|s)?)|animate[-\s]on[-\s]scroll|fade[-\s]?in\s+on\s+scroll|(?:ton(?:a|ar)|fad(?:a|ar))\s+in\s+(?:vid|när|on)\s+(?:scroll(?:ning|a)?|besökaren\s+scrollar)|hover[-\s]?(?:effekt(?:er|erna)?|animation(?:er|s)?|effects?)|staggered?\s+(?:animations?|reveal|list)|animations?)(?![\p{L}\p{N}_])/iu,
    ],
    // Parallax and 3D motion are written freehand / by other dossiers.
    vetoes: [
      /(?<![\p{L}\p{N}_])(?:parallax|3d|webgl|three(?:\.js)?|lottie|gsap)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "data-table",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:data[-\s]?table|sorterbar(?:a|t)?\s+tabell(?:er|en)?|filtrerbar(?:a|t)?\s+tabell(?:er|en)?|tabell(?:en)?\s+med\s+(?:sortering|filter(?:ering)?|paginering)|(?:sortable|filterable|paginated)\s+tables?|table\s+with\s+(?:sorting|filter(?:ing|s)?|pagination))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "before-after-slider",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:före[-\s/]*(?:och|&|\/)?[-\s]*efter[-\s]?(?:bild(?:er|erna)?|slider|reglage(?:t)?|jämförelse(?:n)?|visning)|före\s*[/&-]\s*efter|(?:bild)?jämförelse(?:reglage|slider)(?:n)?|before[-\s/]*(?:and|&|\/)?[-\s]*after[-\s]?(?:slider|images?|photos?|comparison|gallery)|image[-\s]?compar(?:e|ison)[-\s]?slider)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "markdown-content",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:markdown(?:[-\s]?(?:innehåll(?:et)?|text(?:er|erna)?|filer(?:na)?|content|files?|artiklar(?:na)?|articles?))?|md[-\s]?filer(?:na)?)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "qr-code",
    requiresOrderEvidence: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:qr[-\s]?kod(?:en|er|erna)?|qr[-\s]?codes?)(?![\p{L}\p{N}_])/iu,
    ],
  },
  // `cms` left the vocabulary 2026-09-02 with the parked sanity-cms dossier
  // (sole provider). A capability without a backing dossier selects nothing,
  // so detecting it would only mute a freehand-able content surface.
];
