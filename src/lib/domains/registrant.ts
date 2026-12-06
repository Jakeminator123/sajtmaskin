import { z } from "zod/v4";

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u);

// The Swedish pilot accepts Swedish holder details in Loopia's documented format.
export const registrantSchema = z.object({
  firstname: text(80),
  lastname: text(80),
  company: z
    .string()
    .trim()
    .max(120)
    .regex(/^[^\p{Cc}]*$/u),
  orgno: z
    .string()
    .trim()
    .regex(/^\d{6}-\d{4}$/),
  street: text(140),
  zip: z
    .string()
    .trim()
    .regex(/^\d{3} ?\d{2}$/),
  city: text(80),
  email: z.email().max(254),
  phone: z
    .string()
    .trim()
    .regex(/^0\d{1,3}-\d{4,10}$/),
  acceptedTerms: z.literal(true),
});

export type Registrant = z.infer<typeof registrantSchema>;

/** The text fields of the holder form, before the terms checkbox. */
export type RegistrantDraft = Record<Exclude<keyof Registrant, "acceptedTerms">, string>;

export const EMPTY_REGISTRANT_DRAFT: RegistrantDraft = {
  firstname: "",
  lastname: "",
  company: "",
  orgno: "",
  street: "",
  zip: "",
  city: "",
  email: "",
  phone: "",
};

// Swedish area codes with three digits. `07x` is mobile, `08` is Stockholm and
// every other geographic code has four digits.
const THREE_DIGIT_AREA_CODES = new Set([
  "010", "011", "013", "016", "018", "019", "020", "021", "023", "026", "031", "033",
  "035", "036", "040", "042", "044", "046", "054", "060", "063", "090",
]);

/** `+46 70 123 45 67`, `0701234567` and `070-123 45 67` all become `070-1234567`. */
export function normalizeSwedishPhone(input: string): string {
  const compact = input.trim().replace(/[\s()./]/g, "");
  const national = compact.replace(/^(?:\+46|0046)0?/, "0");
  if (!/^0[\d-]+$/.test(national)) return input.trim();
  const typed = /^(0\d{1,3})-([\d-]+)$/.exec(national);
  if (typed) return typed[1] + "-" + typed[2].replaceAll("-", "");
  const digits = national.replaceAll("-", "");
  const areaLength =
    digits.startsWith("08") ? 2 : digits.startsWith("07") || THREE_DIGIT_AREA_CODES.has(digits.slice(0, 3)) ? 3 : 4;
  return digits.slice(0, areaLength) + "-" + digits.slice(areaLength);
}

/**
 * `5566778899`, `556677-8899` and `19800101-1234` all become `NNNNNN-NNNN`.
 * Loopia's ten-digit format keeps `-`, which is only right before the year the
 * holder turns 100 (then Skatteverket writes `+`). A `+`, or twelve digits for
 * someone that old, is left as typed for the schema to refuse: written with `-`
 * it would name a person born a century later.
 */
export function normalizeSwedishIdNumber(input: string, now = new Date()): string {
  const trimmed = input.trim();
  if (trimmed.includes("+")) return trimmed;
  const digits = trimmed.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits)) return trimmed;
  if (digits.length === 12) {
    const age = now.getFullYear() - Number(digits.slice(0, 4));
    return age >= 0 && age < 100 ? digits.slice(2, 8) + "-" + digits.slice(8) : trimmed;
  }
  return digits.length === 10 ? digits.slice(0, 6) + "-" + digits.slice(6) : trimmed;
}

/** A `+` number, or twelve digits from 1900 on, for a holder who has turned 100. */
function heldByCentenarian(input: string, now = new Date()): boolean {
  const compact = input.replace(/\s/g, "");
  if (/^(?:\d{2})?\d{6}\+\d{4}$/.test(compact)) return true;
  const twelve = /^((?:19|20)\d{2})\d{4}-?\d{4}$/.exec(compact);
  return twelve !== null && now.getFullYear() - Number(twelve[1]) >= 100;
}

/**
 * Accept the holder details the way people type them. The server schema stays
 * strict: this rewrites spacing and separators and drops the century digits of
 * a twelve-digit ID number, but never turns a `+` into `-`.
 */
export function normalizeRegistrantDraft(draft: RegistrantDraft): RegistrantDraft {
  const collapse = (value: string) => value.replace(/\s+/g, " ").trim();
  const zipDigits = draft.zip.replace(/\s+/g, "");
  return {
    firstname: collapse(draft.firstname),
    lastname: collapse(draft.lastname),
    company: collapse(draft.company),
    orgno: normalizeSwedishIdNumber(draft.orgno),
    street: collapse(draft.street),
    zip: /^\d{5}$/.test(zipDigits) ? zipDigits.slice(0, 3) + " " + zipDigits.slice(3) : draft.zip.trim(),
    city: collapse(draft.city),
    email: draft.email.trim().toLowerCase(),
    phone: normalizeSwedishPhone(draft.phone),
  };
}

const FIELD_ERRORS: Record<keyof RegistrantDraft, string> = {
  firstname: "Fyll i förnamn.",
  lastname: "Fyll i efternamn.",
  company: "Företagsnamnet är för långt eller innehåller ogiltiga tecken.",
  orgno: "Skriv tio siffror, till exempel 556677-8899.",
  street: "Fyll i gatuadress.",
  zip: "Postnummer har fem siffror.",
  city: "Fyll i ort.",
  email: "Kontrollera e-postadressen.",
  phone: "Skriv ett svenskt nummer, till exempel 070-123 45 67.",
};

export const CENTENARIAN_ID_ERROR =
  "Innehavaren har fyllt 100 år (numret skrivs med +), och det kan vi inte registrera här. Köp domänen hos en registrar i stället.";

/** One plain-Swedish message per field that the strict schema would refuse. */
export function registrantFieldErrors(
  draft: RegistrantDraft,
): Partial<Record<keyof RegistrantDraft, string>> {
  const parsed = registrantSchema.safeParse({ ...normalizeRegistrantDraft(draft), acceptedTerms: true });
  if (parsed.success) return {};
  const errors: Partial<Record<keyof RegistrantDraft, string>> = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (typeof field === "string" && Object.hasOwn(FIELD_ERRORS, field)) {
      errors[field as keyof RegistrantDraft] = FIELD_ERRORS[field as keyof RegistrantDraft];
    }
  }
  if (errors.orgno && heldByCentenarian(draft.orgno)) errors.orgno = CENTENARIAN_ID_ERROR;
  return errors;
}
