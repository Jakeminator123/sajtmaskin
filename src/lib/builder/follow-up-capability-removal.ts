/**
 * Follow-up capability REMOVAL detection (Bugg B).
 *
 * The capability floor (`enforceFollowUpCapabilityFloor`) is deliberately
 * can-only-grow: a follow-up never silently drops an integration the base
 * version established. That invariant is right for the common case, but it
 * left a real gap — there was NO way to intentionally REMOVE an established
 * integration on a follow-up.
 *
 * Prod-fall (chat e298da50): "Ta bort Stripe-betalningsgrejjen" produced a new
 * version with the exact same files. `collectExplicitRouteRemovals` needs
 * route/page context, so an integration removal with no page name yields an
 * empty set; the floor then re-injected `payments`, `stripe-checkout` was
 * re-selected, and the files were preserved verbatim.
 *
 * This module is the explicit-removal signal that closes that gap. It pairs a
 * removal verb ("ta bort", "remove", "radera", …) with an INTEGRATION term
 * (stripe/betalning/checkout, auth/inloggning, analytics, …) and returns the
 * dossier capability ids the user asked to remove.
 *
 * Deliberately narrow — removal shrinks established integrations and
 * explicit instruction-only selections (e.g. game or native video).
 * Visual/section removals ("ta bort hero-sektionen") are handled elsewhere
 * (route clamp / element preservation) and must NOT shrink a capability here.
 *
 * IMPORTANT: this file owns its own integration-term regexes and does NOT
 * import from `follow-up-capability-vocabulary.ts` (owned by an open PR).
 * Every pattern uses Unicode-aware look-arounds (never ASCII `\b`) so Swedish
 * `å/ä/ö` boundary correctly — see `.cursor/rules/unicode-regex.mdc`.
 */

/**
 * Removal verbs, Swedish + English. Presence is REQUIRED before any match.
 * `drop` excludes the UI noun `drop-down`/`drop down` (Codex P2 on #447).
 */
const REMOVAL_VERB_RE =
  /(?<![\p{L}\p{N}_])(?:ta\s+bort|tag\s+bort|ta\s+väck|plocka\s+bort|radera|släng(?:\s+ut)?|slänga(?:\s+ut)?|bli\s+av\s+med|remove|delete|drop(?!\s*-?\s*down)|strip\s+out|get\s+rid\s+of|rip\s+out)(?![\p{L}\p{N}_])/giu;

/**
 * Additive/replacement verbs. An integration term whose NEAREST preceding verb
 * is additive sits in an add/replace clause ("… och lägg till Stripe", "… och
 * använd Klarna i stället") and must not shrink the capability (Codex P2 ×2 on
 * #447: compound add+remove and provider swap).
 */
const ADDITIVE_VERB_RE =
  /(?<![\p{L}\p{N}_])(?:lägg(?:a)?\s+(?:till|tillbaka)|sätt(?:a)?\s+tillbaka|återinför(?:a)?|(?:åter)?aktivera(?:r)?|addera|add|skapa|create|inför|installera|install|använd(?:a)?|byt(?:a)?\s+(?:till|ut\s+mot)|switch\s+to|use|ersätt(?:a)?\s+med|replace\s+with|re-?add|(?:re-?)?enable|(?:re-?)?activate|bring\s+back|put\s+back|restore|i\s?stället|istället|instead)(?![\p{L}\p{N}_])/giu;

/**
 * STRICT re-add verbs — the ONLY verbs that produce a `readdedCapabilities`
 * signal (which clears a durable removal tombstone downstream). Deliberately
 * UNAMBIGUOUS restore forms only. Generic additive language never qualifies —
 * neither bare add verbs ("Add Stripe accent colors", "Lägg till
 * checkout-sektionen" — Bugbot HIGH #1 on #497) nor add-verbs with a repeat
 * word ("Use Stripe for branding again" — Bugbot HIGH #2): both appear in
 * routine branding/layout prompts where the integration token is descriptive.
 * A false readd IS the resurrection-P1 this fix closes; a missed readd is only
 * a UX gap (the user says "lägg tillbaka Stripe"/"restore Stripe", or re-adds
 * via the Byggblock UI). Generic additive verbs keep their one legitimate
 * role: vetoing a false removal ({@link ADDITIVE_VERB_RE}).
 */
const READD_VERB_RE =
  /(?<![\p{L}\p{N}_])(?:lägg(?:a)?\s+tillbaka|sätt(?:a)?\s+tillbaka|återinför(?:a)?|återaktivera(?:r)?|re-?add|re-?enable|re-?activate|bring\s+back|put\s+back|restore)(?![\p{L}\p{N}_])/giu;

/**
 * Negation guard for re-add clauses: "jag vill INTE använda Stripe", "en sida
 * UTAN betalning", "don't add Stripe". A negated clause never re-activates.
 */
const NEGATION_RE =
  /(?<![\p{L}\p{N}_])(?:inte|icke|ingen|inga|inget|ej|utan|aldrig|not|no|without|never|don'?t|doesn'?t|won'?t|stop)(?![\p{L}\p{N}_])/iu;

// Integrations retain their existing veto for UI and branding edits.
const INTEGRATION_UI_CONTROL_RE =
  /(?:knapp|button|länk|\blink\b|ikon|icon|selector|dropdown|drop-?down|väljare|meny|menu|sektion|section|sidan?\b|page|block\b|rubrik|heading|färg|colou?r|tema|theme|logo|logga|favicon)/iu;

// A control can immediately modify a capability ("checkout-knappen",
// "Stripe logo") or be the named target ("knappen för videon"). A location
// phrase such as "från startsidan" says where to remove the capability.
const UI_CONTROL_NOUN = String.raw`(?:knapp(?:en|ar|arna)?|buttons?|länk(?:en|ar|arna)?|links?|ikon(?:en|er|erna)?|icons?|selectors?|drop-?downs?|väljare(?:n)?|meny(?:n|er|erna)?|menus?|sektion(?:en|er|erna)?|sections?|sid(?:a|an|or|orna)|pages?|block(?:et|en)?|rubrik(?:en|er|erna)?|headings?|färg(?:en|er|erna)?|colou?rs?|tema(?:t|n)?|themes?|logo(?:typ(?:en|er|erna)?|s)?|logg(?:a|an|or|orna)|favicons?|bild(?:en|er|erna)?|images?|etikett(?:en|er|erna)?|labels?)`;
const UI_CONTROL_SUFFIX_RE = new RegExp(
  String.raw`^(?:['’]s)?[-\s]+(?:(?:checkout|payments?|billing|brand|accent)[-\s]+)?${UI_CONTROL_NOUN}(?![\p{L}\p{N}_])`,
  "iu",
);
// Some capability patterns match an entire Swedish compound.
const UI_CONTROL_COMPOUND_RE = new RegExp(String.raw`^\p{L}+${UI_CONTROL_NOUN}$`, "iu");
const UI_CONTROL_PREFIX_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])${UI_CONTROL_NOUN}\s+(?:för|till|for|of)\s+(?:(?:the|den|det)\s+)?$`,
  "iu",
);

// The instruction target must be the feature itself. A bare "game" in
// copy such as "remove the tagline 'before the game begins'" is incidental.
const COPY_REMOVAL_TARGET_RE =
  /["'“”‘’]|(?<![\p{L}\p{N}_])(?:text(?:en)?|copy|slogan(?:en)?|tagline|rubrik(?:en)?|heading|title|cit(?:at|atet)|quote)(?![\p{L}\p{N}_])/iu;

interface RemovalCapabilityEntry {
  /** Must match a capability id declared by a dossier manifest in the runtime registry. */
  capability: string;
  patterns: RegExp[];
  rejectCopyTarget?: boolean;
  /**
   * Optional veto patterns. If any matches the message the whole entry is
   * suppressed — mirrors the veto mechanism in `follow-up-capability-vocabulary.ts`
   * so overlapping term families (e.g. newsletter "prenumeration" vs. Paddle
   * `subscriptions`) resolve to a single capability instead of double-firing.
   * Veto regexes carry only `iu` flags (no `g`) so `.test()` stays stateless.
   */
  vetoes?: RegExp[];
}

/**
 * Capabilities that a follow-up may explicitly remove. Visual section
 * capabilities (hero/pricing/testimonials/…) belong to the layout edit path.
 */
const REMOVAL_CAPABILITY_TERMS: RemovalCapabilityEntry[] = [
  {
    // ONE-OFF payments (stripe-checkout). The Unicode look-behind on
    // `betalning[...]` means it does NOT match inside compounds like
    // "prenumerationsbetalning" (preceded by a letter). The former separate
    // `subscriptions` removal entry left 2026-08-06 with the parked
    // paddle-billing dossier — no project ever had the capability built
    // (zero prod selections), so there is nothing for a removal ask to shrink.
    capability: "payments",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:stripe|klarna|swish|paypal|adyen|mollie|braintree)(?![\p{L}\p{N}_])/iu,
      // `betalning[...]` catches Swedish compounds like "betalningsgrejjen",
      // "betalningarna", "betalningsflödet" once a removal verb is present.
      /(?<![\p{L}\p{N}_])betalning[\p{L}]*(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:payments?|checkout|kassa|kortbetalning[\p{L}]*|kortköp|kreditkort)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "auth",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:auth|inloggning(?:en|ar)?|logga\s+in|login|sign[-\s]?in|sign[-\s]?up|register(?:ing)?|registrering(?:en)?|clerk|next-?auth|auth\.js)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:lösenord[\p{L}]*|password|oauth)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "analytics",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:analytics|webbanalys|webb-?analys|plausible|vercel[-\s]?analytics|google[-\s]?analytics|posthog|mixpanel|fathom)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "error-tracking",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:sentry|error[-\s]?tracking|fel-?spårning|crash[-\s]?reporting|bugsnag|rollbar|datadog)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "newsletter-subscribe",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:nyhetsbrev(?:et|en)?|newsletter|mailchimp|brevo|mailerlite)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "contact-form",
    patterns: [
      /(?<![\p{L}\p{N}_])(?:kontaktform(?:ulär(?:et)?)?|contact[-\s]?form|resend)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "interactive-game",
    rejectCopyTarget: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:(?:webb-?|mini-?|quiz-?|minnes-?|interaktivt\s+)?spel(?:et|en)?|interactive-game(?:-loop)?|(?:mini-?)?games?)(?![\p{L}\p{N}_])/iu,
      /(?<![\p{L}\p{N}_])(?:pac-?man|snake(?:-?game)?|tetris|breakout|pong|arkanoid|space-?invaders|flappy(?:-?bird)?|asteroids|frogger|galaga)(?![\p{L}\p{N}_])/iu,
    ],
  },
  {
    capability: "video-embed",
    rejectCopyTarget: true,
    patterns: [
      /(?<![\p{L}\p{N}_])(?:video(?:n|r|rna|s)?|videoklipp(?:et)?|video-embed|native-video-embed|videoinbäddning(?:en)?|videospelare(?:n)?|video[-\s]players?|(?:background|hero)[-\s]videos?|(?:bakgrunds|hero[-\s]?)(?:video|film)(?:n|en)?|videobakgrund(?:en)?)(?![\p{L}\p{N}_]|[-\s]+(?:games?|calls?|chat|editing)(?![\p{L}\p{N}_]))/iu,
    ],
  },
];

export interface CapabilityRemovalDetection {
  /** Manifest-owned dossier capability ids the user asked to remove. */
  removedCapabilities: string[];
  /**
   * Dossier capability ids the user EXPLICITLY re-activated this round ("lägg
   * till/tillbaka Stripe"). This is the ONLY signal allowed to clear a durable
   * removal tombstone in `mergePersistedOrchestrationSnapshots` — never the
   * derived/effective floor (which can carry a capability back in from brief,
   * file-evidence, F3-approval or inference and would silently resurrect a
   * removed integration).
   */
  readdedCapabilities: string[];
  /** Concrete substrings that triggered each match (debug + telemetry). */
  matchedKeywords: string[];
}

function uniquePreservingOrder<T>(values: Iterable<T>): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function verbStartPositions(text: string, re: RegExp): number[] {
  re.lastIndex = 0;
  return [...text.matchAll(re)].map((m) => m.index ?? 0);
}

/** Nearest verb position strictly BEFORE `index`, or null when none precedes. */
function nearestPreceding(positions: readonly number[], index: number): number | null {
  let best: number | null = null;
  for (const position of positions) {
    if (position < index && (best === null || position > best)) best = position;
  }
  return best;
}

function clauseAt(text: string, index: number): string {
  const separator =
    /[,;]|\n|(?<![\p{L}\p{N}_])(?:och|men|and|but)(?![\p{L}\p{N}_])/giu;
  let start = 0;
  let end = text.length;
  for (const match of text.matchAll(separator)) {
    const position = match.index ?? 0;
    if (position < index) {
      start = position + match[0].length;
      continue;
    }
    end = position;
    break;
  }
  return text.slice(start, end);
}

/**
 * Detect explicit integration-capability removals in a follow-up prompt.
 *
 * Clause-scoping (Codex P2s on #447): each integration term is attributed to
 * its NEAREST preceding verb. A term governed by an additive verb ("lägg till
 * Stripe", "använd Klarna i stället") marks the capability as replaced/added
 * — the capability is only reported removed when at least one term sits in a
 * removal clause AND no term of the same capability sits in an additive one.
 * UI-control compounds (checkout-knappen) never count as integration removal.
 *
 * @returns Empty result unless the prompt contains BOTH a removal verb and at
 *          least one integration term in removal context. The caller
 *          (orchestrate) removes the returned ids from the capability floor +
 *          dossier selection.
 */
export function detectCapabilityRemoval(message: string): CapabilityRemovalDetection {
  const trimmed = String(message ?? "").trim();
  const empty: CapabilityRemovalDetection = {
    removedCapabilities: [],
    readdedCapabilities: [],
    matchedKeywords: [],
  };
  if (!trimmed) {
    return empty;
  }
  const removalPositions = verbStartPositions(trimmed, REMOVAL_VERB_RE);
  const additivePositions = verbStartPositions(trimmed, ADDITIVE_VERB_RE);
  const readdPositions = verbStartPositions(trimmed, READD_VERB_RE);
  // Nothing to attribute without at least one removal OR additive verb. Additive
  // verbs alone still matter: an explicit re-add ("lägg tillbaka Stripe") with no
  // removal verb must surface a `readdedCapabilities` signal so a durable removal
  // tombstone can be cleared downstream.
  if (removalPositions.length === 0 && additivePositions.length === 0) {
    return empty;
  }

  const removedCapabilities: string[] = [];
  const readdedCapabilities: string[] = [];
  const matchedKeywords: string[] = [];
  for (const entry of REMOVAL_CAPABILITY_TERMS) {
    let removalMatched = false;
    let additiveMatched = false;
    let readdMatched = false;
    const entryKeywords: string[] = [];
    for (const pattern of entry.patterns) {
      const globalPattern = new RegExp(
        pattern.source,
        pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`,
      );
      for (const m of trimmed.matchAll(globalPattern)) {
        const matchedText = m[0];
        if (typeof matchedText !== "string" || matchedText.length === 0) continue;
        const index = m.index ?? 0;
        if (
          entry.vetoes?.some((veto) => veto.test(clauseAt(trimmed, index)))
        ) {
          continue;
        }
        const endOfMatch = index + matchedText.length;
        const isControlEdit = entry.rejectCopyTarget
          ? UI_CONTROL_COMPOUND_RE.test(matchedText) ||
            UI_CONTROL_SUFFIX_RE.test(trimmed.slice(endOfMatch)) ||
            UI_CONTROL_PREFIX_RE.test(trimmed.slice(0, index))
          : INTEGRATION_UI_CONTROL_RE.test(trimmed.slice(index, endOfMatch + 16));
        if (isControlEdit) continue;
        const removalVerb = nearestPreceding(removalPositions, index);
        const additiveVerb = nearestPreceding(additivePositions, index);
        if (
          additiveVerb !== null &&
          (removalVerb === null || additiveVerb > removalVerb)
        ) {
          additiveMatched = true;
          // Re-add is a STRICTER claim than additive-veto: the governing verb
          // must be an unambiguous restore verb ("lägg tillbaka", "restore",
          // "återaktivera" — READD_VERB_RE) in a non-negated clause. Generic
          // additive language ("add/lägg till/använd ... [igen/again]") is
          // routine branding/layout phrasing and must NEVER clear a durable
          // removal tombstone (2× Bugbot HIGH on #497) — it only vetoes a
          // false removal via additiveMatched above.
          const readdVerb = nearestPreceding(readdPositions, index);
          if (
            readdVerb !== null &&
            readdVerb === additiveVerb &&
            !NEGATION_RE.test(clauseAt(trimmed, index))
          ) {
            readdMatched = true;
          }
          continue;
        }
        if (removalVerb === null) continue;
        if (entry.rejectCopyTarget && COPY_REMOVAL_TARGET_RE.test(trimmed.slice(removalVerb, index))) {
          continue;
        }
        removalMatched = true;
        entryKeywords.push(matchedText);
      }
    }
    if (removalMatched && !additiveMatched) {
      removedCapabilities.push(entry.capability);
      matchedKeywords.push(...entryKeywords);
    } else if (readdMatched) {
      // Explicit current-round re-activation ("lägg till/tillbaka Stripe",
      // "restore payments"). The only signal that clears a durable removal
      // tombstone downstream (mergePersistedOrchestrationSnapshots).
      readdedCapabilities.push(entry.capability);
    }
  }

  return {
    removedCapabilities: uniquePreservingOrder(removedCapabilities),
    readdedCapabilities: uniquePreservingOrder(readdedCapabilities),
    matchedKeywords: uniquePreservingOrder(matchedKeywords),
  };
}
