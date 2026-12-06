import type { InitSheet } from "../../lib/atlas/init-sheet";
import type { PendingDossierPreview } from "../../lib/atlas/pending-dossier-preview";
import { SourceLink } from "./source-link";

type CatalogItem = Pick<InitSheet["dossiers"][number], "id" | "label" | "capability">;

type DossierResult = {
  available: boolean;
  requestedIds?: string[];
  selected: { id: string }[];
  deferred: string[];
  deferredIds?: string[];
  pendingForEmptyVersion?: PendingDossierPreview;
};

function describeDecision(id: string, items: CatalogItem[], dossiers: DossierResult): string {
  if (!dossiers.available) return "Urvalet är otillgängligt i denna provplan.";
  if (dossiers.selected.some((entry) => entry.id === id)) {
    return "Valt i designsteget F2.";
  }
  const deferredIds = dossiers.deferredIds ?? [];
  if (deferredIds.includes(id)) return `F2 lämnar vidare dossier-id ${id} till F3.`;

  const capability = items.find((entry) => entry.id === id)?.capability;
  if (capability && dossiers.deferred.includes(capability)) {
    const sibling = items.find(
      (entry) => entry.capability === capability && deferredIds.includes(entry.id),
    );
    if (sibling) return `Utanför urvalet. F2 lämnar vidare ${sibling.label} (${sibling.id}).`;
    return `Förmågan ${capability} följer med till F3 utan fast dossier-id.`;
  }
  return "Utanför urvalet i denna provplan.";
}

export function DossierDecision({
  dossiers,
  items,
}: {
  dossiers: DossierResult;
  items: CatalogItem[];
}) {
  const requested = dossiers.requestedIds ?? [];
  const expected = dossiers.pendingForEmptyVersion;
  if (!requested.length && !expected?.length) return null;
  const requestedCapabilities = new Set(
    items.filter((entry) => requested.includes(entry.id)).map((entry) => entry.capability),
  );
  const otherCapabilities = dossiers.deferred.filter((cap) => !requestedCapabilities.has(cap));

  return (
    <section className="sf-library" aria-label="Utfall för begärda byggblock">
      {requested.length > 0 && (
        <>
          <h4>Utfall för begärda byggblock</h4>
          <ul>
            {requested.map((id) => (
              <li key={id}>
                <strong>{items.find((entry) => entry.id === id)?.label ?? id}</strong>
                <small>{describeDecision(id, items, dossiers)}</small>
              </li>
            ))}
          </ul>
          {otherCapabilities.length > 0 && (
            <p>
              Motorn skjuter också upp {otherCapabilities.join(", ")} från det samlade
              byggunderlaget. Dessa förmågor tillkom utöver dina katalogval.
            </p>
          )}
        </>
      )}
      {expected && (
        <>
          <h4>F3:s dossierförslag för en tom version</h4>
          <p>
            Integrationsstegets väljare får provplanens förmågor, dossier-id och leverantörskontrakt
            samt noll versionsfiler. Vid ett riktigt bygge kontrolleras även designversionens
            befintliga kod och om integrationerna är redo att byggas.
          </p>
          {expected.length ? (
            <ul>
              {expected.map((entry) => (
                <li key={entry.id}>
                  <strong>{entry.label}</strong> · <code>{entry.id}</code>
                  <small>
                    {entry.capability}
                    {entry.providers.length > 0 && " · " + entry.providers.join(", ")}
                  </small>
                </li>
              ))}
            </ul>
          ) : (
            <p>Väljaren föreslår inga integrationsblock för denna tomma version.</p>
          )}
          <SourceLink path="src/lib/gen/dossiers/pending-integrations.ts" />
        </>
      )}
    </section>
  );
}
