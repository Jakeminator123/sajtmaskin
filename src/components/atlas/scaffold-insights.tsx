import type { InitSheet } from "../../lib/atlas/init-sheet";
import { SourceLink } from "./source-link";

type Scaffold = InitSheet["scaffolds"][number];
type Variant = Scaffold["variants"][number];
type Preview = NonNullable<Scaffold["preview"]>;
type Measurement = Preview["layout"][number];

const flowDiagram = `Prompt + eventuell Deep Brief
|
+-- Scaffold: startfiler, rutter, grundpalett
|   |
|   +-- Renderad startsida -> katalogens miniatyr
|   |
|   +-- Variant: layout, motiv, typsnitt, palett
|       |
|       +-- 0..n kandidater -> kundens önskemål och förbud
|           +-- 0..1 vald inspirationsmall
|               +-- stillbild -> bildindata
|               +-- addendum -> kodutdrag i texten
|
+-- Begärda funktioner
    +-- UI-recept -> sökord i komponentregister
    +-- Dossiers -> valda i design / uppskjutna

Källkvittot visar vad som ryms efter budgetering.`;

const tones = { light: "Ljus", dark: "Mörk", unknown: "Okänd", either: "Ljus eller mörk" };
const reviewLabels = {
  reviewed: "Manuellt granskad",
  generated: "Maskinellt genererad",
  disabled: "Avstängd",
};

export function ReviewNote({ template }: { template: Variant["templates"][number] }) {
  if (!template.reviewStatus && !template.reviewNotes) return null;
  return (
    <div className="sf-review">
      {template.reviewStatus && <span>{reviewLabels[template.reviewStatus]}</span>}
      {template.reviewNotes && (
        <details>
          <summary>Läs granskningsnoteringen</summary>
          <p lang="en">{template.reviewNotes}</p>
        </details>
      )}
    </div>
  );
}

export function CatalogOverview({ scaffolds }: { scaffolds: Scaffold[] }) {
  const variants = scaffolds.flatMap((s) => s.variants);
  const links = variants.flatMap((v) => v.templates);
  const unique = [...new Map(links.map((t) => [t.id, t])).values()];
  const usable = (v: Variant) => v.templates.some((t) => t.availability.startsWith("preview-"));
  const empty = variants.filter((v) => !v.templates.length);
  const unavailable = variants.filter((v) => v.templates.length && !usable(v));
  const reserveOnly = variants.filter(
    (v) => usable(v) && v.templates.every((t) => t.availability !== "preview-fit"),
  );
  const eligibleCounts = variants.map(
    (v) => v.templates.filter((t) => t.availability.startsWith("preview-")).length,
  );
  const uniqueEligible = unique.filter((t) => t.availability.startsWith("preview-")).length;
  const noVariants = scaffolds.filter((s) => !s.variants.length);
  const review = (status: keyof typeof reviewLabels) =>
    unique.filter((t) => t.reviewStatus === status).length;
  const count = (s: Scaffold, value: string) =>
    s.variants.flatMap((v) => v.templates).filter((t) => t.availability === value).length;
  const notes = unique.filter((t) => t.reviewNotes);
  const primaries = [...new Set(scaffolds.map((s) => s.palette.primary))];
  const sharedColor = primaries.length === 1 ? primaries[0] : null;
  return (
    <section className="sf-insights" aria-label="Samband och täckning">
      <p className="sf-palette-note">
        <ColorChips
          colors={[...new Set(scaffolds.map((s) => s.palette.background))]
            .slice(0, 2)
            .concat(sharedColor ? [sharedColor] : [])}
        />{" "}
        {scaffolds.filter((s) => s.palette.tone === "light").length} ljusa och{" "}
        {scaffolds.filter((s) => s.palette.tone === "dark").length} mörka startvyer.
        {sharedColor && (
          <>
            {" "}
            Alla delar{" "}
            {sharedColor === "oklch(0.58 0.16 258)" ? "den blå primärfärgen" : "primärfärgen"}{" "}
            <code>{sharedColor}</code>.
          </>
        )}{" "}
        Variantens färger visas inuti kortet.
      </p>
      <details>
        <summary>Så hänger underlaget ihop</summary>
        <pre className="sf-tree">{flowDiagram}</pre>
      </details>
      <details>
        <summary>Täckning och granskningsunderlag</summary>
        <p>
          {scaffolds.length} scaffolds, {variants.length} varianter och {links.length}{" "}
          mallkopplingar. En mall kan förekomma i flera varianter.
        </p>
        <div className="sf-table">
          <table>
            <caption>Kopplingar per startstruktur</caption>
            <thead>
              <tr>
                <th>Scaffold</th>
                <th>Varianter</th>
                <th>Passar preview</th>
                <th>Begränsad preview</th>
                <th>Spärrade¹</th>
              </tr>
            </thead>
            <tbody>
              {scaffolds.map((s) => (
                <tr key={s.id}>
                  <th scope="row">{s.label}</th>
                  <td>{s.variants.length}</td>
                  <td>{count(s, "preview-fit")}</td>
                  <td>{count(s, "preview-fallback")}</td>
                  <td>{count(s, "disabled") + count(s, "ineligible")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <small>¹ Avstängda eller obehöriga för urvalet.</small>
        <ul>
          <li>
            {uniqueEligible} unika mallar kan delta. {eligibleCounts.filter((n) => n === 1).length}{" "}
            varianter har precis en valbar mall och {eligibleCounts.filter((n) => n === 0).length}{" "}
            har ingen. Ett enskilt uppdrag kan få en tom referens även om kandidater finns.
          </li>
          <li>Scaffolds utan varianter: {noVariants.map((s) => s.label).join(", ") || "inga"}.</li>
          <li>
            Varianter med valbar inspiration: {variants.filter(usable).length} av {variants.length}.
            Enbart begränsad preview:{" "}
            {reserveOnly.length ? reserveOnly.map((v) => v.id).join(", ") : "inga"}.
          </li>
          <li>
            Utan koppling: {empty.map((v) => v.id).join(", ") || "inga"}. Med enbart spärrade
            kopplingar: {unavailable.map((v) => v.id).join(", ") || "inga"}.
          </li>
        </ul>
        <p>
          <strong>{unique.length} unika mallar</strong> · {review("reviewed")} manuellt granskade
          addenda · {review("generated")} maskinellt genererade · {review("disabled")} avstängda.
        </p>
        <p>
          En giltig post matchar mallarkivets version. Styrkan i de valda utdragen kan bedömas genom
          filnamnen och granskarens notering. Uppgifterna här mäter katalogens täckning.
        </p>
        {notes.length > 0 && (
          <details>
            <summary>{notes.length} mallar med granskningsnotering</summary>
            <ul>
              {notes.map((t) => (
                <li key={t.id}>
                  <strong>{t.title ?? t.id}</strong> ·{" "}
                  {t.reviewStatus && reviewLabels[t.reviewStatus]}
                  <p lang="en">{t.reviewNotes}</p>
                </li>
              ))}
            </ul>
          </details>
        )}
        <SourceLink path="config/variant-template-addenda.json" />
      </details>
    </section>
  );
}

export function ColorChips({ colors }: { colors: Array<string | null | undefined> }) {
  return (
    <span className="sf-swatches" aria-hidden="true">
      {colors.map((color, i) => (color ? <i key={i} style={{ backgroundColor: color }} /> : null))}
    </span>
  );
}

export function VariantSample({ variant }: { variant: Variant }) {
  const t = variant.themeTokens;
  const fonts = variant.fontPairings[0];
  return (
    <>
      {t && (
        <figure className="sf-variant-sample">
          <div
            style={{
              backgroundColor: t.background,
              color: t.foreground,
              borderColor: t.border,
              borderRadius: t.radius,
            }}
          >
            <b style={{ fontFamily: fonts ? '"' + fonts.heading + '", serif' : undefined }}>Aa</b>
            <span style={{ fontFamily: fonts ? '"' + fonts.body + '", sans-serif' : undefined }}>
              {variant.label}
            </span>
            <i aria-hidden="true" style={{ backgroundColor: t.primary }} />
          </div>
          <figcaption>
            Stilprov från variantens palett · {tones[variant.colorMode]}. Typsnitt återges om de
            finns lokalt.
          </figcaption>
        </figure>
      )}
      {variant.fontPairings.length > 0 && (
        <p>
          <strong>Typsnitt</strong> ·{" "}
          {variant.fontPairings.map((f) => f.heading + " / " + f.body).join(" · ")}
        </p>
      )}
      {variant.keywords.length > 0 && (
        <details>
          <summary>Ord som kan matcha varianten</summary>
          <p>{variant.keywords.join(" · ")}</p>
        </details>
      )}
      {variant.promptHints.length > 0 && (
        <details>
          <summary>Instruktioner som kan följa med till modellen</summary>
          <ul>
            {variant.promptHints.map((hint) => (
              <li key={hint} lang="en">
                {hint}
              </li>
            ))}
          </ul>
        </details>
      )}
      {(variant.layouts.length > 0 || variant.motifs.length > 0) && (
        <details>
          <summary>Variantens layout- och motivanvisningar</summary>
          {variant.layouts.length > 0 && (
            <>
              <h4>Layout</h4>
              <ul>
                {variant.layouts.map((p) => (
                  <li key={p} lang="en">
                    {p}
                  </li>
                ))}
              </ul>
            </>
          )}
          {variant.motifs.length > 0 && (
            <>
              <h4>Motiv</h4>
              <ul>
                {variant.motifs.map((p) => (
                  <li key={p} lang="en">
                    {p}
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
    </>
  );
}

function LayoutMeasurement({ view }: { view: Measurement }) {
  return (
    <figure className="sf-geometry">
      <figcaption>
        {view.width} × {view.height} CSS-px
      </figcaption>
      <div
        className="sf-viewport"
        aria-hidden="true"
        style={{ aspectRatio: view.width + " / " + view.height }}
      >
        {(["image", "heading"] as const).map((key) => {
          const rect = view[key];
          return (
            rect && (
              <i
                key={key}
                className={"sf-box-" + key}
                style={{
                  left: (rect.x / view.width) * 100 + "%",
                  top: (rect.y / view.height) * 100 + "%",
                  width: (rect.width / view.width) * 100 + "%",
                  height: (rect.height / view.height) * 100 + "%",
                }}
              />
            )
          );
        })}
      </div>
      <dl>
        {(["heading", "image"] as const).map((key) => {
          const rect = view[key];
          return (
            <div key={key}>
              <dt>{key === "heading" ? "Rubrik" : "Bild"}</dt>
              <dd>
                {rect
                  ? "x " + rect.x + " · y " + rect.y + " · " + rect.width + " × " + rect.height
                  : "Saknas i första vyn"}
              </dd>
            </div>
          );
        })}
      </dl>
    </figure>
  );
}

export function StarterFacts({ scaffold }: { scaffold: Scaffold }) {
  const { palette, components, preview } = scaffold;
  return (
    <div className="sf-facts">
      <p>
        <ColorChips colors={[palette.background, palette.foreground, palette.primary]} />{" "}
        {tones[palette.tone]} startvy · primärfärg <code>{palette.primary ?? "ej angiven"}</code>
      </p>
      <p>
        Vid eget val och normal init använder motorn <code>{scaffold.manualMode}</code>.
      </p>
      <p>
        <strong>Direkta UI-importer</strong> ·{" "}
        {components.length
          ? components.join(", ")
          : "Inga importer från @/components/ui/ i startfilerna."}
      </p>
      {preview && (
        <details>
          <summary>Var hamnar rubriken och bilden?</summary>
          <p>
            Rutorna visar den första synliga H1-rubriken och det första synliga bildelementet i
            startfilens vy. Origo är fönstrets övre vänstra hörn. CSS-bakgrunder ingår bara i själva
            miniatyren.
          </p>
          <div className="sf-measurements">
            {preview.layout.map((view) => (
              <LayoutMeasurement key={view.width} view={view} />
            ))}
          </div>
          <p>
            Startfilens grid, brytpunkter och innehåll bestämmer måtten vid dessa två
            skärmstorlekar. Varianten och den färdiga sajten kan få andra placeringar.
          </p>
        </details>
      )}
    </div>
  );
}

export function PolicyGuide({ sheet }: { sheet: Pick<InitSheet, "policies" | "scaffolds"> }) {
  const { policies, scaffolds } = sheet;
  const manual = (mode: string) =>
    scaffolds
      .filter((s) => s.manualMode === mode)
      .map((s) => s.label)
      .join(", ");
  return (
    <details className="sf-policy">
      <summary>Vad styr inspirational, structural och strict?</summary>
      <h4>Hur modellen får använda startfilerna</h4>
      <dl>
        <dt>Auto i normal init</dt>
        <dd>
          <code>{policies.auto}</code> · startfilerna vägleder utformningen. Prompt och brief ger
          sidans innehåll och rytm.
        </dd>
        <dt>Eget val i normal init</dt>
        <dd>
          <code>inspirational</code> för {manual("inspirational")}. Projekt Bas använder byggvalet
          Scaffold av.
        </dd>
        <dd>
          <code>structural</code> för {manual("structural")}. Modellen får arkitektur och valda
          sidor som grund och anpassar färger och text.
        </dd>
        <dt>Auto med tung teknisk kontext</dt>
        <dd>
          Presentationssajt med formulär → <code>{policies.heavyWebsite}</code>. App →{" "}
          <code>{policies.heavyApp}</code>. Båda kan få mer tekniskt underlag.
        </dd>
        <dt>Uppföljning på scaffoldvägen</dt>
        <dd>
          <code>{policies.followUp}</code> bevarar projektets struktur när en befintlig version
          ändras.
        </dd>
      </dl>
      <SourceLink path="src/lib/gen/scaffolds/serialize.ts" />
      <h4>Vad som styr färger och inspiration</h4>
      <p>
        Variantens palett ger startvärden. Uttalade färgönskemål kan ändra briefen. Byggvalets låsta
        färgpalett har högst prioritet för färgerna.
      </p>
      <p>
        Inspirationsmallens stillbild och utdrag ger exempel på komposition och rytm. Scaffold,
        ruttplan, kontrakt och brief styr fortfarande vad kundsajten ska innehålla.
      </p>
      <SourceLink path="src/lib/gen/system-prompt/sections/brief-visual-media.ts" />
      <br />
      <SourceLink path="src/lib/gen/system-prompt/sections/scaffold-stack.ts" />
      <h4>Vilka kontroller en körning får</h4>
      <p>
        {policies.verification.map((p, i) => (
          <span key={p.previewPolicy}>
            {i > 0 && " · "}
            <code>{p.previewPolicy}</code> → <strong>{p.policy}</strong>
          </span>
        ))}{" "}
        vid init. F3 avser integrationsfasen. Ord som ”strict” i en beställning väljer inte ensamma
        en verifieringspolicy.
      </p>
      <SourceLink path="src/lib/gen/build-spec/policy-inference.ts" />
      <h4>Hur ett dossier får användas</h4>
      <p>
        Varje dossier har <code>verbatim</code> eller <code>rewritable</code> som grundregel för
        sina filer. En enskild fil kan ha ett eget värde. Biblioteket visar den effektiva regeln per
        fil.
      </p>
    </details>
  );
}
