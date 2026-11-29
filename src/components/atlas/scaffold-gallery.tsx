import type { InitSheet } from "../../lib/atlas/init-sheet";

import { ColorChips, ReviewNote, StarterFacts, VariantSample } from "./scaffold-insights";
import { SourceLink } from "./source-link";

type Scaffold = InitSheet["scaffolds"][number];
type Variant = Scaffold["variants"][number];
type Template = Variant["templates"][number];
type Choice = (scaffold: string, variant: string) => void;

const availabilityNames = {
  "preview-fit": "Förstahandskandidat",
  "preview-fallback": "Reserv om förstahandskandidat saknas",
  disabled: "Avstängd för urval",
  ineligible: "Ej valbar enligt manifestet",
};
const addendumNames = {
  hit: "Giltigt addendum",
  disabled: "Addendum avstängt",
  missing: "Addendum saknas",
  stale: "Addendum avser en annan arkivversion",
  invalid: "Underlaget kunde inte läsas",
};

function TemplateRow({ template, selected }: { template: Template; selected: boolean }) {
  return (
    <li className="sg-template">
      <strong>{template.title ?? template.id}</strong>
      {selected && <em>Vald inspiration i provplanen</em>}
      {template.title && <code>{template.id}</code>}
      <span>
        {availabilityNames[template.availability]} · {addendumNames[template.addendum]}
      </span>
      <ReviewNote template={template} />
      {template.still && (
        <details
          data-still-preview=""
          onToggle={(event) => {
            const el = event.currentTarget;
            const img = el.querySelector("img");
            if (el.open && img?.dataset.src && !img.hasAttribute("src")) img.src = img.dataset.src;
          }}
        >
          <summary>Visa inspirationsmallens stillbild</summary>
          <p>Mallarkivets bild hämtas när du öppnar den.</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- The portable HTML loads this remote reference on demand. */}
          <img
            className="sg-reference-image"
            data-src={template.still}
            alt={"Stillbild från " + (template.title ?? template.id)}
          />
          <a href={template.still} target="_blank" rel="noreferrer">
            Öppna originalbilden ↗
          </a>
        </details>
      )}
      {template.paths.length > 0 && (
        <details>
          <summary>{template.paths.length} källfiler i utdraget</summary>
          <ul>
            {template.paths.map((path) => (
              <li key={path}>
                <code>{path}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

function VariantDetail({
  variant,
  scaffoldId,
  selected,
  chosenTemplate,
  onChoice,
  busy,
}: {
  variant: Variant;
  scaffoldId: string;
  selected: boolean;
  chosenTemplate?: string;
  onChoice?: Choice;
  busy?: boolean;
}) {
  const primary = variant.templates.filter((item) => item.availability === "preview-fit").length;
  const reserve = variant.templates.filter(
    (item) => item.availability === "preview-fallback",
  ).length;
  const active = variant.templates.filter((item) => item.addendum === "hit").length;
  return (
    <details className="sg-variant" data-variant={variant.id} open={selected || undefined}>
      <summary>
        <span>
          <strong>{variant.label}</strong>
          <ColorChips
            colors={[
              variant.themeTokens?.background,
              variant.themeTokens?.foreground,
              variant.themeTokens?.primary,
              variant.themeTokens?.accent,
            ]}
          />
          {selected && <em>Vald i provet</em>}
          <small>
            {variant.templates.length
              ? primary + " primära · " + reserve + " i reserv · " + active + " giltiga addenda"
              : "Ingen kopplad inspirationsmall"}
          </small>
        </span>
      </summary>
      <div className="sg-inside">
        <SourceLink path={"config/scaffold-variants/" + scaffoldId + "/" + variant.id + ".json"} />
        <VariantSample variant={variant} />
        {variant.motif && <p>{variant.motif}</p>}
        {onChoice && (
          <button type="button" disabled={busy} onClick={() => onChoice(scaffoldId, variant.id)}>
            Prova den här varianten
          </button>
        )}
        {variant.templates.length > 0 && (
          <ul className="sg-templates">
            {variant.templates.map((item) => (
              <TemplateRow
                key={item.id}
                template={item}
                selected={selected && chosenTemplate === item.id}
              />
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

export function ScaffoldGallery({
  scaffolds,
  chosenScaffold,
  chosenVariant,
  chosenTemplate,
  onChoice,
  busy,
}: {
  scaffolds: InitSheet["scaffolds"];
  chosenScaffold?: string;
  chosenVariant?: string;
  chosenTemplate?: string;
  onChoice?: Choice;
  busy?: boolean;
}) {
  return (
    <section className="sg-gallery" aria-label="Scaffoldkatalog">
      <p className="sg-caption">
        Korten visar kundsajtens startfiler före variantvalet, med systemtypsnitt och platshållare
        för externa foton. Öppna ett kort för att jämföra grundfärger, mått och variantpaletter.
      </p>
      <div className="sg-grid">
        {scaffolds.map((scaffold) => (
          <details
            key={scaffold.id}
            className="sg-card"
            data-scaffold={scaffold.id}
            open={(scaffolds.length === 1 && chosenScaffold === scaffold.id) || undefined}
          >
            <summary>
              {scaffold.preview && (
                // eslint-disable-next-line @next/next/no-img-element -- The portable edition embeds these pre-sized WebP images and works offline.
                <img
                  alt={"Startvy för " + scaffold.label}
                  loading="lazy"
                  width={scaffold.preview.width}
                  height={scaffold.preview.height}
                  src={scaffold.preview.imagePath}
                />
              )}
              <span className="sg-name">
                <strong>{scaffold.label}</strong>
                <small>
                  {scaffold.palette.tone === "dark"
                    ? "Mörk grund"
                    : scaffold.palette.tone === "light"
                      ? "Ljus grund"
                      : "Grundpalett"}{" "}
                  · {scaffold.variants.length} varianter · {scaffold.files.length} startfiler
                </small>
                {chosenScaffold === scaffold.id && <em>Vald i provet</em>}
              </span>
            </summary>
            <div className="sg-inside">
              <code>{scaffold.id}</code>
              <p>{scaffold.description}</p>
              <StarterFacts scaffold={scaffold} />
              {scaffold.preview && (
                <p>
                  Visad rutt <code>{scaffold.preview.route}</code> ·{" "}
                  <SourceLink path={scaffold.preview.sourcePath} />
                </p>
              )}
              {onChoice && (
                <button type="button" disabled={busy} onClick={() => onChoice(scaffold.id, "")}>
                  Prova den här scaffolden
                </button>
              )}
              <details className="sg-files">
                <summary>Visa {scaffold.files.length} startfiler</summary>
                <ul>
                  {scaffold.files.map((file) => (
                    <li key={file}>
                      <code>{file}</code>
                    </li>
                  ))}
                </ul>
              </details>
              {scaffold.variants.length ? (
                <div className="sg-variants">
                  {scaffold.variants.map((variant) => (
                    <VariantDetail
                      variant={variant}
                      key={variant.id}
                      scaffoldId={scaffold.id}
                      selected={chosenScaffold === scaffold.id && chosenVariant === variant.id}
                      chosenTemplate={chosenTemplate}
                      onChoice={onChoice}
                      busy={busy}
                    />
                  ))}
                </div>
              ) : (
                <p>Scaffolden saknar registrerade varianter.</p>
              )}
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
