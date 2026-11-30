import { FIRST_BUILD_STEPS } from "../../app/demo/_lib/mock-data";
import { CustomerGuideEvidence } from "./customer-guide-evidence";
import { FlowMap } from "../../app/demo/builder/canvas/flow-map";
import { choiceStops, stages, tour, type StageId } from "../../app/demo/builder/canvas/stages";
import type { InitSheet } from "../../lib/atlas/init-sheet";
import { ScaffoldGallery } from "./scaffold-gallery";
import { SourceLink } from "./source-link";
import { CatalogOverview, PolicyGuide } from "./scaffold-insights";
import type { ScaffoldModeComparisonData } from "../../lib/atlas/scaffold-mode-comparison";
import { ScaffoldModeComparison } from "./scaffold-mode-comparison";
import { TemplateArchiveGuide } from "./template-archive";
import { ComponentPalettePanel } from "./component-palette-panel";
import { PackageInventoryPanel } from "./package-inventory-panel";
import { ComponentLibrary, DossierLibrary } from "./block-library";
import { stageEvidence } from "./init-evidence";
import {
  BriefPaths,
  BudgetEvidence,
  CustomerRunEvidence,
  TemplateDecisionExamples,
  VariantPromptPreview,
} from "./init-decision-evidence";

const demoPhases: Partial<Record<StageId, { id: string; action: string }>> = {
  prompt: {
    id: "understand",
    action: "Simulatorn väljer en kundsajt ur sitt exempelregister för beställningen.",
  },
  hint: {
    id: "understand",
    action: "Nyckelord avgör vilket kundexempel som visas. Övrig fritext kan ge standardexemplet.",
  },
  scaffold: {
    id: "plan",
    action:
      "Byggdemon stannar vid exempelsajtens sidplan. Öppna nodträdet där för att prova motorval för samma prompt.",
  },
  pages: {
    id: "plan",
    action: "Pauskortet listar de sektioner som faktiskt kommer att visas i kundens exempel.",
  },
  variant: {
    id: "design",
    action:
      "I designpausen väljer du tema för exempelsajten. Nodträdet låter dig också utforska motorns registrerade varianter.",
  },
  code: {
    id: "build",
    action: "Uppspelningen visar den förberedda kundsajtens sektioner en i taget.",
  },
  verify: {
    id: "verify",
    action:
      "Demon summerar sitt förberedda exempel. En riktig byggkörning har egna verifieringsresultat.",
  },
};

export function InitAtlasSheet({
  sheet,
  exampleModes,
}: {
  sheet: InitSheet;
  exampleModes: ScaffoldModeComparisonData | null;
}) {
  const variants = sheet.scaffolds.flatMap((scaffold) => scaffold.variants);
  const templates = variants.flatMap((variant) => variant.templates);
  return (
    <article className="ia-sheet" data-init-sheet="">
      <header className="ia-head">
        <div>
          <h1>Init-generering</h1>
          <p>
            Följ en beställning från första prompt till förhandsvisning. Välj en nod för att se
            vilket beslut som tas och var det går att kontrollera. Turens nummer visar läsordningen.
            Streckade grenar gäller bara vissa byggen.
          </p>
        </div>
        <nav className="ia-entry-links" aria-label="Prova genereringen" hidden>
          <a data-start-link="">Spela byggdemon ↗</a>
          <a data-demo-link="">Öppna den rosa canvasen ↗</a>
          <a data-template-link="">Skapa egen mall ↗</a>
        </nav>
      </header>
      <div className="ia-spread">
        <div className="ia-flow">
          <FlowMap active="scaffold" plan={null} />
          <div className="ia-play" role="group" aria-label="Stega genom init-genereringen">
            <button type="button" data-tour="prev">
              ← Föregående
            </button>
            <button type="button" data-tour="play" aria-pressed="false">
              Spela från början
            </button>
            <button type="button" data-tour="next">
              Nästa →
            </button>
          </div>
        </div>
        <div className="ia-reader" aria-live="polite">
          {(Object.keys(stages) as StageId[]).map((id) => {
            const stage = stages[id],
              item = stageEvidence[id];
            const demo = demoPhases[id];
            const demoLabel = demo && FIRST_BUILD_STEPS.find((step) => step.id === demo.id)?.label;
            return (
              <section
                data-stage-detail={id}
                key={id}
                hidden={id !== "scaffold"}
                data-tour-index={tour.indexOf(id)}
                data-stop={choiceStops.includes(id) || undefined}
              >
                <small>
                  {id === "agent"
                    ? "Valfri sidogren"
                    : "Steg " + (tour.indexOf(id) + 1) + " av " + tour.length}
                </small>
                <h2>{stage.title}</h2>
                <p>{stage.detail}</p>
                <p>{item.inspect}</p>
                {id === "preview" && <CustomerRunEvidence />}
                {demo && demoLabel && (
                  <p className="ia-demo-word">
                    <strong>I byggdemon · {demoLabel}</strong>
                    <br />
                    {demo.action}
                  </p>
                )}
                {id === "brief" && <BriefPaths />}
                {id === "verify" && <CustomerGuideEvidence />}
                {id === "variant" && sheet.portfolioPromptExample && (
                  <VariantPromptPreview
                    block={sheet.portfolioPromptExample.block}
                    prompt={sheet.portfolioPromptExample.prompt}
                  />
                )}
                {id === "reference" && (
                  <TemplateDecisionExamples examples={sheet.templateExamples} />
                )}
                {id === "dossiers" && <DossierLibrary items={sheet.dossiers} />}
                {id === "package" && (
                  <>
                    <BudgetEvidence example={sheet.budgetExample} />
                    <PackageInventoryPanel inventory={sheet.packages} dossiers={sheet.dossiers} />
                    <ComponentPalettePanel
                      probe={sheet.defaultComponentPalette}
                      modules={sheet.componentModules}
                    />
                    <ComponentLibrary sheet={sheet} />
                  </>
                )}
                {id === "scaffold" && exampleModes && (
                  <details className="sf-policy">
                    <summary>Jämför två lägen för fotografens portfolio</summary>
                    <p>
                      Exempel från Iris Lunds beställning, med samma brief, vald Portfolio och
                      normal kontext.
                    </p>
                    <ScaffoldModeComparison comparison={exampleModes} />
                  </details>
                )}
                {(id === "reference" || id === "addendum") && (
                  <TemplateArchiveGuide scaffolds={sheet.scaffolds} />
                )}
                {["scaffold", "verify", "package"].includes(id) && <PolicyGuide sheet={sheet} />}
                {item.question && (
                  <blockquote>
                    <small>Fråga i demon</small>
                    {item.question}
                  </blockquote>
                )}
                {["scaffold", "variant", "reference", "addendum"].includes(id) && (
                  <button type="button" className="ia-open-catalog" data-open-catalog="">
                    Visa {sheet.scaffolds.length} startmallar och deras varianter ↓
                  </button>
                )}
                <dl>
                  <dt>Ansvarig kod</dt>
                  <dd>
                    <SourceLink path={stage.owner} />
                  </dd>
                  <dt>Befintligt test</dt>
                  <dd>
                    <SourceLink path={item.test} />
                  </dd>
                </dl>
              </section>
            );
          })}
        </div>
      </div>
      <details className="ia-ids">
        <summary>Vilka id:n kan jag styra från en prompt?</summary>
        <dl>
          <dt>Scaffold</dt>
          <dd>
            Byggvalet Sajttyp skickar en manuell scaffold som metadata. Fritext ger signaler till
            matchningen. <SourceLink path="src/lib/builder/init-build-choices.ts" />
          </dd>
          <dt>Variant</dt>
          <dd>
            För <code>landing-page</code> fungerar exempelvis{" "}
            <code>Välj stilvariant hero-fullbleed-bg.</code> Varianten måste tillhöra slutlig
            scaffold. Ett uttryckligt stilval i Byggval och en låst uppföljning har högre prioritet.{" "}
            <SourceLink path={stageEvidence.variant.test} />
          </dd>
          <dt>Inspirationsmall</dt>
          <dd>
            Ett känt namn eller Blob-id kan välja en tillåten mall i variantens kandidatlista. Prompt och brief kan också få väljaren att avstå. <SourceLink path={stages.reference.owner} />
          </dd>
          <dt>Addendum</dt>
          <dd>
            Den valda mallens id och arkivversion styr vilka utdrag som är tillgängliga. Uppslaget
            har ingen egen fritextväljare. <SourceLink path={stages.addendum.owner} />
          </dd>
          <dt>Dossier</dt>
          <dd>
            Byggblockspanelens meddelande med <code>(id: …)</code> kopplar blocket till en begärd
            förmåga, som sedan går genom dossierurvalet.{" "}
            <SourceLink path="src/lib/builder/dossier-id-request.ts" />
          </dd>
        </dl>
      </details>
      <details className="ia-ids">
        <summary>Stickprov på Vercel Blob · 29 november 2026</summary>
        <p>
          Tre offentliga stillbilder svarade <code>200 OK · image/png</code> på HTTP HEAD kl. 20.15
          UTC. Mätningen gäller adressernas svar vid den tidpunkten.
        </p>
        <ul>
          {[
            ["h4nibkqysVJ", "Primär · AEGIS-Ω"],
            ["b7GDYVxuoGC", "Reserv"],
            ["sV0OtrkXM6x", "Avstängd i urvalet"],
          ].map(([id, label]) => {
            const url = templates.find((item) => item.id === id)?.still;
            return (
              <li key={id}>
                {label} ·{" "}
                {url ? (
                  <a href={url} target="_blank" rel="noreferrer">
                    <code>{id}</code>
                  </a>
                ) : (
                  <code>{id}</code>
                )}
              </li>
            );
          })}
        </ul>
        <p>
          Urvalsreglerna har egna tester. <SourceLink path={stageEvidence.reference.test} />
        </p>
      </details>
      <section className="ia-catalog" data-stage-catalog="">
        <header>
          <h2 tabIndex={-1}>Scaffolds och deras varianter</h2>
          <p>
            {sheet.scaffolds.length} scaffolds · {variants.length} varianter · {templates.length}{" "}
            kopplingar till {new Set(templates.map((item) => item.id)).size} unika
            inspirationsmallar
          </p>
        </header>
        <CatalogOverview scaffolds={sheet.scaffolds} />
        <ScaffoldGallery scaffolds={sheet.scaffolds} />
      </section>
    </article>
  );
}
