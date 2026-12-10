"use client";

import { useId, useState, type ReactNode } from "react";

import {
  openConsentSettings,
  saveConsent,
  useConsent,
  useConsentState,
  type ConsentCategory,
  type ConsentChoices,
} from "./cookie-consent-store";

interface CategoryText {
  id: ConsentCategory;
  title: string;
  description: string;
}

const DEFAULT_CATEGORIES: CategoryText[] = [
  {
    id: "analytics",
    title: "Statistik",
    description: "Hjälper oss att se hur webbplatsen används så att vi kan förbättra den.",
  },
  {
    id: "marketing",
    title: "Marknadsföring",
    description: "Används för inbäddat innehåll och annonser från andra tjänster.",
  },
];

interface CookieConsentProps {
  /** Link to the page that explains cookies and personal data, e.g. "/integritetspolicy". */
  policyHref?: string;
  /** Only list categories the site really uses. Defaults to statistics and marketing. */
  categories?: CategoryText[];
  className?: string;
}

const buttonClass =
  "inline-flex min-h-11 items-center justify-center rounded-md border border-border px-4 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Consent banner. Mount once in the root layout. Nothing is rendered on the
 * server or for a visitor who has already answered, so the page never shifts.
 */
export function CookieConsent({ policyHref, categories = DEFAULT_CATEGORIES, className }: CookieConsentProps) {
  const { open, choices } = useConsentState();
  if (!open) return null;
  // Remount per opening so the checkboxes start from the stored answer.
  return (
    <ConsentBanner
      key={JSON.stringify(choices)}
      stored={choices}
      policyHref={policyHref}
      categories={categories}
      className={className}
    />
  );
}

function ConsentBanner({
  stored,
  policyHref,
  categories,
  className,
}: Required<Pick<CookieConsentProps, "categories">> &
  Pick<CookieConsentProps, "policyHref" | "className"> & { stored: ConsentChoices }) {
  const headingId = useId();
  const [customizing, setCustomizing] = useState(false);
  const [draft, setDraft] = useState<ConsentChoices>(stored);

  const all = (value: boolean): Partial<ConsentChoices> =>
    Object.fromEntries(categories.map(({ id }) => [id, value]));

  return (
    <section
      aria-labelledby={headingId}
      className={[
        "fixed inset-x-0 bottom-0 z-50 border-t border-border bg-background p-4 text-foreground shadow-lg sm:inset-x-auto sm:bottom-4 sm:right-4 sm:max-w-md sm:rounded-xl sm:border",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <h2 id={headingId} className="text-base font-semibold">
        Vi använder cookies
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Nödvändiga cookies behövs för att webbplatsen ska fungera. Övriga används bara om du godkänner dem.
        {policyHref ? (
          <>
            {" "}
            <a href={policyHref} className="font-medium text-foreground underline underline-offset-4">
              Läs mer
            </a>
          </>
        ) : null}
      </p>

      {customizing ? (
        <fieldset className="mt-4 space-y-3">
          <legend className="sr-only">Välj vilka cookies du godkänner</legend>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked disabled className="mt-1 size-4" />
            <span>
              <span className="block font-medium">Nödvändiga</span>
              <span className="block text-muted-foreground">Krävs för att webbplatsen ska fungera. Kan inte väljas bort.</span>
            </span>
          </label>
          {categories.map(({ id, title, description }) => (
            <label key={id} className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={draft[id]}
                onChange={(event) => {
                  // Read the value now: the event target is gone when the updater runs.
                  const checked = event.currentTarget.checked;
                  setDraft((current) => ({ ...current, [id]: checked }));
                }}
                className="mt-1 size-4"
              />
              <span>
                <span className="block font-medium">{title}</span>
                <span className="block text-muted-foreground">{description}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}

      {/* Yes and no carry the same weight: same size, same style, one click each. */}
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <button type="button" onClick={() => saveConsent(all(false))} className={buttonClass}>
          Bara nödvändiga
        </button>
        <button type="button" onClick={() => saveConsent(all(true))} className={buttonClass}>
          Godkänn alla
        </button>
        {customizing ? (
          <button
            type="button"
            onClick={() => saveConsent(Object.fromEntries(categories.map(({ id }) => [id, draft[id]])))}
            className={`${buttonClass} sm:col-span-2`}
          >
            Spara mina val
          </button>
        ) : (
          <button type="button" onClick={() => setCustomizing(true)} className={`${buttonClass} sm:col-span-2`}>
            Anpassa
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * Renders its children only after the visitor has said yes to the category.
 *
 * Pass a client component (a file with "use client") as the child, never an
 * `<img>`, `<iframe>`, `<script>`, `<link>` or `next/image` written in a server
 * component: React sends a server component's images to the browser as preload
 * hints, so the browser fetches them before consent and this gate cannot stop it.
 */
export function ConsentGate({
  category,
  children,
  fallback = null,
}: {
  category: ConsentCategory;
  children: ReactNode;
  /** Shown instead while consent is missing, e.g. a note with a CookieSettingsButton. */
  fallback?: ReactNode;
}) {
  return <>{useConsent(category) ? children : fallback}</>;
}

/** Footer control that reopens the banner. Changing your mind must be as easy as answering. */
export function CookieSettingsButton({ className, children = "Cookieinställningar" }: { className?: string; children?: ReactNode }) {
  return (
    <button type="button" onClick={openConsentSettings} className={className ?? "text-sm underline underline-offset-4"}>
      {children}
    </button>
  );
}
