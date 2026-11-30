import { CustomerGuideEvidence } from "@/components/atlas/customer-guide-evidence";
import { ComponentPalettePanel } from "@/components/atlas/component-palette-panel";
import { DossierDecision } from "@/components/atlas/dossier-decision";
import { PackageInventoryPanel } from "@/components/atlas/package-inventory-panel";
import { ScaffoldModeComparison } from "@/components/atlas/scaffold-mode-comparison";
import { TemplateArchiveGuide } from "@/components/atlas/template-archive";
import { ComponentLibrary, DossierLibrary } from "@/components/atlas/block-library";
import { CatalogOverview, PolicyGuide } from "@/components/atlas/scaffold-insights";
import { ScaffoldGallery } from "@/components/atlas/scaffold-gallery";
import { stageEvidence } from "@/components/atlas/init-evidence";
import {
  BriefPaths,
  BudgetEvidence,
  CustomerRunEvidence,
  TemplateDecisionExamples,
  VariantPromptPreview,
} from "@/components/atlas/init-decision-evidence";
import { useCanvasCatalog } from "./catalog-context";
import { PagePlan, type PageSketch } from "./page-plan";
import type { ReactNode } from "react";
import type { InitPlan } from "./inspect-init";
import type { StageId } from "./stages";

export type { PageSketch } from "./page-plan";

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="init-group">
      <h3>{title}</h3>
      {children}
    </div>
  );
}

function Tokens({ values, empty = "Inga" }: { values: string[]; empty?: string }) {
  return values.length ? (
    <ul className="init-tokens">
      {values.map((v) => (
        <li key={v}>{v}</li>
      ))}
    </ul>
  ) : (
    <p>{empty}</p>
  );
}

const reasonNames: Record<string, string> = {
  "capability-match": "matchad funktion",
  "relevance-keyword": "leverantör i prompten",
  "default-fallback": "standardval",
  "dependency-pin": "bundet beroende",
  keyword: "nyckelord",
  default: "grundval",
  explicit: "uttryckligt val",
  hash: "deterministiskt reservval",
};
const addendumNames: Record<string, string> = {
  hit: "Giltigt utdrag",
  missing: "Addendum saknas",
  stale: "Arkivet har ändrats",
  invalid: "Ogiltigt underlag",
  disabled: "Avstängt",
};

export function PlanDetail({
  id,
  plan,
  scaffoldId,
  variantId,
  busy,
  onChoice,
  onDossiers,
  onPalette,
  onNavigate,
  sketch,
  onSketch,
}: {
  id: StageId;
  plan: InitPlan | null;
  scaffoldId: string;
  variantId: string;
  busy: boolean;
  onChoice: (scaffold: string, variant: string) => void;
  onDossiers: (ids: string[]) => void;
  onPalette: (modules: string[]) => void;
  onNavigate: (stage: StageId) => void;
  sketch: PageSketch;
  onSketch: (key: string, change: PageSketch[string]) => void;
}) {
  const catalog = useCanvasCatalog();
  const browsing =
    catalog && (id === "scaffold" || id === "variant") ? (
      <Group title={stageEvidence[id].question!}>
        {id === "scaffold" && <CatalogOverview scaffolds={catalog.scaffolds} />}
        {id === "variant" && plan && (
          <button className="sf-action" onClick={() => onNavigate("dossiers")}>
            Välj funktionspaket →
          </button>
        )}
        {id === "scaffold" && plan && (
          <button className="sf-action" onClick={() => onNavigate("variant")}>
            Jämför varianter →
          </button>
        )}
        <ScaffoldGallery
          scaffolds={
            id === "variant" && plan?.scaffold
              ? catalog.scaffolds.filter((entry) => entry.id === plan.scaffold?.id)
              : catalog.scaffolds
          }
          chosenScaffold={plan?.scaffold?.id}
          chosenVariant={plan?.variant?.id}
          chosenTemplate={plan?.reference?.id}
          busy={busy}
          onChoice={onChoice}
        />
      </Group>
    ) : null;
  const library = catalog && (
    <DossierLibrary
      items={catalog.dossiers}
      requested={plan?.dossiers.requestedIds}
      onApply={onDossiers}
      busy={busy}
    />
  );
  const packageInventory = catalog && (
    <PackageInventoryPanel
      inventory={catalog.packages}
      dossiers={catalog.dossiers}
      requested={plan?.dossiers.requestedIds}
      onRequest={onDossiers}
      busy={busy}
    />
  );
  const componentPalette = catalog && (
    <ComponentPalettePanel
      probe={plan?.componentPalette ?? catalog.defaultComponentPalette}
      modules={catalog.componentModules}
      onChange={onPalette}
      busy={busy}
    />
  );
  const archive = catalog && (id === "reference" || id === "addendum") && (
    <TemplateArchiveGuide
      scaffolds={catalog.scaffolds}
      scaffoldId={plan?.scaffold?.id}
      variantId={plan?.variant?.id}
    />
  );
  if (id === "agent")
    return (
      <Group title="Möjliga utfall">
        <ul className="init-list">
          <li>Fråga eller förslag → svar i chatten.</li>
          <li>Godkänd byggorder → prompt, etikett och motivering till byggmotorn.</li>
          <li>Snabbändring av en befintlig version → separat filändring.</li>
        </ul>
        <p className="init-note">På stegen för upplägg, funktioner och stil kan en behörig testare be Alina om råd. Ett kort ändrar sidplanen först när du väljer det.</p>
      </Group>
    );
  if (id === "code" || id === "verify" || id === "preview") {
    const phases =
      id === "code"
        ? ["Modellanrop", "Strömhändelser", "Emitterade filer"]
        : id === "verify"
          ? ["Normalisering", "Preflight", "Riskstyrd verifiering", "Eventuell reparation"]
          : ["Sparad version", "Preview-session", "Körande sajt"];
    return (
      <Group title="I en riktig generering">
        <ol className="init-list">
          {phases.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ol>
        <p className="init-note">Beskrivet steg. Provläget stannar vid byggunderlaget.</p>
        {id === "verify" && <CustomerGuideEvidence />}
        {id === "verify" && catalog && <PolicyGuide sheet={catalog} />}
        {id === "preview" && <CustomerRunEvidence />}
      </Group>
    );
  }
  if (!plan && id === "brief") return <BriefPaths />;
  if (!plan && archive)
    return (
      <>
        {id === "reference" && catalog && (
          <TemplateDecisionExamples examples={catalog.templateExamples} />
        )}
        {archive}
      </>
    );
  if (!plan && browsing)
    return (
      <>
        {browsing}
        {id === "scaffold" && catalog && <PolicyGuide sheet={catalog} />}
      </>
    );
  if (!plan && id === "dossiers" && library) return library;
  if (!plan && id === "package" && catalog)
    return (
      <>
        <BudgetEvidence example={catalog.budgetExample} />
        {packageInventory}
        {componentPalette}
        <ComponentLibrary sheet={catalog} />
        <PolicyGuide sheet={catalog} />
      </>
    );
  if (!plan)
    return (
      <p className="init-note">Starta en genomgång från Beställning för att se utfallet här.</p>
    );
  switch (id) {
    case "hint":
      return (
        <>
          <Group title="Förmatchning från beställarens text">
            <code>{plan.hint.scaffold ?? "Ingen"}</code>
          </Group>
          <Group title="Variant som stiltips">
            <code>{plan.hint.variant ?? "Ingen"}</code>
          </Group>
          <p className="init-note">Förmatchningen ovan gäller prompten med automatiska byggval.</p>
        </>
      );
    case "brief":
      return (
        <>
          <Group
            title={
              plan.briefSource === "imported"
                ? "Importerad brief"
                : plan.briefSource === "example"
                  ? "Exempelbrief"
                  : "Prompt utan brief"
            }
          >
            <p>
              {plan.brief
                ? plan.brief.oneSentencePitch ||
                  plan.brief.projectTitle ||
                  "Den inlästa briefen innehåller följande fält."
                : "Ingen Deep Brief är inläst. Canvasen använder råtexten för planeringen."}
            </p>
            {plan.brief && <Tokens values={Object.keys(plan.brief)} />}
          </Group>
          <BriefPaths />
        </>
      );
    case "scaffold":
      return (
        <>
          {plan.scaffold?.modeComparison && (
            <ScaffoldModeComparison comparison={plan.scaffold.modeComparison} />
          )}
          {browsing}
          <label>
            Prova scaffold
            <select
              value={scaffoldId}
              disabled={busy}
              onChange={(e) => onChoice(e.target.value, "")}
            >
              <option value="">Auto · {plan.scaffoldMatch?.selectedScaffold ?? "ingen"}</option>
              {plan.scaffoldOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <Group title="Automatiskt scaffoldförslag">
            <ul className="init-ranking">
              {plan.scaffoldMatch?.topCandidates.map((c) => (
                <li key={c.id}>
                  <code>{c.id}</code>
                  <span>{c.score.toLocaleString("sv-SE", { maximumFractionDigits: 2 })} / 1</span>
                </li>
              ))}
            </ul>
          </Group>
          {plan.scaffold && (
            <>
              <Group title={plan.scaffold.label}>
                <p>{plan.scaffold.description}</p>
              </Group>
              <details>
                <summary>{plan.scaffold.files.length} startfiler</summary>
                <Tokens values={plan.scaffold.files} />
              </details>
              {plan.scaffold.features.length > 0 && (
                <Group title="Det här ingår">
                  <Tokens values={plan.scaffold.features} />
                </Group>
              )}
              {plan.scaffold.qualityChecklist.length > 0 && (
                <details>
                  <summary>Scaffoldens kvalitetskrav</summary>
                  <ul className="init-list">
                    {plan.scaffold.qualityChecklist.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </details>
              )}
              {catalog && <PolicyGuide sheet={catalog} />}
              <Group title="Användning i modellprompten">
                <code>{plan.scaffold.serializeMode}</code>
              </Group>
            </>
          )}
        </>
      );
    case "pages":
      return (
        <Group title={stageEvidence.pages.question!}>
          <PagePlan plan={plan} sketch={sketch} onSketch={onSketch} />
        </Group>
      );
    case "dossiers":
      return (
        <>
          {catalog && <DossierDecision dossiers={plan.dossiers} items={catalog.dossiers} />}
          {library}
          <Group title="Begärda via ditt katalogval">
            <Tokens
              values={plan.dossiers.requestedIds ?? []}
              empty="Inga byggblock tillagda via katalogen."
            />
          </Group>
          <Group title="Valda i designsteget">
            {plan.dossiers.selected.length ? (
              <ul className="init-list">
                {plan.dossiers.selected.map((d) => (
                  <li key={d.id}>
                    <strong>{d.label}</strong>
                    <small>
                      {d.id} · {d.kind} · {reasonNames[d.reason] ?? d.reason}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                {plan.dossiers.available
                  ? "Inget dossier valdes för detta underlag."
                  : "Dossierurvalet är otillgängligt i denna plan."}
              </p>
            )}
          </Group>
          <Group title="Uppskjutet till integrationssteget">
            <Tokens values={plan.dossiers.deferred} empty="Inga uppskjutna funktioner." />
            {plan.dossiers.deferred.length > 0 && (
              <>
                <small>Leverantörs-id som följer med till F3</small>
                <Tokens
                  values={plan.dossiers.deferredIds ?? []}
                  empty="Funktionen är uppskjuten. Leverantören kan bestämmas i integrationssteget."
                />
              </>
            )}
          </Group>
          {plan.dossiers.unmatched.length > 0 && (
            <Group title="Utan valt dossier">
              <Tokens values={plan.dossiers.unmatched} />
            </Group>
          )}
          {plan.dossiers.alternatives.length > 0 && (
            <details>
              <summary>Kandidater utanför urvalet</summary>
              <Tokens values={plan.dossiers.alternatives.map((a) => a.capability + " → " + a.id)} />
            </details>
          )}
        </>
      );
    case "variant":
      return (
        <>
          {browsing}
          <label>
            Prova variant
            <select
              value={variantId}
              disabled={busy || !plan.variantOptions.length}
              onChange={(e) => onChoice(scaffoldId, e.target.value)}
            >
              <option value="">Auto · {plan.variantMatch.finalId ?? "ingen"}</option>
              {plan.variantOptions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          {plan.variant ? (
            <>
              <VariantPromptPreview block={plan.variant.promptBlock} />
              <Group title={plan.variant.label + " i katalogen"}>
                <p>{plan.variant.motif}</p>
                <small>
                  {plan.variant.colorMode} ·{" "}
                  {variantId
                    ? "ditt val"
                    : (reasonNames[plan.variantMatch.source] ?? plan.variantMatch.source)}
                </small>
              </Group>
              <Group title="Typografi">
                <Tokens values={plan.variant.fontPairings.map((f) => f.heading + " / " + f.body)} />
              </Group>
              <Group title="Layoutförslag i katalogen">
                <ul className="init-list">
                  {plan.variant.layouts.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </Group>
            </>
          ) : (
            <p>Den här scaffolden saknar registrerade varianter.</p>
          )}
        </>
      );
    case "reference":
      return (
        <>
          <Group title="Vald inspiration i den lokala provplanen">
            {plan.reference ? (
              <>
                <strong>{plan.reference.title}</strong>
                <small>
                  {plan.reference.category} · {plan.reference.id}
                </small>
                <a href={plan.reference.still} target="_blank" rel="noreferrer">
                  Öppna mallens stillbild ↗
                </a>
              </>
            ) : (
              <strong>Ingen mall vald</strong>
            )}
          </Group>
          <p>{plan.templateDecision.reason}</p>
          {catalog && <TemplateDecisionExamples examples={catalog.templateExamples} />}
          {archive}
          <Group title="Variantens registrerade kandidater">
            <Tokens values={plan.variant?.templates ?? []} />
          </Group>
        </>
      );
    case "addendum":
      return (
        <>
          {archive}
          <Group
            title={plan.addendum ? addendumNames[plan.addendum.state] : "Ingen inspirationsmall"}
          >
            <Tokens
              values={plan.addendum?.paths ?? []}
              empty="Inga strukturutdrag är tillgängliga för detta val."
            />
          </Group>
        </>
      );
    case "package":
      return (
        <>
          {catalog && <BudgetEvidence example={catalog.budgetExample} />}
          {packageInventory}
          {componentPalette}
          {catalog && (
            <>
              <PolicyGuide sheet={catalog} />
              <ComponentLibrary sheet={catalog} intents={plan.uiRecipeIntents} />
            </>
          )}
          <Group title="Beräknat BuildSpec">
            <dl className="init-pairs">
              {Object.entries(plan.buildSpec).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </Group>
          <p className="init-note">
            JSON-vyn samlar provets beslut. Promptbudget, modellutdata och levererade filer hör till
            en riktig körning.
          </p>
        </>
      );
    default:
      return null;
  }
}
