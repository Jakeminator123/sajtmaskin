/**
 * Optional Företagsuppgifter in the wizard's first step (H15).
 *
 * The form shape and its wire mapping are the portal's (`BusinessFactsSection`),
 * and validation is the shared `businessFactsInputSchema`, so the wizard and
 * the portal can never disagree about what a valid fact is. Nothing filled in
 * means no facts at all: the fields are optional and never block the wizard.
 */
import {
  businessFactsInputSchema,
  hasBusinessFacts,
  WEEKDAY_LABELS_SV,
  type BusinessFactsInput,
  type BusinessWeekday,
} from "@/lib/projects/business-facts-schema";
import { toForm, toInput, type BusinessFactsForm } from "@/components/projects/BusinessFactsSection";

export type WizardBusinessFactsField = "phone" | "email" | "street" | "postalCode" | "city" | "hours";
export type WizardBusinessFactsErrors = Partial<Record<WizardBusinessFactsField, string>>;

export const WIZARD_ADDRESS_FIELDS = ["street", "postalCode", "city"] as const;

export type WizardBusinessFactsCheck = {
  /** Validated facts, or `null` when the customer filled in nothing (or something is invalid). */
  facts: BusinessFactsInput | null;
  errors: WizardBusinessFactsErrors;
};

export function emptyWizardBusinessFacts(): BusinessFactsForm {
  return toForm(null);
}

/** The schema's own messages are Swedish except for these two `min(1)` rules. */
const ADDRESS_PART_MESSAGES: Partial<Record<WizardBusinessFactsField, string>> = {
  street: "Skriv gatuadressen, eller töm adressfälten.",
  city: "Skriv orten, eller töm adressfälten.",
};

function fieldOf(path: readonly PropertyKey[]): WizardBusinessFactsField | null {
  if (path[0] === "hours") return "hours";
  if (path[0] !== "contact") return null;
  if (path[1] === "phone" || path[1] === "email") return path[1];
  if (path[1] === "address") {
    const part = path[2];
    if (part === "street" || part === "postalCode" || part === "city") return part;
  }
  return null;
}

function hoursMessage(path: readonly PropertyKey[], message: string): string {
  const day = path[1] === "week" ? (path[2] as BusinessWeekday | undefined) : undefined;
  const label = day ? WEEKDAY_LABELS_SV[day] : undefined;
  return label ? `${label}: ${message}` : message;
}

export function checkWizardBusinessFacts(form: BusinessFactsForm): WizardBusinessFactsCheck {
  const input = toInput(form);
  if (!hasBusinessFacts({ ...input, lastSetAt: null })) return { facts: null, errors: {} };
  const parsed = businessFactsInputSchema.safeParse(input);
  if (parsed.success) return { facts: parsed.data, errors: {} };
  const errors: WizardBusinessFactsErrors = {};
  for (const issue of parsed.error.issues) {
    const field = fieldOf(issue.path);
    if (!field || errors[field]) continue;
    errors[field] =
      field === "hours"
        ? hoursMessage(issue.path, issue.message)
        : (ADDRESS_PART_MESSAGES[field] ?? issue.message);
  }
  return { facts: null, errors };
}

export function hasWizardBusinessFactsErrors(check: WizardBusinessFactsCheck): boolean {
  return Object.keys(check.errors).length > 0;
}
