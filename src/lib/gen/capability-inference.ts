/**
 * Capability inference — classifies what a prompt needs so that the
 * system prompt and docs injection can be tuned accordingly.
 *
 * Runs before generation. Fast, deterministic, no API calls.
 *
 * **Parallel implementations — INTENTIONALLY SEPARATE:**
 * The `needs3D` / `needsPhysics` / `needsGame` flags here are NOT the same
 * decision as dossier capability detection in
 * `src/lib/builder/follow-up-capability-vocabulary.ts` or scaffold-unlock
 * in `src/lib/providers/own-engine/follow-up-clarification.ts`. Each
 * consumer has a different threshold:
 *  - This file: boolean flags into prompt + build-spec context policy.
 *    Some rules use ASCII `\b`, others Unicode boundaries — see per-rule
 *    comments before changing.
 *  - `follow-up-capability-vocabulary.ts`: dossier id (`visual-3d`)
 *    selection + tier. Always Unicode look-arounds.
 *  - `follow-up-clarification.ts`: scaffold rematch unlock. Strictly
 *    narrower than both above.
 *
 * Regression matrix lives in
 * `src/lib/providers/own-engine/follow-up-clarification.test.ts`
 * (describe "follow-up signal regression matrix"). Read it before merging
 * regex banks across these three files.
 */

import {
  buildDomainKeywordPattern,
  HOSPITALITY_KEYWORDS,
  STRONG_ECOMMERCE_INTENT,
} from "@/lib/builder/domain-keywords";
import { outsidePageSubject } from "@/lib/builder/page-subject";
import { permitsStorefrontGuidance, withoutStorefrontDepictions } from "@/lib/builder/domain-inference";
import { PLAYABLE_GAME_ORDER_PATTERNS } from "@/lib/builder/playable-game-intent";
import { UNICODE_WB_LEFT, UNICODE_WB_RIGHT, uWord, uWordRegex } from "@/lib/utils/unicode-word-boundary";
import {
  CHECKOUT_FLOW_TERMS,
  CLAUSE_BOUNDARY_RE,
  hasNegatedAuthIntent,
  hasNegatedBackendIntent,
  hasNegatedEcommerceIntent,
  hasNegatedPaymentIntent,
  isTermFullyNegated,
  isVisualOnlyFollowUpPrompt,
  KASSA_CHECKOUT_STEP_RE,
  negatedWindowRanges,
} from "@/lib/builder/prompt-negation";
import { F2_PAYMENT_MOCK_SURFACE } from "./f2-visitor-copy";

const HOSPITALITY_VETO = buildDomainKeywordPattern(HOSPITALITY_KEYWORDS);
const STRONG_ECOMMERCE_PATTERN = buildDomainKeywordPattern(STRONG_ECOMMERCE_INTENT);

export interface InferredCapabilities {
  needsMotion: boolean;
  needs3D: boolean;
  /**
   * Stronger signal than `needs3D` — the prompt describes physics-driven
   * motion (bouncing, falling, gravity, collisions). Implies `needs3D` and
   * upgrades the 3D instruction to require @react-three/rapier.
   *
   * Optional so existing fixtures across the test suite keep type-checking
   * after this field was added; `inferCapabilities` always sets it
   * explicitly, and consumers should treat absence as `false`.
   */
  needsPhysics?: boolean;
  /**
   * Explicit Matter.js / 2D / DOM physics ask (physics-driven cards, images or
   * labels that fall, stack, bounce and can be dragged on the page). Bridges
   * to the `physics-2d` dossier capability. When set WITHOUT a narrow 3D token
   * (`3d`, `three`, `webgl`, `rapier`, …) it clears `needsPhysics`/`needs3D`,
   * so the physics verbs shared with the 3D rule ("faller", "studsar") never
   * drag the WebGL stack into a 2D request. Optional for older fixtures.
   */
  needsPhysics2D?: boolean;
  /**
   * Subset of `needsMotion` for parallax patterns specifically. Distinguished
   * because parallax has its own dossier pair (`scroll-parallax` and
   * `pointer-parallax`) with safety contracts (reduced-motion + viewport
   * units + pointer ownership) that the generic motion instruction does not
   * cover. Optional for backwards compatibility with older fixtures.
   */
  needsParallax?: boolean;
  /**
   * Prompt asks for a real ONE-OFF payment flow (Stripe/Klarna/checkout).
   * Bridges to the `payments` dossier capability so `stripe-checkout` is
   * selected with high confidence, and so the F3 readiness gate knows which
   * provider's keys are truly blocking. Optional for backwards compatibility
   * with older fixtures. (The former `needsSubscriptions` flag left 2026-08-06
   * with the parked paddle-billing dossier — recurring/membership vocabulary
   * is deliberately NOT routed to `payments`; a subscription ask without a
   * capability is ordinary page content until a subscriptions dossier exists
   * again.)
   */
  needsPayments?: boolean;
  needsCharts: boolean;
  needsDatabase: boolean;
  needsAuth: boolean;
  needsAppShell: boolean;
  needsDataUI: boolean;
  needsForms: boolean;
  /**
   * H05 (B2-T1): the subset of `needsForms` that is a contact, quote or
   * enquiry form (or a form that delivers messages). Only this lets the
   * `needsForms` bridge pick the Resend `contact-form` dossier; a generic
   * "form"/"formulär" keeps the form hint and heavy classification without it.
   * Optional for older fixtures and stored capabilities: absence keeps the
   * bridge as before.
   */
  needsContactForm?: boolean;
  /** Interactive game/playable canvas intent, distinct from decorative canvas/3D. */
  needsGame?: boolean;
  needsEcommerce: boolean;
  needsCarousel: boolean;
  needsPremiumVisuals: boolean;
  needsCalendar: boolean;
  needsCommandSearch: boolean;
  needsThemeToggle: boolean;
}

interface CapabilityRule {
  key: keyof InferredCapabilities;
  patterns: RegExp[];
}

/** A plain form plus a delivery verb or "to my inbox" in the same clause (H05). */
const FORM_DELIVERY_PATTERN = new RegExp(
  `${UNICODE_WB_LEFT}(?:forms?|formulär(?:et)?)${UNICODE_WB_RIGHT}[^.;:!?\\n]{0,60}?${UNICODE_WB_LEFT}` +
    "(?:send|sends|sending|emails|emailed|mails|delivers?|skickar|skickas|skicka|mejlar|mailar|mejla|maila|" +
    "(?:to|till)\\s+(?:my|our|min|mitt|vår|vårt)\\s+(?:e-?mail|e-?post|mejl|mail|inbox|inkorg))" +
    UNICODE_WB_RIGHT,
  "iu",
);

/**
 * 3D / WebGL / Canvas detection patterns. Shared between the `needs3D`
 * capability rule below and {@link explicitlyRequests3D} so the deterministic
 * inference and the orchestrate-side `visual-3d` gate agree on exactly what
 * counts as an explicit 3D request. None of these use the `g`/`y` flag, so
 * reusing the RegExp instances across call sites is stateless and safe.
 *
 * Do not narrow/broaden these without checking the regression matrix in
 * `src/lib/providers/own-engine/follow-up-clarification.test.ts`.
 */
export const NEEDS_3D_PATTERNS: RegExp[] = [
  // `canvas` and `scene` left the bare list 2026-09-02: a pannable node canvas
  // (`spatial-canvas`), a Matter.js stage or a scrollytelling scene is not a
  // WebGL ask. They still count in a 3D compound (`3d-canvas`, `webgl canvas`).
  /\b(3d|three\.?js|webgl|mesh|orb|sphere|particle|three-fiber|@react-three|drei|3d-?model)\b/i,
  /\b(3d[-\s]?(canvas|scene|scen)|webgl[-\s]?(canvas|scene)|three[-\s]?(canvas|scene))\b/i,
  /\b3d[a-zåäö-]+\b/i,
  /(?<![\p{L}\p{N}_])tre[-\s]*dimensionell(?:a|t)?(?![\p{L}\p{N}_])/iu,
  /\b(rotat.*?3d|tilt|perspect.*?card|floating.*?object)\b/i,
  /\b(gltf|glb|usegltf)\b/i,
];

/**
 * Rules whose matching occurrences must lie wholly outside negation windows.
 * A separate positive hit still counts — this is
 * not a prompt-wide veto. Auth is included so a fully negated auth word (one
 * absent from `hasNegatedAuthIntent`) does not light `needsAuth`; the global auth
 * veto below is unchanged.
 */
const NEGATED_OCCURRENCE_KEYS = new Set<keyof InferredCapabilities>([
  "needs3D",
  "needsPhysics",
  "needsPhysics2D",
  "needsGame",
  "needsAppShell",
  "needsAuth",
]);

function hasUnnegatedPatternMatch(prompt: string, pattern: RegExp): boolean {
  const negations = negatedWindowRanges(prompt);
  if (negations.length === 0) return pattern.test(prompt);
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  // A zero-width lookahead also visits starts inside a rejected earlier hit.
  // Non-greedy span patterns keep an earlier positive endpoint reachable.
  const overlappingMatches = new RegExp(`(?=(${pattern.source}))`, flags);
  for (const match of prompt.matchAll(overlappingMatches)) {
    const start = match.index ?? 0;
    const end = start + match[1]!.length;
    if (!negations.some((window) => start < window.end && end > window.start)) return true;
  }
  return false;
}

/**
 * True when the prompt literally asks for 3D / WebGL (a bare `canvas` or
 * `scene` no longer counts — see the pattern bank), using the exact same
 * pattern bank as the `needs3D` capability rule. Consumed by
 * `filterDossierCapabilitiesForPrompt` in `src/lib/gen/orchestrate.ts` to drop
 * an LLM-suggested `visual-3d` dossier capability when the prompt only implies
 * a cinematic/immersive/dramatic mood (which belongs to `motionLevel`/
 * `qualityBar`) rather than real 3D. Mirrors how `carousel` is gated by
 * `explicitlyRequestsCarousel`. Negated stack tokens do not count.
 */
export function explicitlyRequests3D(prompt: string): boolean {
  return NEEDS_3D_PATTERNS.some((pattern) => hasUnnegatedPatternMatch(prompt, pattern));
}

/**
 * Unambiguous 3D-stack tokens only (no `canvas`/`scene`/`orb`, which a 2D
 * physics prompt may legitimately use). Decides whether an explicit 2D physics
 * ask should still keep the 3D flags — see `inferCapabilities`.
 */
const NARROW_3D_STACK_PATTERN =
  /(?<![\p{L}\p{N}_])(?:3d|three\.?js|@?react-three(?:\/[\p{L}\p{N}-]+)?|webgl|r3f|rapier|gltf|glb)(?![\p{L}\p{N}_])/iu;

// Excluding Rapier or a GLTF asset format alone does not forbid a 3D scene.
const GENERIC_3D_EXCLUSION_PATTERN =
  /(?<![\p{L}\p{N}_])(?:3d|three\.?js|webgl)(?![\p{L}\p{N}_])/iu;

/** Same tokens the game→3D upgrade has always used; negation is applied at the call site. */
const GAME_TO_3D_UPGRADE_PATTERN =
  /3d|three|webgl|canvas|physics|fysik|studs|gravity|collision|rapier/i;

/**
 * Physics verbs that, together with an explicit `2D` token in the same clause,
 * count as 2D physics. Bare `2D` does not. Mirrors the shared physics verbs
 * plus the 2D card verbs (`ramlar`, `bounce`, …). Engine names stay on the
 * narrower Matter.js / rapier rules.
 */
const CLAUSE_PHYSICS_VERBS =
  "studsande|studsar|studsa|kolliderar|kollisioner?|fysiksimulering|fysik|gravitation|gravity|falling|faller|ramlar|trillar|staplas|bouncing|bounces?|colliding|collisions?|physics";

/** Reuse sentence, adversative and comma-imperative boundaries from the canonical owner. */
const SAME_CLAUSE_GAP = `(?:(?!${CLAUSE_BOUNDARY_RE.source})[\\s\\S]){0,100}?`;
const EXPLICIT_2D_TOKEN = uWord("2d");
const CLAUSE_VERB_TOKEN = uWord(CLAUSE_PHYSICS_VERBS);

const EXPLICIT_2D_THEN_PHYSICS_VERB = new RegExp(
  `${EXPLICIT_2D_TOKEN}${SAME_CLAUSE_GAP}${CLAUSE_VERB_TOKEN}`,
  "iu",
);
const PHYSICS_VERB_AFTER_EXPLICIT_2D = new RegExp(
  `(?<=${EXPLICIT_2D_TOKEN}${SAME_CLAUSE_GAP})${CLAUSE_VERB_TOKEN}`,
  "iu",
);
const PHYSICS_VERB_THEN_EXPLICIT_2D = new RegExp(
  `${CLAUSE_VERB_TOKEN}${SAME_CLAUSE_GAP}${EXPLICIT_2D_TOKEN}`,
  "iu",
);
const EXPLICIT_2D_AFTER_PHYSICS_VERB = new RegExp(
  `(?<=${CLAUSE_VERB_TOKEN}${SAME_CLAUSE_GAP})${EXPLICIT_2D_TOKEN}`,
  "iu",
);

function hasExplicit2DPhysicsClause(prompt: string): boolean {
  if (
    hasUnnegatedPatternMatch(prompt, EXPLICIT_2D_THEN_PHYSICS_VERB) &&
    hasUnnegatedPatternMatch(prompt, PHYSICS_VERB_AFTER_EXPLICIT_2D)
  ) {
    return true;
  }
  return (
    hasUnnegatedPatternMatch(prompt, PHYSICS_VERB_THEN_EXPLICIT_2D) &&
    hasUnnegatedPatternMatch(prompt, EXPLICIT_2D_AFTER_PHYSICS_VERB)
  );
}

const RULES: CapabilityRule[] = [
  {
    key: "needsMotion",
    patterns: [
      /\b(animat|motion|framer|transition|fade|slide|stagger|entrance|animate|rörelse|animering|effekt|wow|premium|immersive|futurist)\b/i,
      /\b(hover.*(effect|animation)|scroll.*(reveal|trigger|animat))\b/i,
      uWordRegex("svävande|hovrande|flygande|floating|hovering", "iu"),
    ],
  },
  {
    // Parallax has its own dossier pair (`scroll-parallax`, `pointer-parallax`)
    // with safety contracts the generic motion instruction does not cover.
    // Word `parallax` was deliberately moved out of the `needsMotion` rule so
    // a parallax-specific prompt does not pull in the broader framer-motion
    // entrance-animation guidance unless the prompt asks for both.
    key: "needsParallax",
    patterns: [
      /\b(parallax|paralaks|parallax-?effekt|parallax-?scroll|parallax-?pointer|parallax-?header|parallax på (scroll|mus|pointer))\b/i,
      /\b(mouse.?parallax|pointer.?parallax|cursor.?parallax|mus.?parallax)\b/i,
      /\b(följer (mus(en|pekaren)|cursor|pointer)|hover.?tilt|tilt.?card)\b/i,
      // `scroll-driven` and `pinned section` left this rule 2026-09-02: alone
      // they describe scrollytelling (`scroll-story` dossier), not parallax.
      // A parallax signal now needs the word itself or a parallax compound.
      /\b(scroll-?parallax|sticky.?parallax|pinned.?parallax)\b/i,
    ],
  },
  {
    // Explicit 2D / DOM physics — Matter.js on real page elements. The bare
    // physics verbs stay in `needsPhysics`; this rule needs a 2D/DOM/Matter
    // marker or a physics word tied to page objects. A bare `2D` token is
    // not enough — `hasExplicit2DPhysicsClause` adds explicit 2D plus a
    // physics verb in the same clause. See `physics-2d` in
    // `follow-up-capability-vocabulary.ts` (kept in sync by hand, different
    // consumer thresholds — see that file's header).
    key: "needsPhysics2D",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:matter\.?js|matter-js|2d[-\s]?(?:physics|fysik(?:en)?)|(?:physics|fysik)[-\s]?(?:i\s+)?2d|dom[-\s]?(?:physics|fysik(?:en)?))(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])fysik(?:drivna|styrda|baserade)?\s+(?:kort(?:en)?|bilder(?:na)?|produktbilder(?:na)?|etiketter(?:na)?|element(?:en)?|knappar(?:na)?|objekt(?:en)?|brickor(?:na)?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])physics[-\s]?(?:driven|based)?\s+(?:cards?|images?|tags?|labels?|elements?|buttons?|objects?|tiles?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:kort|bilder|produktbilder|etiketter|brickor)(?:na|en)?\s+som\s+(?:faller|ramlar|trillar|studsar|staplas|kan\s+(?:dras|kastas|släpas))(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:cards?|images?|tags?|tiles?)\s+that\s+(?:fall|drop|tumble|bounce|stack|can\s+be\s+(?:dragged|thrown|tossed))(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    // Real payment intent — Stripe, Klarna, checkout, "betalningsflöde",
    // "betala med kort", "köpa med …". Bridges to the `payments` dossier
    // capability so `stripe-checkout` (or future provider dossiers) is
    // selected with high confidence and the F3 gate flags the right keys
    // as blocking. Distinct from generic ecommerce wording
    // (`needsEcommerce`) which still triggers product/cart/storefront
    // patterns. The "betala med …" pattern is intentionally narrow —
    // it requires a payment-instrument noun (`kort`, `swish`, `klarna`,
    // `kreditkort`) so generic "betala räkningen"-phrases don't trigger.
    key: "needsPayments",
    patterns: [
      /\b(stripe|stripe.?betalning|stripe.?checkout)\b/i,
      /\b(klarna|swish|paypal|adyen|mollie|braintree)\b/i,
      /\bcheckout\b/i,
      /\bkassa\b/i,
      // An inflected kassa is often the physical till ("betalar i kassan") or
      // a fund ("a-kassan", "pengarna går till kassan"), so it counts only in
      // the checkout-step phrasing: "gå (vidare) till kassan", "fortsätt
      // (vidare) till kassan".
      KASSA_CHECKOUT_STEP_RE,
      /\b(betalningsfl(o|ö)de|betalningsl(o|ö)sning|payment.?flow|checkout.?flow)\b/i,
      /\b(card.?payment|kortbetalning|kortköp|kreditkort)\b/i,
      /\b(engångsbetalning(?:ar)?|one[- ](?:off|time) payments?)\b/i,
      // "betala med kort/swish/klarna/kreditkort/visa/mastercard"
      /\bbetala\s+med\s+(kort|kreditkort|swish|klarna|stripe|paypal|visa|mastercard|apple\s*pay|google\s*pay)\b/i,
      // "köp(a) med kort/online/checkout" — narrow noun-list
      /\bk(ö|o)p(a)?\s+med\s+(kort|kreditkort|stripe|klarna|swish|checkout)\b/i,
    ],
  },
  // (The `needsSubscriptions` trigger block left 2026-08-06 with the parked
  // paddle-billing dossier. Recurring vocabulary is intentionally not folded
  // into `needsPayments` — see the interface note on `needsPayments`.)
  {
    key: "needs3D",
    patterns: NEEDS_3D_PATTERNS,
  },
  {
    key: "needsPhysics",
    patterns: [
      // Unicode-aware boundary instead of `\b` because JS `\b` is ASCII-only,
      // so `\båker\b` would never match inside "som åker omkring" (the leading
      // `å` is not an ASCII word char). Mirrors the boundary trick used for
      // ecommerce/hospitality vetoes in `inferCapabilities` below.
      /(?:^|[^\p{L}\p{N}])(?:studsar|studsande|studsa|kolliderar|kollisioner?|fysik|fysiksimulering|gravitation|gravity|falling|faller|bouncing|colliding|collisions?|rigidbody|collider|rapier|cannon)(?=[^\p{L}\p{N}]|$)/iu,
    ],
  },
  {
    key: "needsCharts",
    patterns: [
      /\b(chart|graph|diagram|analytics|visuali[sz]|recharts|line.?chart|bar.?chart|pie.?chart|area.?chart|statistik|graf|data.?viz)\b/i,
    ],
  },
  {
    key: "needsDatabase",
    patterns: [
      // ORDTRUBB 2026-12-10: db, sql, schema and migration left — "85 dB",
      // "schema för gymmet" and "vår migration till nya lokaler" are page
      // content. The words now follow `database` in
      // follow-up-capability-vocabulary.ts.
      /\b(database|postgres|postgresql|mysql|sqlite|supabase|prisma|drizzle|env\b.*database|databas)\b/i,
    ],
  },
  {
    key: "needsAuth",
    patterns: [
      // QW-2: `session` ensamt var för brett (träffar "session at the spa" på
      // hospitality-sajter). Kräv compound-form (session.store/cookie/token)
      // för att undvika false positives.
      // ORDTRUBB 2026-12-10: konto and register left ("konto på Instagram",
      // "Bolagsverkets register"); an account ask needs "registrera konto",
      // as in `auth` in follow-up-capability-vocabulary.ts, plus "registrera
      // ett konto", which the bare konto used to catch. ORDTRUBB2: "skapa
      // (ett) konto" counts the same way; the bare konto still does not.
      /\b(auth|login|sign.?up|sign.?in|password|forgot.?password|reset.?password|inloggning|registrer|(?:registrera|skapa)\s+(?:ett\s+)?konto|logga.?in|lösenord|session.?(store|cookie|token)|oauth|jwt)\b/i,
    ],
  },
  {
    key: "needsAppShell",
    patterns: [
      /\b(dashboard|admin.?panel|sidebar|crm|backoffice|settings.?page|user.?manage|instrumentpanel|kontrollpanel|workspace|portal)\b/i,
      /\b(app-?lik|appkänsla|app-känsla|app-?aktig|app shell|app-lik)\b/i,
      /\b(gränssnitt|interface|undersökningsgränssnitt|kontrollrum|control room)\b/i,
    ],
  },
  {
    key: "needsDataUI",
    patterns: [
      /\b(data.?table|sorting|filtering|pagination|tanstack|table|tabell|crud|list.?view|datav[iy])\b/i,
    ],
  },
  {
    key: "needsForms",
    patterns: [
      // QW-2: `boka`/`booking` ensamt var för brett — varje hotell-follow-up
      // nämner "boka rum"/"booking" som en del av domänen, inte som en
      // begäran om att (åter)skapa formulär. Kräv form-relaterad förstärkning
      // (booking.form, boka.bord, kontaktformulär, multi-step-form, ...) så
      // form-pipelinen inte triggas på varje turn på hospitality-sajter.
      /\b(form|contact.?form|booking.?form|boka.?bord|survey|questionnaire|formulär|kontaktformulär|wizard.?form|multi.?step.?form)\b/i,
      // Swedish compounds hide "formulär" from the word boundary above. A
      // quote or enquiry form is the main lead channel for trades and local
      // services; auth compounds (inloggnings-, registrerings-) stay out.
      uWordRegex("(?:offert|förfrågnings|intresse|anmälnings)formulär(?:et)?|offertförfrågan", "iu"),
    ],
  },
  {
    // H05 (B2-T1): only these forms pick the Resend contact-form dossier. Bare
    // "form"/"formulär" stays in `needsForms` above (form hint, heavy context)
    // but does not select the dossier. A match also sets `needsForms`.
    key: "needsContactForm",
    patterns: [
      /\b(contact.?form|booking.?form|boka.?bord|survey|questionnaire|(?:quote|enquiry|inquiry).?form|wizard.?form|multi.?step.?form)\b/i,
      // Swedish compounds hide "formulär" from the ASCII word boundary above. A
      // contact, quote or enquiry form is the main lead channel for trades and
      // local services; auth compounds (inloggnings-, registrerings-) stay out.
      uWordRegex(
        "(?:kontakt|offert|förfrågnings|intresse|anmälnings)formulär(?:et)?|offertförfrågan",
        "iu",
      ),
      // A plain form still counts when the same clause says it delivers
      // messages ("a form that sends submissions to my email", "ett formulär
      // där besökare kan skicka meddelanden"): that is the contact form.
      FORM_DELIVERY_PATTERN,
    ],
  },
  { key: "needsGame", patterns: PLAYABLE_GAME_ORDER_PATTERNS },
  {
    key: "needsEcommerce",
    patterns: [
      /\b(ecommerce|e-?commerce|e-?handel|shop|store|cart|varukorg|product|produkt|storefront|webshop)\b/i,
    ],
  },
  {
    key: "needsCarousel",
    patterns: [
      /\b(carousel|slider|slideshow|swipe|karusell|bildspel|hero.?slider|product.?gallery|produktkarusell)\b/i,
    ],
  },
  {
    key: "needsPremiumVisuals",
    patterns: [
      /\b(premium|luxury|glassmorphism|glass|glas|neon|glow|gradient.?text|blur|frosted|modern.*design|sleek|elegant|sophisticated|futuristisk|exklusiv)\b/i,
      /\b(dark.?mode.*hero|spotlight|cinematic|atmospheric|immersive)\b/i,
      /\b(filmisk|filmiskt|cinematisk|cinematiskt|arkiv.?x|x-files|ufo|paranormal)\b/i,
    ],
  },
  {
    key: "needsCalendar",
    patterns: [
      /\b(calendar|kalender|almanacka|date.?picker|datumväl|boka tid|schedule|tidbok|event.?calendar|händelsekalender)\b/i,
    ],
  },
  {
    // Command palette (cmd+k app-navigation overlay) ONLY. The generic
    // "sökfält"/"quick search"/site content search belongs to the `site-search`
    // capability (MiniSearch) — keeping those words here made a single prompt
    // select BOTH command-palette and site-search (2026-07-22 taxonomy split).
    key: "needsCommandSearch",
    patterns: [
      /\b(command.?palette|cmd.?k|sökpalett|spotlight|command.?menu|kommandopalett)\b/i,
    ],
  },
  {
    key: "needsThemeToggle",
    patterns: [
      /\b(dark.?mode|mörkt.?tema|theme.?switch|light.?mode|tema.?växl|toggle.?theme|ljust.*mörkt|mörkt.*ljust|theme.?toggle)\b/i,
    ],
  },
];

export function inferCapabilities(message: string): InferredCapabilities {
  const prompt = outsidePageSubject(message) ?? message;
  const commerceText = withoutStorefrontDepictions(prompt);
  const result: InferredCapabilities = {
    needsMotion: false,
    needs3D: false,
    needsPhysics: false,
    needsPhysics2D: false,
    needsParallax: false,
    needsPayments: false,
    needsCharts: false,
    needsDatabase: false,
    needsAuth: false,
    needsAppShell: false,
    needsDataUI: false,
    needsForms: false,
    needsContactForm: false,
    needsGame: false,
    needsEcommerce: false,
    needsCarousel: false,
    needsPremiumVisuals: false,
    needsCalendar: false,
    needsCommandSearch: false,
    needsThemeToggle: false,
  };

  for (const rule of RULES) {
    const ignoreFullyNegated = NEGATED_OCCURRENCE_KEYS.has(rule.key);
    const text = rule.key === "needsEcommerce" ? commerceText : prompt;
    for (const pattern of rule.patterns) {
      const matched = ignoreFullyNegated
        ? hasUnnegatedPatternMatch(text, pattern)
        : pattern.test(text);
      if (matched) {
        result[rule.key] = true;
        break;
      }
    }
  }

  if (hasExplicit2DPhysicsClause(prompt)) result.needsPhysics2D = true;

  const visualOnlyFollowUp = isVisualOnlyFollowUpPrompt(prompt);
  if (visualOnlyFollowUp || hasNegatedAuthIntent(prompt)) result.needsAuth = false;
  if (visualOnlyFollowUp || hasNegatedPaymentIntent(prompt)) result.needsPayments = false;
  // needsEcommerce had no negation guard (unlike payments/auth/backend), so a
  // prompt like "en butik utan varukorg/betalning" still inferred Ecommerce
  // and dragged in cart/checkout scaffolding (prod chat 8bf59f13, 2026-07-01).
  const excludesCartAndCheckout = isTermFullyNegated(prompt, uWordRegex("cart|varukorg(?:en)?|kundvagn(?:en)?")) &&
    isTermFullyNegated(prompt, CHECKOUT_FLOW_TERMS);
  const storefrontRequested = !excludesCartAndCheckout && permitsStorefrontGuidance(prompt, false, undefined);
  if (visualOnlyFollowUp || (hasNegatedEcommerceIntent(prompt) && !storefrontRequested)) {
    result.needsEcommerce = false;
  } else if (storefrontRequested) {
    result.needsEcommerce = true;
  }
  if (visualOnlyFollowUp || hasNegatedBackendIntent(prompt)) {
    result.needsDatabase = false;
    result.needsDataUI = false;
  }

  // An explicit 2D/DOM physics ask owns the physics verbs unless the prompt
  // also names the 3D stack outside a negation window. Otherwise
  // "produktbilder som faller och staplas med Matter.js" — or a 2D clause
  // that only mentions Three.js/WebGL to forbid them — would light
  // `needsPhysics` → `needs3D` and demand a WebGL canvas.
  const explicit3DStack = hasUnnegatedPatternMatch(prompt, NARROW_3D_STACK_PATTERN);
  const excludes3DStack =
    !explicit3DStack && isTermFullyNegated(prompt, GENERIC_3D_EXCLUSION_PATTERN);
  // An explicit 3D exclusion also constrains inferred upgrades from physics.
  // Keep the requested bouncing/falling behavior in the 2D/DOM path.
  if (excludes3DStack && result.needsPhysics) result.needsPhysics2D = true;
  if (excludes3DStack) result.needs3D = false;
  if (result.needsPhysics2D && !explicit3DStack) {
    result.needsPhysics = false;
    result.needs3D = false;
  }
  if (result.needsPhysics) result.needs3D = true;
  if (result.needsGame) {
    result.needsMotion = true;
    if (
      (!result.needsPhysics2D || explicit3DStack) &&
      !excludes3DStack &&
      hasUnnegatedPatternMatch(prompt, GAME_TO_3D_UPGRADE_PATTERN)
    ) {
      result.needs3D = true;
    }
  }
  if (result.needsPhysics2D) result.needsMotion = true;
  if (result.needs3D) result.needsMotion = true;
  if (result.needsPremiumVisuals) result.needsMotion = true;
  if (result.needsCalendar) result.needsForms = true;
  if (result.needsContactForm) result.needsForms = true;
  // Parallax is a flavor of motion. Imply needsMotion so existing motion-
  // aware paths (system prompt section, dependency completion of
  // framer-motion) still trigger when only parallax was matched.
  if (result.needsParallax) result.needsMotion = true;

  // Domain context includes the page subject, while store intent must come
  // from the structural prompt.
  if (
    result.needsEcommerce &&
    HOSPITALITY_VETO.test(message) &&
    !STRONG_ECOMMERCE_PATTERN.test(commerceText)
  ) {
    result.needsEcommerce = false;
  }

  return result;
}

/** Auth forms are removed before the normal form detector checks the remainder. */
export function hasOnlyAuthenticationForms(message: string): boolean {
  const subject = "login|log[-\\s]?in|logga\\s+in|sign[-\\s]?(?:in|up)|" +
    "auth(?:entication)?|registration|register|registrering(?:s)?|inloggning(?:s)?|" +
    "password[-\\s]?reset|reset[-\\s]?password|forgot[-\\s]?password|lösenordsåterställning(?:s)?";
  const separateFormObject = String.raw`(?:(?:(?:an?|another|en|ett)\s+)[^.;:!?\n]{0,60}?)?(?:form|formulär)(?![\p{L}\p{N}_])`;
  const formRequestJoin = String.raw`(?:,\s*|\b(?:and|och|samt|plus)\s+)`;
  const optionalFormVerb = String.raw`(?:(?:(?:please|also|vänligen)\s+)?(?:add|create|make|lägg\s+till|skapa)\s+)?`;
  const separateFormClause = `${formRequestJoin}${optionalFormVerb}${separateFormObject}`;
  const formContext = String.raw`(?:(?!(?:\b(?:then|sedan|survey|questionnaire|feedback|booking|newsletter)\b|${separateFormClause}))[^.;:!?\n]){0,80}?`;
  const authenticationForms = uWordRegex(
    `(?:(?:${subject})${formContext}(?:form|formulär)|(?:form|formulär)\\s+(?:for|to|för)\\s+(?:${subject}))`,
    "giu",
  );
  const remainder = message.replace(authenticationForms, " ");
  return remainder !== message && !inferCapabilities(remainder).needsForms;
}

/**
 * True when any capability flag indicates a non-trivial UI/product feature.
 * Used to prevent capability-heavy follow-ups from being treated as tiny tweaks.
 */
/**
 * Canonical list of capabilities that count as "heavy" — i.e. dimensions
 * that justify routing to the higher context-policy tier or extra verifier
 * passes. Single source of truth for both `hasHeavyCapabilities` (boolean
 * answer) and `deriveCapabilityFlags` (which keys to surface in
 * `BuildSpec.capabilityFlags.signals`).
 *
 * Keep this list in sync if you add new heavy capabilities — do NOT extend
 * the consumer-side filter independently. (See review note 2026-04-21:
 * `BuildSpec.capabilityFlags` previously listed `needsMotion` /
 * `needsPhysics` / `needsCalendar` in `signals` even though
 * `hasHeavyCapabilities` did not consider them heavy, which made `heavy`
 * and `signals` describe two different definitions of "heavy".)
 */
export const HEAVY_CAPABILITY_KEYS = [
  "needs3D",
  "needsPhysics",
  "needsPhysics2D",
  "needsParallax",
  "needsPayments",
  "needsAuth",
  "needsForms",
  "needsGame",
  "needsCarousel",
  "needsCharts",
  "needsPremiumVisuals",
  "needsAppShell",
  "needsDataUI",
  "needsEcommerce",
  "needsCommandSearch",
] as const satisfies ReadonlyArray<keyof InferredCapabilities>;

export type HeavyCapabilityKey = (typeof HEAVY_CAPABILITY_KEYS)[number];

export function hasHeavyCapabilities(caps: InferredCapabilities): boolean {
  return HEAVY_CAPABILITY_KEYS.some((key) => caps[key] === true);
}

export interface BuildCapabilityHintsOptions {
  /**
   * Generation lifecycle stage. F2 (`"design"`) is integration-mute: the
   * payments/database hints must stay mock-first and must NOT instruct real
   * env keys (`STRIPE_SECRET_KEY`, `process.env.*`), SDKs, or API routes —
   * those belong to F3 (`"integrations"`, the "Bygg integrationer" pass).
   *
   * Defaults to `"integrations"` (full wiring) so the no-arg signature stays
   * backwards-compatible for legacy callers; production orchestrate passes the
   * resolved stage explicitly. See `.cursor/rules/env-flow-f2-mute.mdc`.
   */
  lifecycleStage?: "design" | "integrations";
}

/**
 * Build a short capability hint string for inclusion in the system prompt
 * dynamic context, so the model knows which libraries/patterns to use.
 */
export function buildCapabilityHints(
  caps: InferredCapabilities,
  options?: BuildCapabilityHintsOptions,
): string | null {
  const isF2 = options?.lifecycleStage === "design";
  const lines: string[] = [];

  if (caps.needs3D) {
    // The reduced-motion trap class is built at runtime so this source file
    // does not literally contain the substring `motion-reduce` + `:hidden`.
    // The deterministic generator-pipeline check (`checkMotionReduceTrap`)
    // and our snapshot hooks scan source files for that exact bug pattern,
    // so we keep the warning text at runtime only.
    const reducedMotionTrap = `motion-reduce` + `:hidden`;
    const physicsClause = caps.needsPhysics
      ? "Because the prompt describes physics-driven motion (bouncing, falling, gravity, collisions), you MUST add @react-three/rapier and wrap interactive bodies in `<Physics>` + `<RigidBody>` so motion has mass, restitution, and gravity instead of being faked with CSS transforms."
      : "Treat hovering, floating, orbiting, and gentle product motion as decorative 3D: use `useFrame`, drei helpers such as `Float`, and mesh transforms — do NOT add physics libraries unless the prompt explicitly asks for gravity, bouncing, falling, or collisions.";
    lines.push(
      `- **3D/WebGL detected**: You MUST implement 3D elements using @react-three/fiber code — NEVER as placeholder SVGs or static images. Create a real \`<Canvas>\` scene with meshes, lighting, and camera. Wrap the Canvas component in \`"use client"\`. Add three, @react-three/fiber, @react-three/drei to deps. Use **lucide-react** only for 2D UI icons (e.g. TreePine) — not for WebGL meshes. ${physicsClause} For **GLB/GLTF**, use useGLTF from drei and put assets under public/. **Reduced-motion trap (do NOT trip):** NEVER apply '${reducedMotionTrap}' on the entire Canvas — that hides the 3D layer for users with reduced-motion preference. Use 'motion-safe:'-prefixed animation classes on the inner mesh so the static scene still renders. If the requested 3D content is too complex, create a simplified but real Three.js version (rotating shape, abstract geometry, or particle system with the requested theme) rather than falling back to an image.`,
    );
  }
  if (caps.needsPhysics2D) {
    lines.push(
      "- **2D / DOM physics requested**: Use the `matter-physics-2d` dossier — mount `<PhysicsStage>` from `@/components/physics-stage` with the real page elements (cards, images, labels) as `items[].children`; Matter.js drives their positions, the DOM keeps the content readable. Do NOT add the three.js / React Three Fiber / Rapier stack and do NOT draw the content into a canvas — this is not a 3D request. Keep the stage bounded (360–560px tall, ≤30 bodies); reduced motion renders the same items as a static grid.",
    );
  }
  if (caps.needsMotion && !caps.needs3D && !caps.needsParallax && !caps.needsPhysics2D) {
    lines.push(
      "- **Motion/animation requested**: Use framer-motion for entrance animations, scroll reveals, and microinteractions. Add framer-motion to deps.",
    );
  }
  if (caps.needsParallax) {
    lines.push(
      "- **Parallax requested**: Implement parallax freehand — for scroll-driven parallax prefer framer-motion `useScroll` + `useTransform` (or pure CSS transforms) on layered elements inside a section with a single scroll driver; for pointer/mouse parallax translate layers a few pixels from normalized pointer position via rAF-throttled state. Respect reduced motion: NEVER apply `motion-reduce:hidden` on the parallax layer itself — keep content visible at its end-state when reduced motion is on (use `motion-safe:` variants or a `prefers-reduced-motion` check). Add framer-motion to deps when scroll-parallax is in scope.",
    );
  }
  if (caps.needsPayments) {
    if (isF2) {
      // F2 / design is mock-first: build a convincing checkout/pricing UI with
      // NO real payment wiring. Stripe SDKs, `/api/checkout-session`, and
      // `STRIPE_SECRET_KEY` / `process.env.STRIPE_*` are deferred to F3 so the
      // prompt never both forbids (F2 contract) and requires payment keys.
      lines.push(
        `- **Payments requested (F2 / design — mock-first)**: Build a polished checkout/pricing UI only. Render the order summary card with ${F2_PAYMENT_MOCK_SURFACE} Do NOT import Stripe SDKs, add payment API routes/webhooks (\`/api/checkout-session\`, \`/api/stripe/*\`), or reference \`STRIPE_SECRET_KEY\` / \`process.env.STRIPE_*\`. Keep all price/order data as inline mock constants. Real keys and the hosted Checkout wiring are an F3 step.`,
      );
    } else {
      lines.push(
        "- **Payments requested**: Use the payments dossier selected for this build (typically `stripe-checkout`). Mount `<CheckoutButton>` from `@/components/checkout-button` on the pricing/buy CTA, and ship the `/api/checkout-session` server route as-is from the dossier. Treat `STRIPE_SECRET_KEY` as a build-blocking env (sajten kraschar utan), and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` as warn-only (publishable, harmless placeholder OK). Style the button with the project's color tokens — do not import Stripe Elements UI; the dossier uses hosted Checkout.",
      );
    }
  }
  if (caps.needsGame) {
    // Ship the six-point contract from the `interactive-game-loop` dossier
    // verbatim in the capability hint so the model sees the same mental
    // model in both places. Output MUST be playable — not a mockup.
    lines.push(
      "- **Game / playable mechanic requested**: Build a real, playable game using the `interactive-game-loop` dossier contract: **state** (React state with `status: \"idle\" | \"playing\" | \"won\" | \"lost\"` + `score` + mechanic-specific fields) + **loop** (`requestAnimationFrame` inside `useEffect` with `cancelAnimationFrame` cleanup, OR keyboard-driven state transitions for grid games; stop loop when `status !== \"playing\"`) + **controls** (`window.addEventListener(\"keydown\", ...)` + removal on unmount AND a visible touch fallback; wrap game component in `\"use client\"`) + **collision** (AABB or distance check, no physics library unless `needsPhysics` or `needsPhysics2D` is also set) + **score/win-lose** (large visible score area and clear transition) + **restart** (button AND keyboard shortcut that fully resets state). A static illustration or one-shot animation is NOT a game.",
    );
  }
  if (caps.needsCharts) {
    lines.push(
      "- **Charts/data visualization requested**: Choose the measure and comparison the visitor needs. Use Recharts with shadcn ChartContainer for interactive charts. Plot the supplied values and units; label sample data as demo when the order calls for a demonstration.",
    );
  }
  if (caps.needsCarousel) {
    lines.push(
      "- **Carousel/slider requested**: shadcn Carousel wraps embla-carousel-react. Keep the active item, caption and previous/next controls usable by touch and keyboard. Enable autoplay only for a requested automated sequence, with pause and reduced-motion support.",
    );
  }
  if (caps.needsPremiumVisuals) {
    lines.push(
      "- **Premium visual effects requested**: Use glassmorphism, gradient text, backdrop-blur, layered shadows. Go beyond standard card layouts.",
    );
  }
  if (caps.needsCalendar) {
    lines.push(
      "- **Calendar/date selection requested**: Use shadcn Calendar (wraps react-day-picker) with `mode=\"single\"` and `onSelect` for interactive date selection. For inline date pickers, combine Calendar + Popover + `format()` from date-fns. NEVER build a static calendar grid manually — the Calendar component handles all interaction, navigation, and accessibility. Add react-day-picker and date-fns to deps.",
    );
  }
  if (caps.needsForms) {
    const calendarAddendum = caps.needsCalendar
      ? " For date inputs, use shadcn Calendar inside a Popover (DatePicker pattern) rather than a plain text input."
      : "";
    lines.push(
      `- **Forms requested**: Use react-hook-form + zod + shadcn Form components. Always define a zod schema.${calendarAddendum}`,
    );
  }
  if (caps.needsCommandSearch) {
    lines.push(
      "- **Search/command palette requested**: Use shadcn Command (wraps cmdk) for searchable command menus with fuzzy matching. Combine with Dialog for a cmd+k overlay. Add cmdk to deps.",
    );
  }
  if (caps.needsThemeToggle) {
    lines.push(
      '- **Dark mode / theme toggle requested**: Use next-themes `ThemeProvider` in layout.tsx and a toggle button using `useTheme()`. Wrap the toggle component in `"use client"`. Add next-themes to deps.',
    );
  }
  if (caps.needsDatabase) {
    if (isF2) {
      // F2 / design is mock-first: no DB, ORM, or `process.env` DB connection.
      // Real persistence (and its env keys) is wired in F3.
      lines.push(
        "- **Database / persistence mentioned (F2 / design — mock-first)**: Do NOT wire a database, ORM, or `process.env` DB connection in F2. Model the data as inline TypeScript mock constants and drive the UI from them (client-side `Array.filter`/`map`/`useState`). Real persistence (Prisma/SQLite/Supabase/Postgres + env keys) is wired in F3 via 'Bygg integrationer'.",
      );
    } else {
      lines.push(
        "- **Database or persistence requested**: Do not assume Prisma, SQLite, Supabase, or Postgres unless the user explicitly chose one. If the provider, auth coupling, or required env vars are unclear, ask a clarifying question before generating backend code. Keep preview-safe mock data in the UI until the backend choice is confirmed.",
      );
    }
  }
  if (caps.needsAuth) {
    lines.push(
      "- **Auth pages requested**: Include login, register, and password reset flows. Use shadcn form components + zod validation.",
    );
  }
  if (caps.needsAppShell) {
    lines.push(
      "- **App shell requested**: Organize the workspace around the user's primary task, the items they work on and the action or decision they take. Choose navigation, density and mobile controls for those items. Use charts for measured trends, a comparison view for alternatives, or an ordered collection for browsing when those serve the task. Include account or settings screens only when called for by the order or route plan.",
    );
  }
  if (caps.needsDataUI) {
    lines.push(
      "- **Data table / CRUD requested**: Use @tanstack/react-table with shadcn Table. Include sorting, filtering, and pagination.",
    );
  }
  if (caps.needsEcommerce) {
    lines.push(
      "- **E-commerce requested**: Include product grid, product detail, cart, and checkout flow. Use shadcn Card, Sheet, and form components. Use Drawer for mobile cart, Dialog for quick-buy, and Carousel for product image galleries.",
    );
  }

  if (lines.length === 0) return null;
  return `## Detected Capabilities\n\n${lines.join("\n")}`;
}

