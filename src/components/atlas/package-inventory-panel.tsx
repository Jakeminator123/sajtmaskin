import type { AtlasPackageInventory } from "../../lib/atlas/package-inventory";
import type { InitSheet } from "../../lib/atlas/init-sheet";
import { SourceLink } from "./source-link";

type Dossier = InitSheet["dossiers"][number];

function PackageVersions({
  inventory,
  group,
}: {
  inventory: AtlasPackageInventory;
  group: "runtime" | "dev";
}) {
  const project = new Map(inventory.project[group].map((p) => [p.name, p.version]));
  const guest = new Map(inventory.flyGuest[group].map((p) => [p.name, p.version]));
  const names = Array.from(new Set([...project.keys(), ...guest.keys()])).sort();
  return (
    <details className="pk-versions">
      <summary>
        {group === "runtime" ? "Körtidsberoenden" : "Utveckling och bygge"} · {names.length} paket
      </summary>
      <div className="sf-table">
        <table>
          <caption>Direkta versioner i respektive manifest</caption>
          <thead>
            <tr>
              <th scope="col">npm-paket</th>
              <th scope="col">Kundprojektets bas</th>
              <th scope="col">Fly-bildens bas</th>
            </tr>
          </thead>
          <tbody>
            {names.map((name) => (
              <tr key={name}>
                <th scope="row">
                  <code>{name}</code>
                </th>
                <td>{project.get(name) ?? "—"}</td>
                <td>{guest.get(name) ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function PackageInventoryPanel({
  inventory,
  dossiers,
  requested = [],
  onRequest,
  busy,
}: {
  inventory: AtlasPackageInventory;
  dossiers: Dossier[];
  requested?: string[];
  onRequest?: (ids: string[]) => void;
  busy?: boolean;
}) {
  const packages = new Map<string, Dossier[]>();
  for (const entry of dossiers) {
    for (const name of new Set(entry.dependencies)) {
      const matches = packages.get(name) ?? [];
      matches.push(entry);
      packages.set(name, matches);
    }
  }
  return (
    <section className="pk-inventory" aria-label="Kundprojektets paket och Fly-preview">
      <h3>Paket i kundprojektet och på Fly</h3>
      <p>
        Kundprojektets bas anger beroendena för Sajtmaskins vanliga Next.js-projekt. Fly-gästens
        byggrecept förbereder en egen paketcache för att korta starttiden. Ett bibliotek blir
        synligt för besökaren när sajten använder det.
      </p>
      <details className="pk-versions">
        <summary>Vad händer när en Fly-preview startar?</summary>
        <ol>
          <li>
            Gästen kan återanvända arbetsytans installerade paket när manifestets och låsfilernas
            fingeravtryck matchar.
          </li>
          <li>
            För en ny arbetsyta prövas bildens förberedda <code>node_modules</code>. En exakt träff
            kan spara installationen.
          </li>
          <li>
            Vid avvikelse körs projektets pakethanterare. npm kan använda paket som redan ligger i
            bildens nedladdningscache. Förvärmning kan starta medan modellen arbetar.
          </li>
        </ol>
        <p>
          I referensprovet den 29 november 2026 fick standardprojektet och Fly-bildens paket olika
          fingeravtryck. Då behövs installation i en ny arbetsyta även om nästan alla paket har
          samma version. Provet mätte ingen starttid.
        </p>
        <p>
          <SourceLink path="preview-host/src/runtime/machine-runtime.js" />
          <br />
          <SourceLink path="src/lib/gen/preview/preview-prewarm.ts" />
        </p>
      </details>
      <PackageVersions inventory={inventory} group="runtime" />
      <PackageVersions inventory={inventory} group="dev" />
      <details className="pk-versions">
        <summary>Från npm-paket till funktionsval</summary>
        <p>
          Öppna ett paket för att se vilka byggblock som uttryckligen använder det. Ett val här
          begär funktionen. Dossiersteget visar vad som följer med nu och vad som väntar på
          integration.
        </p>
        <div className="pk-choices">
          {[...packages.entries()]
            .sort(([a], [b]) => a.localeCompare(b, "en"))
            .map(([name, entries]) => (
              <details key={name} data-package-choice={name}>
                <summary>
                  <code>{name}</code>
                </summary>
                <ul>
                  {entries.map((entry) => (
                    <li key={entry.id}>
                      <div>
                        <strong>{entry.label}</strong>
                        <small>
                          {entry.id} ·{" "}
                          {entry.mutedInDesign ? "Förmågan skjuts upp till F3" : "Valbar i F2"}
                        </small>
                      </div>
                      {onRequest && (
                        <button
                          className="sf-action"
                          type="button"
                          disabled={busy || requested.includes(entry.id)}
                          onClick={() => onRequest([...requested, entry.id])}
                        >
                          {requested.includes(entry.id) ? "Redan begärt" : "Prova " + entry.label}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
        </div>
      </details>
      <p className="pk-sources">
        <SourceLink path={inventory.project.source} />
        <br />
        <SourceLink path={inventory.flyGuest.source} />
      </p>
    </section>
  );
}
