"use client";

import { useState, type Dispatch, type InputHTMLAttributes, type SetStateAction } from "react";
import { Building2, Check, ExternalLink, Globe, Loader2, Phone, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { VoiceRecorder } from "@/components/forms/voice-recorder";
import { LocationPicker } from "@/components/modals/location-picker";
import { DayRow, MODE_HELP, type BusinessFactsForm } from "@/components/projects/BusinessFactsSection";
import { INDUSTRY_OPTIONS, INPUT_CLASS } from "@/components/modals/prompt-wizard/constants";
import type { ScrapedData } from "@/components/modals/prompt-wizard/types";
import {
  WIZARD_ADDRESS_FIELDS,
  type WizardBusinessFactsErrors,
  type WizardBusinessFactsField,
} from "@/components/modals/prompt-wizard/wizard-business-facts";
import {
  BUSINESS_WEEKDAYS,
  OPENING_HOURS_MODES,
  OPENING_HOURS_MODE_LABELS_SV,
  type OpeningHoursMode,
} from "@/lib/projects/business-facts-schema";

function FactInput({
  id,
  label,
  error,
  ...inputProps
}: { id: string; label: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <input
        id={id}
        {...inputProps}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={INPUT_CLASS}
      />
      {error && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * H15: optional Företagsuppgifter before the first build. Saved to the same
 * place as the project portal's Företagsuppgifter, so the first brief can use
 * them. A field's error shows once the customer has left it (address fields
 * as a group), so typing is not interrupted.
 */
function BusinessFactsFields({
  form,
  setForm,
  errors,
}: {
  form: BusinessFactsForm;
  setForm: Dispatch<SetStateAction<BusinessFactsForm>>;
  errors: WizardBusinessFactsErrors;
}) {
  const [touched, setTouched] = useState<ReadonlySet<WizardBusinessFactsField>>(() => new Set());
  const [showMore, setShowMore] = useState(
    () => Boolean(form.contact.street || form.contact.postalCode || form.contact.city) ||
      form.mode !== "unspecified",
  );
  const addressTouched = WIZARD_ADDRESS_FIELDS.some((field) => touched.has(field));
  const visibleError = (field: WizardBusinessFactsField) => {
    const shown =
      touched.has(field) ||
      ((WIZARD_ADDRESS_FIELDS as readonly WizardBusinessFactsField[]).includes(field) && addressTouched);
    return shown ? errors[field] : undefined;
  };
  const touch = (field: WizardBusinessFactsField) =>
    setTouched((current) => (current.has(field) ? current : new Set(current).add(field)));
  const contactInput = (field: Exclude<WizardBusinessFactsField, "hours">) => ({
    value: form.contact[field],
    onChange: (event: { target: { value: string } }) =>
      setForm((current) => ({
        ...current,
        contact: { ...current.contact, [field]: event.target.value },
      })),
    onBlur: () => touch(field),
    error: visibleError(field),
  });

  return (
    <fieldset className="space-y-3 rounded-xl border border-border/30 bg-card/30 p-4">
      <legend className="flex items-center gap-2 px-1 text-sm font-medium text-foreground">
        <Phone className="h-4 w-4 text-primary" />
        Kontaktuppgifter på sajten{" "}
        <span className="font-normal text-muted-foreground">(valfritt)</span>
      </legend>
      <p className="text-xs text-muted-foreground">
        Det du fyller i visas på sajten precis som du skriver det. Det du lämnar tomt hittar vi
        inte på. Du kan ändra uppgifterna senare under Företagsuppgifter i projektet.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <FactInput
          id="wizard-business-phone"
          label="Telefon"
          inputMode="tel"
          autoComplete="tel"
          placeholder="08-123 45 67"
          {...contactInput("phone")}
        />
        <FactInput
          id="wizard-business-email"
          label="E-post"
          type="email"
          autoComplete="email"
          placeholder="info@foretaget.se"
          {...contactInput("email")}
        />
      </div>

      {showMore ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <FactInput
              id="wizard-business-street"
              label="Gatuadress"
              autoComplete="street-address"
              placeholder="Storgatan 1"
              {...contactInput("street")}
            />
            <FactInput
              id="wizard-business-postal"
              label="Postnummer"
              inputMode="numeric"
              autoComplete="postal-code"
              placeholder="123 45"
              {...contactInput("postalCode")}
            />
            <FactInput
              id="wizard-business-city"
              label="Ort"
              autoComplete="address-level2"
              placeholder="Staden"
              {...contactInput("city")}
            />
          </div>
          <div className="space-y-2">
            <label
              htmlFor="wizard-business-hours-mode"
              className="text-xs font-medium text-muted-foreground"
            >
              Öppettider
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <NativeSelect
                id="wizard-business-hours-mode"
                value={form.mode}
                onChange={(event) =>
                  setForm((current) => ({ ...current, mode: event.target.value as OpeningHoursMode }))
                }
              >
                {OPENING_HOURS_MODES.map((mode) => (
                  <NativeSelectOption key={mode} value={mode}>
                    {OPENING_HOURS_MODE_LABELS_SV[mode]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">{MODE_HELP[form.mode]}</p>
            </div>
            {form.mode === "regular" && (
              <div className="space-y-2 rounded-xl border border-border/30 p-3">
                {BUSINESS_WEEKDAYS.map((day) => (
                  <DayRow
                    key={day}
                    day={day}
                    value={form.week[day]}
                    onChange={(next) =>
                      setForm((current) => ({ ...current, week: { ...current.week, [day]: next } }))
                    }
                  />
                ))}
              </div>
            )}
            {errors.hours && <p className="text-xs text-destructive">{errors.hours}</p>}
          </div>
        </>
      ) : (
        <button
          type="button"
          onClick={() => setShowMore(true)}
          className="text-xs font-medium text-primary hover:underline"
        >
          Lägg till adress och öppettider
        </button>
      )}
    </fieldset>
  );
}

/** STEP 1: About You (moved verbatim from the prompt-wizard-modal-v2 monolith). */
export function StepAbout({
  companyName,
  setCompanyName,
  industry,
  handleIndustryChange,
  location,
  locationLat,
  locationLng,
  setLocation,
  setLocationLat,
  setLocationLng,
  existingWebsite,
  setExistingWebsite,
  handleScrapeWebsite,
  isScraping,
  scrapedData,
  businessFacts,
  setBusinessFacts,
  businessFactsErrors,
}: {
  companyName: string;
  setCompanyName: Dispatch<SetStateAction<string>>;
  industry: string;
  handleIndustryChange: (newIndustry: string) => void;
  location: string;
  locationLat: number | undefined;
  locationLng: number | undefined;
  setLocation: Dispatch<SetStateAction<string>>;
  setLocationLat: Dispatch<SetStateAction<number | undefined>>;
  setLocationLng: Dispatch<SetStateAction<number | undefined>>;
  existingWebsite: string;
  setExistingWebsite: Dispatch<SetStateAction<string>>;
  handleScrapeWebsite: (url: string) => void;
  isScraping: boolean;
  scrapedData: ScrapedData | null;
  businessFacts: BusinessFactsForm;
  setBusinessFacts: Dispatch<SetStateAction<BusinessFactsForm>>;
  businessFactsErrors: WizardBusinessFactsErrors;
}) {
  return (
    <div className="space-y-6">
      {/* Company Name */}
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Building2 className="h-4 w-4 text-primary" />
          Företagsnamn *
        </label>
        <input
          data-openclaw-text-target="wizard.about.company_name"
          data-openclaw-text-label="Wizard: företagsnamn"
          type="text"
          value={companyName}
          onChange={(e) => setCompanyName(e.target.value)}
          placeholder="Ditt företag eller projekt..."
          className={INPUT_CLASS}
          autoFocus
        />
      </div>

      {/* Industry Grid */}
      <div className="space-y-2">
        <label className="text-sm font-medium text-foreground">Bransch *</label>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {INDUSTRY_OPTIONS.map((option) => (
            <button
              key={option.id}
              onClick={() => handleIndustryChange(option.id)}
              className={`flex flex-col items-center gap-1 rounded-xl border p-3 transition-all ${
                industry === option.id
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border/30 bg-card/50 text-muted-foreground hover:border-primary/30 hover:text-foreground hover:bg-card/80"
              }`}
            >
              <option.icon className="h-5 w-5" />
              <span className="text-center text-xs">{option.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Location */}
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Globe className="h-4 w-4 text-primary" />
          Plats <span className="font-normal text-muted-foreground">(valfritt)</span>
        </label>
        <LocationPicker
          value={location}
          lat={locationLat}
          lng={locationLng}
          onLocationChange={(name, lat, lng) => {
            setLocation(name);
            setLocationLat(lat || undefined);
            setLocationLng(lng || undefined);
          }}
          inputClassName={INPUT_CLASS}
        />
      </div>

      <BusinessFactsFields
        form={businessFacts}
        setForm={setBusinessFacts}
        errors={businessFactsErrors}
      />

      {/* Existing Website with Scraper */}
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm font-medium text-foreground">
          <ExternalLink className="h-4 w-4 text-primary" />
          Befintlig hemsida?{" "}
          <span className="font-normal text-muted-foreground">(valfritt - vi analyserar den)</span>
        </label>
        <div className="flex gap-2">
          <input
            data-openclaw-text-target="wizard.about.existing_website"
            data-openclaw-text-label="Wizard: befintlig hemsida"
            type="text"
            inputMode="url"
            autoCapitalize="none"
            value={existingWebsite}
            onChange={(e) => setExistingWebsite(e.target.value)}
            placeholder="dinhemsida.se"
            className={INPUT_CLASS + " flex-1"}
          />
          {existingWebsite && (
            <Button
              onClick={() => handleScrapeWebsite(existingWebsite)}
              disabled={isScraping}
              variant="outline"
              size="sm"
              className="shrink-0 gap-1"
            >
              {isScraping ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Zap className="h-4 w-4" />
              )}
              Analysera
            </Button>
          )}
        </div>

        {/* Background analysis indicator */}
        {isScraping && !scrapedData && (
          <div className="flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2">
            <Loader2 className="h-4 w-4 animate-spin text-primary/60" />
            <div className="flex-1">
              <p className="text-xs font-medium text-primary">Analyserar i bakgrunden...</p>
              <p className="text-[10px] text-muted-foreground">Du kan fortsätta till nästa steg medan vi jobbar</p>
            </div>
          </div>
        )}

        {/* Scraped data card */}
        {scrapedData && (
          <div className="animate-in fade-in slide-in-from-bottom-2 rounded-xl border border-primary/20 bg-primary/5 p-3 space-y-2 duration-300">
            <div className="flex items-center gap-2 text-xs font-medium text-primary">
              <Check className="h-3.5 w-3.5" />
              Vi hittade din sida
            </div>
            {scrapedData.title && (
              <p className="text-sm text-foreground">{scrapedData.title}</p>
            )}
            {scrapedData.description && (
              <p className="text-xs text-muted-foreground line-clamp-2">{scrapedData.description}</p>
            )}
            <div className="flex gap-3 text-xs text-muted-foreground">
              {scrapedData.wordCount != null && <span>{scrapedData.wordCount} ord</span>}
              {(scrapedData.headings?.length ?? 0) > 0 && (
                <span>{scrapedData.headings!.length} sektioner</span>
              )}
              {scrapedData.hasImages && <span>Har bilder</span>}
            </div>
          </div>
        )}
      </div>

      {/* Voice input */}
      <div className="flex items-center gap-3">
        <VoiceRecorder
          compact
          onTranscript={(text) =>
            setCompanyName((prev) => (prev ? `${prev} ${text}` : text))
          }
        />
        <span className="text-xs text-muted-foreground">Eller berätta med rösten</span>
      </div>
    </div>
  );
}
