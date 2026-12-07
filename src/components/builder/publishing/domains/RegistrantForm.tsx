"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Lock } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import {
  CENTENARIAN_ID_ERROR,
  EMPTY_REGISTRANT_DRAFT,
  normalizeRegistrantDraft,
  normalizeSwedishIdNumber,
  registrantFieldErrors,
  type Registrant,
  type RegistrantDraft,
} from "@/lib/domains/registrant";

type Field = keyof RegistrantDraft;
type HolderKind = "company" | "person";

const FIELD_ORDER: readonly Field[] = [
  "company",
  "orgno",
  "firstname",
  "lastname",
  "street",
  "zip",
  "city",
  "email",
  "phone",
];

const AUTOCOMPLETE: Record<Field, string> = {
  company: "organization",
  orgno: "off",
  firstname: "given-name",
  lastname: "family-name",
  street: "street-address",
  zip: "postal-code",
  city: "address-level2",
  email: "email",
  phone: "tel",
};

function labelFor(field: Field, kind: HolderKind): string {
  switch (field) {
    case "company":
      return "Företagsnamn";
    case "orgno":
      return kind === "company" ? "Organisationsnummer" : "Personnummer";
    case "firstname":
      return kind === "company" ? "Kontaktpersonens förnamn" : "Förnamn";
    case "lastname":
      return "Efternamn";
    case "street":
      return "Gatuadress";
    case "zip":
      return "Postnummer";
    case "city":
      return "Ort";
    case "email":
      return "E-post";
    default:
      return "Telefon";
  }
}

const PLACEHOLDER: Partial<Record<Field, string>> = {
  orgno: "556677-8899",
  zip: "123 45",
  phone: "070-123 45 67",
};

// A private holder sees the personnummer format, not an organisation number.
// It is a format, not a real-looking number, and validation is unchanged.
const PERSON_ID_PLACEHOLDER = "ÅÅMMDD-XXXX";
const PERSON_ID_ERROR = "Skriv tio siffror, till exempel ÅÅMMDD-XXXX.";

function placeholderFor(field: Field, kind: HolderKind): string | undefined {
  return field === "orgno" && kind === "person" ? PERSON_ID_PLACEHOLDER : PLACEHOLDER[field];
}

/** Mobile touch height. Desktop keeps each control's own size. */
const TAP = "max-sm:h-11";

export function RegistrantForm({
  domain,
  price,
  renewal,
  busy,
  initial,
  submit,
}: {
  domain: string;
  price: number;
  renewal: number;
  busy: boolean;
  /** Details we already hold for the account and the site. May arrive after first render. */
  initial?: Partial<RegistrantDraft>;
  submit: (holder: Registrant) => void;
}) {
  const prefix = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState<HolderKind>("company");
  // One state object, so prefilling can respect what the customer has typed
  // in a single pure update.
  const [form, setForm] = useState<{
    draft: RegistrantDraft;
    edited: ReadonlySet<Field>;
    prefilled: boolean;
  }>({ draft: EMPTY_REGISTRANT_DRAFT, edited: new Set(), prefilled: false });
  const { draft, prefilled } = form;
  const [checked, setChecked] = useState<ReadonlySet<Field>>(new Set());
  const [terms, setTerms] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // Known details fill empty fields only. Anything the customer typed stays.
  // Applied while rendering, once per new `initial`, so the first paint of a
  // late prefill never shows empty fields in between.
  const [appliedInitial, setAppliedInitial] = useState<typeof initial>(undefined);
  if (initial !== appliedInitial) {
    setAppliedInitial(initial);
    let next = form.draft;
    for (const field of FIELD_ORDER) {
      // A known number is the site's organisation number, never a private holder's personnummer.
      if (field === "orgno" && kind === "person") continue;
      const known = initial?.[field]?.trim();
      if (known && !form.draft[field] && !form.edited.has(field)) {
        next = { ...next, [field]: known };
      }
    }
    if (next !== form.draft) {
      setForm({ ...form, draft: normalizeRegistrantDraft(next), prefilled: true });
    }
  }

  const visible = FIELD_ORDER.filter((field) => kind === "company" || field !== "company");
  const errors: Partial<Record<Field, string>> = { ...registrantFieldErrors(draft) };
  if (kind === "company" && !draft.company.trim()) errors.company = "Fyll i företagets namn.";
  if (kind === "person") delete errors.company;
  // Same rule as for an organisation number; only the example changes.
  if (kind === "person" && errors.orgno && errors.orgno !== CENTENARIAN_ID_ERROR) errors.orgno = PERSON_ID_ERROR;
  const shown = (field: Field) => (submitted || checked.has(field) ? errors[field] : undefined);

  // Privatperson empties a prefilled organisation number the customer has not
  // touched, and Företag brings it back.
  function chooseKind(option: HolderKind) {
    setKind(option);
    setForm((current) => {
      if (current.edited.has("orgno")) return current;
      const orgno = option === "company" ? normalizeSwedishIdNumber(initial?.orgno?.trim() ?? "") : "";
      return orgno === current.draft.orgno ? current : { ...current, draft: { ...current.draft, orgno } };
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    const firstInvalid = visible.find((field) => errors[field]);
    if (firstInvalid) {
      formRef.current?.querySelector<HTMLInputElement>(`input[name="${firstInvalid}"]`)?.focus();
      return;
    }
    if (!terms) return;
    const holder = normalizeRegistrantDraft(draft);
    submit({ ...holder, company: kind === "company" ? holder.company : "", acceptedTerms: true });
  }

  return (
    <form ref={formRef} className="space-y-4" onSubmit={onSubmit} noValidate>
      <dl className="bg-muted/40 grid grid-cols-2 gap-x-4 gap-y-1 rounded-md p-3 text-sm">
        <dt className="text-muted-foreground">Första året</dt>
        <dd className="text-right font-semibold">{price} kr</dd>
        <dt className="text-muted-foreground">Därefter</dt>
        <dd className="text-right">{renewal} kr per år</dd>
        <dd className="text-muted-foreground col-span-2 mt-1 text-xs">
          Du betalar bara första året nu. Inget dras automatiskt vid förnyelse.
        </dd>
      </dl>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Vem ska äga {domain}?</legend>
        <p className="text-muted-foreground text-xs">
          Ägaren registreras hos Internetstiftelsen. Sajtmaskin sköter bara tekniken.
        </p>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Typ av ägare">
          {(["company", "person"] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={kind === option}
              onClick={() => chooseKind(option)}
              className={`rounded-md border px-3 py-2 text-sm font-medium transition-colors max-sm:min-h-11 ${
                kind === option
                  ? "border-brand-teal bg-brand-teal/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {option === "company" ? "Företag" : "Privatperson"}
            </button>
          ))}
        </div>
        {prefilled && (
          <p className="text-muted-foreground text-xs" role="status">
            Vi har fyllt i det vi redan vet. Kontrollera att uppgifterna stämmer.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {visible.map((field) => {
            const error = shown(field);
            const wide = field === "company" || field === "street" || field === "email";
            return (
              <label
                key={field}
                htmlFor={prefix + field}
                className={`text-sm ${wide ? "sm:col-span-2" : ""}`}
              >
                <span className="mb-1 block font-medium">{labelFor(field, kind)}</span>
                <Input
                  id={prefix + field}
                  name={field}
                  value={draft[field]}
                  autoComplete={AUTOCOMPLETE[field]}
                  placeholder={placeholderFor(field, kind)}
                  className={TAP}
                  type={field === "email" ? "email" : field === "phone" ? "tel" : "text"}
                  inputMode={field === "zip" ? "numeric" : undefined}
                  maxLength={field === "email" ? 254 : 140}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? prefix + field + "-error" : undefined}
                  onChange={(event) => {
                    const value = event.target.value;
                    setForm((current) => ({
                      ...current,
                      draft: { ...current.draft, [field]: value },
                      edited: new Set(current.edited).add(field),
                    }));
                  }}
                  onBlur={() => {
                    setForm((current) => ({ ...current, draft: normalizeRegistrantDraft(current.draft) }));
                    if (draft[field].trim()) setChecked((current) => new Set(current).add(field));
                  }}
                />
                {error && (
                  <span id={prefix + field + "-error"} className="mt-1 block text-xs text-red-600 dark:text-red-400">
                    {error}
                  </span>
                )}
              </label>
            );
          })}
        </div>
      </fieldset>

      <label className="flex items-start gap-2 text-sm max-sm:min-h-11">
        <input
          type="checkbox"
          name="terms"
          className="mt-1 max-sm:mt-0 max-sm:size-5 max-sm:shrink-0"
          checked={terms}
          onChange={(event) => setTerms(event.target.checked)}
        />
        <span>
          Jag godkänner{" "}
          <a
            className="underline"
            href="https://www.loopia.se/avtalsvillkor/"
            target="_blank"
            rel="noreferrer"
          >
            Loopias villkor
          </a>{" "}
          och{" "}
          <a
            className="underline"
            href="https://internetstiftelsen.se/domaner/registrera-ett-domannamn/villkor-och-regler-for-se-och-nu-domaner/"
            target="_blank"
            rel="noreferrer"
          >
            registreringsvillkoren för .se
          </a>
          .
          {submitted && !terms && (
            <span className="mt-1 block text-xs text-red-600 dark:text-red-400" role="alert">
              Godkänn villkoren för att gå vidare.
            </span>
          )}
        </span>
      </label>

      <Button type="submit" disabled={busy} className={"w-full " + TAP}>
        {busy ? "Öppnar betalningen…" : "Till betalning · " + price + " kr"}
      </Button>
      <p className="text-muted-foreground flex items-center justify-center gap-1.5 text-xs">
        <Lock className="h-3 w-3" aria-hidden />
        Säker kortbetalning hos Stripe. Domänen registreras när betalningen är klar.
      </p>
    </form>
  );
}
