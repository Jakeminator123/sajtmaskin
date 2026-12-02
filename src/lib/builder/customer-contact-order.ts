export type CustomerContactRequirement = {
  address: string;
  source: string;
  requireMailto: boolean;
};

const EMAIL = /[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/gi;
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

export function emailLiterals(text: string): string[] {
  return literalAddresses(text).map((address) => address.toLowerCase());
}

/** Classify wording independently of the spelling of a contact address. */
export function withoutEmailLiterals(text: string): string {
  return text.replace(EMAIL, " ");
}

function explicitlyDisplaysContact(text: string): boolean {
  const wording = withoutEmailLiterals(text);
  return CONTACT_VIA.test(wording) || (DISPLAY.test(wording) && (CONTACT_VALUE.test(wording) || CLICKABLE.test(wording)));
}

/** Address requirements are grounded in the current customer order, including quoted intent evidence. */
export function readCustomerContactOrder(prompt: string, requestedQuotes: readonly string[] = []) {
  const order = prompt.normalize("NFC");
  const quotes = requestedQuotes.map((quote) => quote.normalize("NFC")).filter((quote) => quote && order.includes(quote));
  const required = new Map<string, CustomerContactRequirement>();
  const suppressed = new Set<string>();
  let suppressAll = false;
  const clauses = order.split(/[\n;!?]+|[.]\s+(?=\p{L})/u).flatMap((clause) => {
    const parts = clause.split(START_NEW_DIRECTIVE);
    const [prefix, directive] = parts;
    // A fronted place qualifier belongs to its directive after the comma:
    // "On the contact page, show the email address".
    if (directive && /^(?:på|i|on|at|in)\s+/i.test(prefix.trim()) &&
        !literalAddresses(prefix).length && !DISPLAY.test(prefix) && !REMOVE.test(prefix) && !REPLACE.test(prefix)) {
      return [prefix + ", " + directive, ...parts.slice(2)];
    }
    return parts;
  });

  for (const clause of clauses) {
    const wording = withoutEmailLiterals(clause);
    if (OTHER_ROLE.test(wording)) continue;
    const addresses = literalAddresses(clause);
    const isContact = CONTACT_VALUE.test(wording) || CONTACT_VIA.test(wording) || CLICKABLE.test(wording);

    const structuredOnly = STRUCTURED_ONLY.test(wording);
    if ((REMOVE.test(wording) || structuredOnly) && (isContact || addresses.length || (structuredOnly && required.size))) {
      if (!addresses.length) {
        suppressAll = true;
        required.clear();
      }
      for (const address of addresses.map((value) => value.toLowerCase())) {
        suppressed.add(address);
        required.delete(address);
      }
      continue;
    }

    let selected = addresses;
    if (REPLACE.test(wording) && isContact) {
      if (NEGATED_REPLACE.test(wording)) continue;
      // Only a stated destination is a replacement. A lone old value is not a request to show it.
      const replacement = Array.from(clause.matchAll(/\b(?:till|to|med|with)\s+/gi)).at(-1);
      const destinations = replacement ? literalAddresses(clause.slice(replacement.index + replacement[0].length)) : [];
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
      const upcoming = new Set(selected.map((value) => value.toLowerCase()));
      for (const previous of addresses.map((value) => value.toLowerCase())) {
        if (upcoming.has(previous)) continue;
        suppressed.add(previous);
        required.delete(previous);
      }
    } else if (!explicitlyDisplaysContact(clause)) {
      selected = quotes.filter((quote) => clause.includes(quote) && explicitlyDisplaysContact(quote)).flatMap(literalAddresses);
    }

    for (const address of selected) {
      const key = address.toLowerCase();
      suppressed.delete(key);
      required.set(key, { address, source: clause, requireMailto: CONTACT_VIA.test(wording) || CLICKABLE.test(wording) });
    }
  }

  return {
    visible: Array.from(required.values()),
    suppresses(address: string) {
      const key = address.toLowerCase();
      return !required.has(key) && (suppressAll || suppressed.has(key));
    },
  };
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
