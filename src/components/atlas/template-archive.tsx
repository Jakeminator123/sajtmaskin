import type { InitSheet } from "../../lib/atlas/init-sheet";
import { ReviewNote } from "./scaffold-insights";
import { SourceLink } from "./source-link";

type Scaffold = InitSheet["scaffolds"][number];
type Variant = Scaffold["variants"][number];
type Template = Variant["templates"][number];

const availability = {
  "preview-fit": "Förstahandskandidat",
  "preview-fallback": "Alternativ med begränsad previewkompatibilitet",
  disabled: "Avstängd för inspiration",
  ineligible: "Utesluten av inspirationsurvalet",
};
const addendumState = {
  hit: "Giltig addendumpost",
  disabled: "Avsiktligt avstängt",
  missing: "Kodutdrag saknas",
  stale: "Annan arkivversion",
  invalid: "Ogiltigt register",
};
const states = Object.keys(addendumState) as Template["addendum"][];

// Only show a translation while its source note still matches the original decision.
const explanations: Record<string, { note: string; sv: string }> = {
  sV0OtrkXM6x: {
    note: "No page.tsx. CSS is stock shadcn/Arial. Layout leaks Basehub, VERCEL_URL and generator: v0.dev.",
    sv: "Granskaren hittade ingen sidkomposition att låna. Färger och typsnitt var standardval, och layouten innehöll inställningar för den ursprungliga tjänsten.",
  },
  ov3ApgfOdx5: {
    note: "Docs-starter lorem plus stock tokens. Wrong inspiration for playground-mono and blog/tech-minimal.",
    sv: "Dokumentationsmallen använde utfyllnadstext och standardfärger. Den gav för lite vägledning för de två varianter som granskades.",
  },
  Pf7lw1nypu5: {
    note: "Stock shadcn tokens plus a v0 layout that reads process.env for Analytics. No page composition.",
    sv: "Utdragen visade standardfärger och inställningar för besöksstatistik. En användbar sidlayout saknades.",
  },
};

const formatBytes = new Intl.NumberFormat("sv-SE");

export function TemplateUse({ template }: { template: Template }) {
  const explanation = explanations[template.id];
  return (
    <div className="sf-review">
      <div>
        <strong>Helimport</strong>{" "}
        {template.importCatalogId ? (
          <>
            Galleri-ID <code>{template.importCatalogId}</code>
          </>
        ) : (
          "Galleri-ID saknas."
        )}
        {" · "}
        {template.archiveListed
          ? template.archiveSizeBytes === null
            ? "ZIP registrerad, storlek saknas."
            : "ZIP " + formatBytes.format(template.archiveSizeBytes) + " byte."
          : "ZIP saknas i Blob-manifestet."}
      </div>
      <div>
        <strong>Inspiration</strong> {availability[template.availability]} ·{" "}
        {addendumState[template.addendum]}.
        {template.eligibility === "unknown-template" && " Mall-ID saknas i inspirationsmanifestet."}
        {template.eligibility === "never-selectable" && " Malltypen är utesluten."}
      </div>
      {template.availability === "disabled" &&
        explanation &&
        template.reviewNotes?.startsWith(explanation.note) && <p>{explanation.sv}</p>}
      <ReviewNote template={template} />
    </div>
  );
}

function VariantArchive({ variant }: { variant: Variant }) {
  const primary = variant.templates.filter((item) => item.availability === "preview-fit").length;
  const reserve = variant.templates.filter(
    (item) => item.availability === "preview-fallback",
  ).length;
  const disabled = variant.templates.filter((item) => item.availability === "disabled").length;
  const total = variant.templates.length;
  if (!total) return <p>Varianten har inga kopplade inspirationsmallar.</p>;
  return (
    <>
      <p>
        {primary || reserve
          ? primary +
            " förstahandskandidater och " +
            reserve +
            " alternativ med begränsad previewkompatibilitet. En uttrycklig träff kan vinna i båda grupperna."
          : disabled === total
            ? "Alla " +
              total +
              " mallar är avstängda efter granskning. Varianten använder sin egen design utan mallbild eller kodutdrag."
            : "Ingen av de kopplade mallarna är valbar för inspiration."}
      </p>
      <ul className="sg-templates">
        {variant.templates.map((template) => (
          <li key={template.id} className="sg-template">
            <strong>{template.title ?? template.id}</strong>
            <TemplateUse template={template} />
          </li>
        ))}
      </ul>
    </>
  );
}

export function TemplateArchiveGuide({
  scaffolds,
  scaffoldId,
  variantId,
}: {
  scaffolds: InitSheet["scaffolds"];
  scaffoldId?: string | null;
  variantId?: string | null;
}) {
  const linked = scaffolds.flatMap((s) => s.variants.flatMap((v) => v.templates));
  const unique = [...new Map(linked.map((t) => [t.id, t])).values()];
  const current = scaffolds
    .find((s) => s.id === scaffoldId)
    ?.variants.find((v) => v.id === variantId);
  const example = scaffolds
    .find((s) => s.id === "base-nextjs")
    ?.variants.find((v) => v.id === "starter-neutral");
  return (
    <section className="sf-insights" aria-label="Helimport och mallinspiration">
      <h4>Helimport och mallinspiration</h4>
      <p>
        Helimport öppnar arkivets projektfiler som en egen basversion. Vid init kan en vald
        inspirationsmall bidra med en stillbild och högst tre frontendutdrag på sammanlagt 9 000
        tecken. Kvittot redovisar bilden, textblocket och kodutdragen var för sig.
      </p>
      {current && (
        <div>
          <h4>{current.label}</h4>
          <VariantArchive variant={current} />
        </div>
      )}
      {!current && example && (
        <details>
          <summary>Exempel · {example.label}</summary>
          <VariantArchive variant={example} />
        </details>
      )}
      <details>
        <summary>
          Kodutdrag för {unique.length} unika mallar och {linked.length} variantkopplingar
        </summary>
        <div className="sf-table">
          <table>
            <caption>Mallar som varianterna hänvisar till</caption>
            <thead>
              <tr>
                <th scope="col">Kodutdrag</th>
                <th scope="col">Unika mallar</th>
                <th scope="col">Kopplingar</th>
              </tr>
            </thead>
            <tbody>
              {states.map((state) => (
                <tr key={state}>
                  <th scope="row">{addendumState[state]}</th>
                  <td>{unique.filter((t) => t.addendum === state).length}</td>
                  <td>{linked.filter((t) => t.addendum === state).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Ett saknat, ogiltigt eller inaktuellt utdrag kan lämna en valbar malls stillbild kvar. En
          avstängning tar bort både bild och utdrag från inspirationsurvalet.
        </p>
        <SourceLink path="config/variant-template-addenda.json" />
      </details>
    </section>
  );
}
