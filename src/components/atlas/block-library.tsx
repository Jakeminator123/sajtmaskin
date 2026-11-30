import type { InitSheet } from "../../lib/atlas/init-sheet";
import type { RecipeSearchIntent } from "../../lib/gen/data/shadcn-recipe-search";
import { SourceLink } from "./source-link";

type Dossier = InitSheet["dossiers"][number];

function DossierFiles({ entry }: { entry: Dossier }) {
  return (
    <details className="sf-dossier-detail">
      <summary>Manifest och {entry.files.length} filer</summary>
      <p>{entry.summary}</p>
      <p>
        <code>{entry.id}</code> · förmåga <code>{entry.capability}</code> · grundregel{" "}
        <code>{entry.fidelity}</code>
      </p>
      <p>
        {entry.mutedInDesign
          ? "Designpolicyn skjuter upp förmågan till integrationsfasen F3."
          : "Förmågan är valbar i designfasen F2."}{" "}
        {entry.requiresF3
          ? "Manifestet har serverfiler eller kräver en nyckel vid bygge."
          : "Manifestet har varken serverfiler eller obligatorisk byggnyckel."}
      </p>
      <ul>
        {entry.files.map((file) => (
          <li key={file.path}>
            <code>{file.path}</code> · {file.mode}
          </li>
        ))}
      </ul>
      {entry.exposes.length > 0 && (
        <p>
          Publika delar ·{" "}
          {entry.exposes.map((item) => item.name + " (" + item.type + ")").join(", ")}
        </p>
      )}
      <SourceLink path={"data/dossiers/" + entry.kind + "/" + entry.id + "/manifest.json"} />
    </details>
  );
}

export function DossierLibrary({
  items,
  requested = [],
  onApply,
  busy = false,
}: {
  items: Dossier[];
  requested?: string[];
  onApply?: (ids: string[]) => void;
  busy?: boolean;
}) {
  const groups = (["soft", "hard"] as const).map((kind) => ({
    kind,
    items: items.filter((entry) => entry.kind === kind),
  }));
  const listing = groups.map((group) => (
    <details key={group.kind} className="sf-block-group">
      <summary>
        {group.kind === "soft" ? "Gränssnitt och interaktion" : "Tjänster och integrationer"} ·{" "}
        {group.kind} · {group.items.length}
      </summary>
      <ul>
        {group.items.map((entry) => (
          <li key={entry.id} data-dossier={entry.id}>
            {onApply ? (
              <label>
                <input
                  type="checkbox"
                  name="dossier"
                  value={entry.id}
                  defaultChecked={requested.includes(entry.id)}
                />{" "}
                <strong>{entry.label}</strong>
              </label>
            ) : (
              <strong>{entry.label}</strong>
            )}
            <small>
              {entry.dependencies.length
                ? "Npm-paket i manifestet · " + entry.dependencies.join(", ")
                : "Manifestet anger inga npm-paket."}
            </small>
            <DossierFiles entry={entry} />
          </li>
        ))}
      </ul>
    </details>
  ));
  return (
    <section className="sf-library" aria-label="Dossierbibliotek">
      <p>
        {items.length} registrerade funktionspaket. En begärd funktion kan ha flera leverantörer.
        Motorn väger även in briefen, promptens ord och byggfasen.
      </p>
      {onApply ? (
        <form
          key={requested.join("|")}
          onSubmit={(event) => {
            event.preventDefault();
            onApply(new FormData(event.currentTarget).getAll("dossier").map(String));
          }}
        >
          <fieldset disabled={busy}>
            <legend>Välj byggblock till provplanen</legend>
            {listing}
            <button type="submit" className="sf-action">
              Prova valda byggblock
            </button>
          </fieldset>
        </form>
      ) : (
        listing
      )}
    </section>
  );
}

const intentTypes: Record<RecipeSearchIntent["kind"], string> = {
  capability: "förmåga",
  keyword: "promptord",
  section: "sektion",
  effect: "effekt",
};

export function ComponentLibrary({
  sheet,
  intents,
}: {
  sheet: Pick<InitSheet, "communityRegistries" | "componentModules">;
  intents?: RecipeSearchIntent[];
}) {
  const modules = sheet.componentModules;
  return (
    <details className="sf-components">
      <summary>Komponenter och möjliga UI-recept</summary>
      <p>
        På varje scaffoldkort syns de UI-moduler som dess startfiler importerar. Byggmotorn kan
        dessutom söka efter recept i shadcn och anslutna communityregister.
      </p>
      <details>
        <summary>{sheet.communityRegistries.length} anslutna communityregister</summary>
        <ul>
          {sheet.communityRegistries.map((registry) => (
            <li key={registry.namespace}>
              <strong>{registry.namespace}</strong>
              {registry.description && <p lang="en">{registry.description}</p>}
              {registry.itemNames.length > 0 && (
                <details>
                  <summary>{registry.itemNames.length} lokalt kända receptnamn</summary>
                  <p>{registry.itemNames.join(", ")}</p>
                </details>
              )}
            </li>
          ))}
        </ul>
        <SourceLink path="config/community-registries.json" />
      </details>
      {intents && (
        <div>
          <h4>Sökningar för den här provplanen</h4>
          <p>Räknas ut lokalt från förmågor och prompt. Hämtning av recept är avstängd i provet.</p>
          {intents.length > 0 ? (
            <ul>
              {intents.map((item, i) => (
                <li key={i}>
                  <strong>{item.query}</strong> · {intentTypes[item.kind]}
                  <small lang="en">{item.reason}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p>Inga sökord från denna beställning.</p>
          )}
        </div>
      )}
      <details>
        <summary>
          {modules.length} kända shadcn-moduler · {modules.reduce((n, m) => n + m.names.length, 0)}{" "}
          exportnamn
        </summary>
        <p>
          Registret används för promptens importvägar och efterkontroll. Öppna en modul för att se
          delarna som hör till den.
        </p>
        <div className="sf-modules">
          {modules.map((m) => (
            <details key={m.path}>
              <summary>
                <code>{m.path}</code>
              </summary>
              <p>{m.names.join(", ")}</p>
            </details>
          ))}
        </div>
      </details>
      <p>
        <SourceLink path="src/lib/gen/data/shadcn-components.ts" />
        <br />
        <SourceLink path="src/lib/gen/data/shadcn-recipe-search.ts" />
      </p>
    </details>
  );
}
