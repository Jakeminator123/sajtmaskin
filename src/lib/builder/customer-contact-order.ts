export type CustomerContactRequirement = {
  address: string;
  source: string;
  requireMailto: boolean;
};

const EMAIL = /[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/gi;
const PHONE = /(?<![\p{L}\d+])(?:\+\d|\(?\d)[\d(). \t\u00a0\u202f-]{5,30}\d(?![\p{L}\d@])/gu;
const PHONE_FIELD = String.raw`(?<![\p{L}\d])(?:(?:kontakt)?telefon(?:nummer|numret|en)?|mobil(?:nummer|numret)?|tel|telephone(?: number)?|phone(?: number)?)(?![\p{L}\d])`;
const DIAL_INSTRUCTION = String.raw`(?<![\p{L}\d])(?:ring(?:a)?\s+(?:oss|mig)\s+på|call\s+(?:us|me)\s+at|tel:)`;
const PHONE_VALUE = new RegExp(PHONE_FIELD, "iu");
const PHONE_VIA = new RegExp(DIAL_INSTRUCTION, "iu");
const PHONE_LABEL = new RegExp(`(?:${PHONE_FIELD}|${DIAL_INSTRUCTION})` + String.raw`\.?\s*(?:(?:är|is)\s+)?[:–-]?\s*["'“]?\s*$`, "iu");
const PHONE_ROLE_AFTER = new RegExp(
  String.raw`^["'”]?\s+(?:som|as)\s+(?:(?:ett?|vårt|mitt|ert|sajtens|a|an|the|our)\s+)?(?:(?:klickbar[at]?|publik[at]?|synlig[at]?|ny(?:tt|a)?|clickable|public|visible|new)\s+)*` +
  PHONE_FIELD,
  "iu",
);
const PHONE_DIRECTIVE = /(?<![\p{L}\d])(?:använd|ange|sätt|behåll|use|set|keep)\b/iu;
const NEGATED_PHONE_DISPLAY = /(?<![\p{L}\d])(?:lägg\s+inte\s+till|(?:länka|publicera|använd|ange|sätt|behåll)\s+inte|(?:do not|don['’]t)\s+(?:add|display|include|link|use|set|keep)|(?:ingen|inget|utan|no|without)\s+(?:telefon(?:nummer)?|phone(?: number)?))\b/iu;
const CONTACT_VALUE = /kontakt(?:mejl|mail|adress)|e-?post(?:adress)?|mejl(?:adress|en)?|mail(?:adress|en)?|\bemail(?: address)?\b|contact (?:email|address)/i;
const CONTACT_VIA = /\b(?:kontakt via|kontakt(?:a)? oss (?:via|på)|contact (?:us )?(?:via|at|by email))\b/i;
const DISPLAY = /(?<![\p{L}\d])(?:visa|skriv ut|publicera|länka|lägg till|render|display|show|list|include|make visible)\b/iu;
const CLICKABLE = /klickbar|clickable|mailto:|länka|link to/i;
const REPLACE = /(?<![\p{L}\d])(?:byt|ersätt|ändra|replace|change|update)\b/iu;
const NEGATED_REPLACE = /(?<![\p{L}\d])(?:(?:byt|ersätt|ändra)\s+(?:inte|aldrig)|(?:do not|don['’]t|never)\s+(?:replace|change|update))(?![\p{L}\d])/iu;
const OLD_CONTACT_VALUE = /(?<![\p{L}\d])(?:från|from|gammal|gamla|tidigare|nuvarande|befintlig(?:a|t)?|old|previous|current|existing)(?![\p{L}\d])/iu;
const DISCARDED_CONTACT_VALUE = /(?<![\p{L}\d])(?:fel\s+adress|(?:felaktig|ogiltig|kasserad)(?:a|e)?|wrong|invalid|obsolete|discarded)(?![\p{L}\d])/iu;
const CONTACT_DESTINATION_COLON = /:\s*(?:mailto:\s*)?["'“”<]?\s*$/iu;
const CONTACT_DESTINATION_END = /^\s*["'”>]?\s*\.?\s*$/u;
const REMOVE = /(?<![\p{L}\d])(?:ta bort|dölj|sluta visa|visa inte|utelämna|remove|delete|hide|omit|do not show|don['’]t show|no visible)\b/iu;
const STRUCTURED_ONLY = /(?:\b(?:bara|endast|enbart|only|exclusively)\b[^!?;\n]{0,90}\b(?:json[- ]?ld|structured data)\b|\b(?:json[- ]?ld|structured data)\b[^!?;\n]{0,35}\b(?:only|endast|enbart)\b)/i;
const OTHER_ROLE = /referens(?:sajt|text|material)?|\breference\b|\bexample snippet\b|\b(?:avsändar|sender|reply-to|admin(?:istratörs)?notis|internal notification|api[- ]?key|env(?: var|[- ]?nyckel))\b/i;
const START_NEW_DIRECTIVE = /(?:,\s*|\s+(?:och|men|and|but)\s+)(?=(?:(?:och|men|and|but)\s+)?(?:visa|ta bort|dölj|byt|ersätt|behåll|show|remove|hide|replace|keep|send|skicka)\b)/iu;

function literalAddresses(text: string): string[] {
  return Array.from(new Set(Array.from(text.matchAll(EMAIL), ([address]) => address)));
}

export function normalizeTelephone(value: string): string {
  return value.replace(/[(). \t\u00a0\u202f-]/g, "");
}

export function phoneLiterals(text: string): string[] {
  return Array.from(new Set(Array.from(withoutEmailLiterals(text).matchAll(PHONE), ([value]) => value)
    .filter((value) => /^\+?\d{7,15}$/.test(normalizeTelephone(value)))));
}

export function emailLiterals(text: string): string[] {
  return literalAddresses(text).map((address) => address.toLowerCase());
}

/** Classify wording independently of the spelling of a contact address. */
export function withoutEmailLiterals(text: string): string {
  return text.replace(EMAIL, " ");
}

function explicitlyDisplaysEmail(text: string): boolean {
  const wording = withoutEmailLiterals(text);
  return CONTACT_VIA.test(wording) || (DISPLAY.test(wording) && (CONTACT_VALUE.test(wording) || CLICKABLE.test(wording)));
}

function labeledPhones(text: string, values: readonly string[]): string[] {
  return values.filter((value) => {
    const start = text.indexOf(value);
    return PHONE_LABEL.test(text.slice(0, start)) ||
      PHONE_ROLE_AFTER.test(text.slice(start + value.length));
  });
}

function phoneReplacementDestinations(clause: string, replacements: RegExpExecArray[]): string[] {
  for (const replacement of replacements.toReversed()) {
    const tail = clause.slice(replacement.index + replacement[0].length);
    const phones = phoneLiterals(tail);
    const labeled = labeledPhones(tail, phones);
    if (labeled.length) return labeled;
    const [phone] = phones;
    if (phones.length === 1 && tail.replace(/^["'“]\s*/u, "").startsWith(phone)
        && PHONE_VALUE.test(clause.slice(0, replacement.index))) return phones;
  }
  return [];
}

function contactClauses(order: string, literals: (text: string) => string[]) {
  return order.split(/[\n;!?]+|[.]\s+(?=\p{L})/u).flatMap((clause) => {
    const parts = clause.split(START_NEW_DIRECTIVE);
    const [prefix, directive] = parts;
    // A fronted place qualifier belongs to its directive after the comma.
    if (directive && /^(?:på|i|on|at|in)\s+/i.test(prefix.trim()) &&
        !literals(prefix).length &&
        !DISPLAY.test(prefix) && !REMOVE.test(prefix) && !REPLACE.test(prefix)) {
      return [prefix + ", " + directive, ...parts.slice(2)];
    }
    return parts;
  });
}

function readContactOrder(prompt: string, requestedQuotes: readonly string[], kind: "email" | "phone") {
  const isPhone = kind === "phone";
  const literals = isPhone ? phoneLiterals : literalAddresses;
  const keyOf = isPhone ? normalizeTelephone : (value: string) => value.toLowerCase();
  const order = prompt.normalize("NFC");
  const quotes = requestedQuotes.map((quote) => quote.normalize("NFC")).filter((quote) => quote && order.includes(quote));
  const required = new Map<string, { value: string; source: string; requireLink: boolean }>();
  const suppressed = new Set<string>();
  let suppressAll = false;

  for (const clause of contactClauses(order, literals)) {
    const wording = withoutEmailLiterals(clause);
    if (OTHER_ROLE.test(wording)) continue;
    const addresses = literals(clause);
    const isContact = isPhone
      ? PHONE_VALUE.test(wording) || PHONE_VIA.test(wording)
      : CONTACT_VALUE.test(wording) || CONTACT_VIA.test(wording) || CLICKABLE.test(wording);

    const structuredOnly = STRUCTURED_ONLY.test(wording);
    const removal = REMOVE.test(wording) || (isPhone && NEGATED_PHONE_DISPLAY.test(wording));
    if ((removal || structuredOnly) && (isContact || addresses.length || (structuredOnly && required.size))) {
      if (isPhone && !isContact && !structuredOnly && !addresses.some((value) => required.has(keyOf(value)))) continue;
      if (!addresses.length) {
        suppressAll = true;
        required.clear();
      }
      for (const address of addresses.map(keyOf)) {
        suppressed.add(address);
        required.delete(address);
      }
      continue;
    }

    let selected = addresses;
    if (REPLACE.test(wording) && isContact) {
      if (NEGATED_REPLACE.test(wording)) continue;
      // Only a stated destination is a replacement. A lone old value is not a request to show it.
      const replacements = [...clause.matchAll(/\b(?:till|to|med|with)\s+/gi)];
      const replacement = replacements.at(-1);
      const destinations = isPhone
        ? phoneReplacementDestinations(clause, replacements)
        : replacement ? literals(clause.slice(replacement.index + replacement[0].length)) : [];
      // A phone replacement with more than one stated destination is ambiguous.
      if (isPhone && destinations.length > 1) continue;
      if (destinations.length) {
        selected = destinations;
      } else {
        const [address] = addresses;
        if (addresses.length !== 1 || !address) continue;
        const prefix = clause.slice(0, clause.indexOf(address));
        const suffix = clause.slice(prefix.length + address.length);
        // A colon assigns a literal field value. Prose after it may describe an old address.
        if (!CONTACT_DESTINATION_COLON.test(prefix) || !CONTACT_DESTINATION_END.test(suffix) ||
            OLD_CONTACT_VALUE.test(prefix) || DISCARDED_CONTACT_VALUE.test(prefix)) continue;
      }
      const upcoming = new Set(selected.map(keyOf));
      for (const previous of addresses.map(keyOf)) {
        if (upcoming.has(previous)) continue;
        suppressed.add(previous);
        required.delete(previous);
      }
    } else if (isPhone) {
      const display = DISPLAY.test(wording) || PHONE_DIRECTIVE.test(wording) || PHONE_VIA.test(wording);
      if (!display || !isContact || DISCARDED_CONTACT_VALUE.test(wording)) continue;
      selected = labeledPhones(clause, addresses);
    } else if (!explicitlyDisplaysEmail(clause)) {
      selected = quotes.filter((quote) => clause.includes(quote) && explicitlyDisplaysEmail(quote)).flatMap(literalAddresses);
    }

    for (const address of selected) {
      const key = keyOf(address);
      suppressed.delete(key);
      required.set(key, { value: address, source: clause, requireLink: CONTACT_VIA.test(wording) || CLICKABLE.test(wording) });
    }
  }

  return {
    visible: Array.from(required.values()),
    suppresses(address: string) {
      const key = keyOf(address);
      return !required.has(key) && (suppressAll || suppressed.has(key));
    },
  };
}

/** Address requirements are grounded in the current customer order, including quoted intent evidence. */
export function readCustomerContactOrder(prompt: string, requestedQuotes: readonly string[] = []) {
  const { visible, suppresses } = readContactOrder(prompt, requestedQuotes, "email");
  return {
    visible: visible.map(({ value, source, requireLink }): CustomerContactRequirement =>
      ({ address: value, source, requireMailto: requireLink })),
    suppresses,
  };
}

/** Protect only phone numbers explicitly ordered as public contact details. */
export function orderedPhoneLiterals(prompt: string): string[] {
  return readContactOrder(prompt, [], "phone").visible.map(({ value }) => value);
}

export function formatCustomerContactOrderForPrompt(prompt: string, requestedQuotes: readonly string[] = []): string | undefined {
  const { visible } = readCustomerContactOrder(prompt, requestedQuotes);
  if (!visible.length) return undefined;
  return [
    "## Explicit customer contact address",
    ...visible.map(({ address, requireMailto }) =>
      "- Show " + JSON.stringify(address) + " as visible, readable text in the requested public contact area. " +
      (requireMailto ? "Make the visible address a mailto link to that exact address. " : "") +
      "Render this exact value in the normal visitor view, including the preview. Structured data, source comments and links or text hidden behind missing configuration do not satisfy the visible requirement."),
  ].join("\n");
}
