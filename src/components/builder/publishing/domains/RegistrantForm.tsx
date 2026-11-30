"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useId, type FormEvent } from "react";
import type { Registrant } from "@/lib/domains/registrant";

const fields = [
  ["firstname", "Förnamn", "given-name"],
  ["lastname", "Efternamn", "family-name"],
  ["company", "Företag (valfritt)", "organization"],
  ["orgno", "Person- eller organisationsnummer (ÅÅMMDD-NNNN eller XXXXXX-XXXX)", "off"],
  ["street", "Gatuadress", "street-address"],
  ["zip", "Postnummer", "postal-code"],
  ["city", "Ort i Sverige", "address-level2"],
  ["phone", "Telefon, t.ex. 070-1234567", "tel"],
  ["email", "Innehavarens e-postadress", "email"],
] as const;

export function RegistrantForm({
  domain,
  price,
  renewal,
  busy,
  submit,
}: {
  domain: string;
  price: number;
  renewal: number;
  busy: boolean;
  submit: (holder: Registrant) => void;
}) {
  const prefix = useId();
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    if (values.get("terms") !== "on" || busy) return;
    const get = (name: string) => String(values.get(name) ?? "").trim();
    submit({
      firstname: get("firstname"),
      lastname: get("lastname"),
      company: get("company"),
      orgno: get("orgno"),
      street: get("street"),
      zip: get("zip"),
      city: get("city"),
      phone: get("phone"),
      email: get("email"),
      acceptedTerms: true,
    });
  }
  return (
    <form className="mt-3 space-y-3" onSubmit={onSubmit}>
      <p className="text-sm">
        Registrera {domain} i ditt eller företagets namn. Första året kostar {price} kr. Aktuellt
        förnyelsepris är {renewal} kr per år. Betalningen gäller första året.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {fields.map(([name, label, autoComplete]) => (
          <label key={name} htmlFor={prefix + name} className="text-sm">
            {label}
            <Input
              id={prefix + name}
              name={name}
              autoComplete={autoComplete}
              type={name === "email" ? "email" : name === "phone" ? "tel" : "text"}
              maxLength={name === "email" ? 254 : 140}
              required={name !== "company"}
              pattern={
                name === "orgno"
                  ? "[0-9]{6}-[0-9]{4}"
                  : name === "zip"
                    ? "[0-9]{3} ?[0-9]{2}"
                    : name === "phone"
                      ? "0[0-9]{1,3}-[0-9]{4,10}"
                      : undefined
              }
            />
          </label>
        ))}
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="terms" required />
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
        </span>
      </label>
      <Button type="submit" disabled={busy} className="w-full">
        {busy ? "Öppnar betalningen…" : "Till betalning · " + price + " kr"}
      </Button>
    </form>
  );
}
