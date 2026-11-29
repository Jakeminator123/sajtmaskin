import type { ScaffoldModeComparisonData } from "@/lib/atlas/scaffold-mode-comparison";

const labels = {
  inspirational: {
    title: "Friare sidlayout",
    use: "För en startsida där briefen ska styra vilka sektioner som behövs och i vilken ordning de kommer. Modellen får bland annat layout- och temafiler som stöd.",
  },
  structural: {
    title: "Behåll grundstrukturen",
    use: "För en vald butik eller app där varukorgen, arbetsytan eller de planerade undersidorna ska följa med. Modellen får filträdet och kontrakt för utvalda filer. Färg och innehåll kan anpassas.",
  },
} as const;

const formatNumber = new Intl.NumberFormat("sv-SE");

export function ScaffoldModeComparison({ comparison }: { comparison: ScaffoldModeComparisonData }) {
  const { actualMode, actualContextChars } = comparison;
  return (
    <section className="sf-insights" aria-label="Jämför scaffoldlägen">
      <header>
        <h3>Jämför scaffoldlägen för {comparison.scaffoldLabel}</h3>
        <p>
          {actualMode ? (
            <>
              Motorn valde <strong>{labels[actualMode].title}</strong> i det lokala fallet.
            </>
          ) : (
            "I det här exemplet visas båda lägena som lokala prov."
          )}
          {actualContextChars !== null && (
            <> Motorns scaffoldtext är {formatNumber.format(actualContextChars)} tecken.</>
          )}
        </p>
        <p>
          Öppna lägena för att se vad modellen får. Båda proven använder samma ruttplan och en
          jämförelsebudget på {formatNumber.format(comparison.comparisonBudgetChars)} tecken.
          {comparison.plannedRoutes.length > 0 && (
            <>
              {" "}
              Ruttplanen innehåller <code>{comparison.plannedRoutes.join(", ")}</code>.
            </>
          )}
        </p>
      </header>
      {comparison.samples.map((sample) => (
        <details key={sample.mode} data-scaffold-mode={sample.mode}>
          <summary>
            <strong>{labels[sample.mode].title}</strong> · <code>{sample.mode}</code>
          </summary>
          <p>{labels[sample.mode].use}</p>
          <small>
            {actualMode === sample.mode ? "Samma läge som motorns val" : "Jämförelsefall"}
            {" · "}
            {formatNumber.format(sample.chars)} tecken scaffoldtext med jämförelsebudgeten
          </small>
          {sample.directive && <blockquote lang="en">{sample.directive}</blockquote>}
          {sample.fileEvidence.length > 0 && (
            <>
              <p>Exempel på filrubriker i prompten</p>
              <ul>
                {sample.fileEvidence.map((line) => (
                  <li key={line}>
                    <code>{line}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
      ))}
      <details>
        <summary>Vad har tidigare byggen visat?</summary>
        <p>
          I augusti hade tre webbscaffolds samma delade startsektion. De fick olika kompositioner
          när startfilerna ändrades. I september gav en låst appscaffold ändå en vanlig
          landningssida i ett dokumenterat bygge. Då skärptes instruktionen för uttryckligen valda
          appar och butiker.
        </p>
        <p>
          De körningarna mäter olika fel. De ger ingen jämförbar träffprocent för lägena eller för
          mobilanpassning över tid.
        </p>
        <p>
          <a
            href="https://github.com/Jakeminator123/sajtmaskin/pull/1093"
            target="_blank"
            rel="noreferrer"
          >
            Startsektionerna i augusti
          </a>
          {" · "}
          <a
            href="https://github.com/Jakeminator123/sajtmaskin/pull/1425"
            target="_blank"
            rel="noreferrer"
          >
            Appscaffolden i september
          </a>
        </p>
      </details>
    </section>
  );
}
