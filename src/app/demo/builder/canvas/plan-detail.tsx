import { Image as ImageIcon, Video } from "lucide-react";
import type { ReactNode } from "react";
import type { InitPlan } from "./inspect-init";
import type { StageId } from "./stages";

export type PageSketch = Record<string, { heading?: string; media?: string }>;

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

function PagePlan({
  plan,
  sketch,
  onSketch,
}: {
  plan: InitPlan;
  sketch: PageSketch;
  onSketch: (key: string, change: PageSketch[string]) => void;
}) {
  return (
    <>
      <p className="init-note">
        Ruttplan från {plan.routes.provenance.sources.join(" + ")}. Placeringen är din lokala skiss.
      </p>
      {plan.routes.routes.map((route) => {
        const page = plan.brief?.pages?.find((p) => p.path === route.path);
        const sections = page?.sections ?? [];
        return (
          <details className="init-route" key={route.path} open={route.path === "/" || undefined}>
            <summary>
              {page?.name ?? route.name} <code>{route.path}</code>
            </summary>
            <p>{page?.purpose || route.intent}</p>
            {(sections.length ? sections : [{ type: "custom", heading: "", bullets: [] }]).map(
              (section, index) => {
                const key = route.path + "#" + index;
                const row = sketch[key];
                const heading = row?.heading ?? section.heading;
                const mediaIcon = row?.media?.startsWith("Video") ? (
                  <Video size={20} />
                ) : (
                  <ImageIcon size={20} />
                );
                const mediaSlot = row?.media && row.media !== "Ingen media" && (
                  <span className="init-wireframe-media">
                    {mediaIcon}
                    {row.media.split(" ")[0]}
                  </span>
                );
                return (
                  <div className="init-section" key={key}>
                    <span className="init-kicker">
                      {sections.length ? section.type : "Egen sektion"}
                    </span>
                    <label>
                      Rubrik
                      <input
                        value={heading}
                        placeholder="Skriv en provrubrik"
                        onChange={(e) => onSketch(key, { heading: e.target.value })}
                      />
                    </label>
                    {section.bullets.length > 0 && <p>{section.bullets.join(" · ")}</p>}
                    <label>
                      Medieplacering
                      <select
                        value={row?.media ?? ""}
                        onChange={(e) => onSketch(key, { media: e.target.value })}
                      >
                        <option value="">Öppen i skissen</option>
                        {[
                          "Bild före rubrik",
                          "Bild efter rubrik",
                          "Video före rubrik",
                          "Video efter rubrik",
                          "Ingen media",
                        ].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    {row?.media && (
                      <figure
                        className="init-wireframe"
                        aria-label={"Sektionsskiss för " + (heading || "rubrik")}
                      >
                        <figcaption>Din sektionsskiss</figcaption>
                        {row.media.endsWith("före rubrik") && mediaSlot}
                        <strong>{heading || "Din rubrik"}</strong>
                        {row.media.endsWith("efter rubrik") && mediaSlot}
                      </figure>
                    )}
                  </div>
                );
              },
            )}
          </details>
        );
      })}
      {plan.brief?.imagery && (
        <Group title="Briefens bildmotiv">
          <Tokens values={plan.brief.imagery.suggestedSubjects} />
        </Group>
      )}
    </>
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
  sketch,
  onSketch,
}: {
  id: StageId;
  plan: InitPlan | null;
  scaffoldId: string;
  variantId: string;
  busy: boolean;
  onChoice: (scaffold: string, variant: string) => void;
  sketch: PageSketch;
  onSketch: (key: string, change: PageSketch[string]) => void;
}) {
  if (id === "agent")
    return (
      <Group title="Möjliga utfall">
        <ul className="init-list">
          <li>Fråga eller förslag → svar i chatten.</li>
          <li>Godkänd byggorder → prompt, etikett och motivering till byggmotorn.</li>
          <li>Snabbändring av en befintlig version → separat filändring.</li>
        </ul>
        <p className="init-note">OpenClaw är vilande i canvasen.</p>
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
      </Group>
    );
  }
  if (!plan)
    return (
      <p className="init-note">Starta en genomgång från Beställning för att se utfallet här.</p>
    );
  switch (id) {
    case "hint":
      return (
        <>
          <Group title="Scaffold före briefen">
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
              {plan.brief?.oneSentencePitch ??
                "Ingen Deep Brief är inläst. Canvasen använder råtexten för planeringen."}
            </p>
            {plan.brief && <Tokens values={Object.keys(plan.brief)} />}
          </Group>
          <p className="init-note">
            I Network kan du öppna svaret från POST /api/ai/brief. I init-anropet kan briefen redan
            följa med i metadata. En serverbrief skapas inuti strömanropet.
          </p>
        </>
      );
    case "scaffold":
      return (
        <>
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
          <Group title="Matchning med nyckelord">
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
              <Group title="Användning i modellprompten">
                <code>{plan.scaffold.serializeMode}</code>
              </Group>
            </>
          )}
        </>
      );
    case "pages":
      return <PagePlan plan={plan} sketch={sketch} onSketch={onSketch} />;
    case "dossiers":
      return (
        <>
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
              <Group title={plan.variant.label}>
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
              <Group title="Layoutförslag">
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
          <Group title="Vald inspiration">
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
              <p>Ingen behörig mall för denna variant.</p>
            )}
          </Group>
          <Group title="Variantens källmallar">
            <Tokens values={plan.variant?.templates ?? []} />
          </Group>
        </>
      );
    case "addendum":
      return (
        <Group
          title={plan.addendum ? addendumNames[plan.addendum.state] : "Ingen inspirationsmall"}
        >
          <Tokens
            values={plan.addendum?.paths ?? []}
            empty="Inga strukturutdrag är tillgängliga för detta val."
          />
        </Group>
      );
    case "package":
      return (
        <>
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
