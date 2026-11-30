import type { InitSheet } from "../../lib/atlas/init-sheet";
import { initCustomerStudy } from "./init-evidence";
import { SourceLink } from "./source-link";

export function CustomerRunEvidence() {
  return (
    <details className="sf-policy">
      <summary>Vad fick besökaren i de provade kundbyggena?</summary>
      <dl>
        {initCustomerStudy.observations.map(([name, outcome]) => (
          <div key={name}><dt>{name}</dt><dd>{outcome}</dd></div>
        ))}
      </dl>
      <p>Öppna rapporten för beställning, filrevision, skickat material och besökarprov.</p>
      <SourceLink path={initCustomerStudy.report} />
      <p>
        Byggmotorns historiska expertbetyg var 7,1 av 10. I sex kundprov gick det även att
        mäta enskilda besökarhandlingar. Omloppsverkstan fick exempelvis 9 av 10 i Cursors
        bedömning trots att besökaren fastnade i orderdetaljen.{" "}
        <SourceLink path="docs/plans/active/2026-11-30-initgenerering/prov/granskning-av-byggmotorn.md" />
      </p>
    </details>
  );
}

export function BriefPaths() {
  return (
    <section className="sf-insights" aria-label="Briefens tre vägar">
      <h4>Varifrån kom briefen?</h4>
      <dl className="init-brief-paths">
        <dt>Redan i beställningen</dt>
        <dd>
          Klienten kan hämta en brief före serverns förmatchning. En cacheträff återanvänder den
          sparade briefen. I Network visar <code>X-Brief-Cache: hit</code> den vägen.
        </dd>
        <dt>Skapad på servern</dt>
        <dd>
          Om brief saknas och automatiken tillåter det får briefmodellen förmatchningens
          stilförslag. Orkestreringen kan sedan välja en annan scaffold eller variant.
        </dd>
        <dt>Enbart prompt</dt>
        <dd>
          Om automatiken avstår eller inget underlag kommer tillbaka kan motorn fortsätta med
          beställarens text.
        </dd>
      </dl>
      <SourceLink path="src/app/api/ai/brief/route.ts" />
      <br />
      <SourceLink path="src/lib/api/engine/chats/create-chat-stream-post.ts" />
    </section>
  );
}

export function TemplateDecisionExamples({
  examples,
}: {
  examples: InitSheet["templateExamples"];
}) {
  return (
    <details className="sf-policy" data-template-probes="">
      <summary>Tre beställningar genom mallväljaren</summary>
      <p>Samma tre beställningar räknas genom motorns väljare när vyn skapas.</p>
      <ul>
        {examples.map((item) => (
          <li key={item.prompt}>
            <q>{item.prompt}</q> → <strong>{item.title ?? "Ingen mall"}</strong>
            <br />
            <code>
              {item.scaffold}/{item.variant}
            </code>
            <br />
            {item.reason}
          </li>
        ))}
      </ul>
      <SourceLink path="src/lib/gen/scaffold-variants/template-inspiration.ts" />
      <p>
        Följ vilka val som använder ord, semantisk likhet eller en modell och var en
        modell kan jämföras med dagens väljare.{" "}
        <SourceLink path="docs/plans/active/2026-11-30-initgenerering/prov/ordmatchning-och-modellval.md" />
      </p>
    </details>
  );
}

export function VariantPromptPreview({ block, prompt }: { block: string; prompt?: string }) {
  return (
    <details className="sf-policy" data-variant-prompt="">
      <summary>Vilka av variantens stilråd följer med?</summary>
      {prompt && (
        <p>
          <q>{prompt}</q>
        </p>
      )}
      <p>
        Så här formulerar motorn variantens text för beställningen före promptbudgeteringen.
        Katalogkortet visar variantens ursprungliga råd.
      </p>
      <pre className="sf-tree" lang="en">
        {block}
      </pre>
      <SourceLink path="src/lib/gen/system-prompt/sections/scaffold-stack.ts" />
    </details>
  );
}

export function BudgetEvidence({ example }: { example: InitSheet["budgetExample"] }) {
  return (
    <details className="sf-policy" data-budget-example="">
      <summary>Vilken text nådde modellen?</summary>
      <p>
        Här packar motorns budgetfunktion tre exempeltexter inom {example.budget} uppskattade
        tokens. En verklig körning har sin egen budget.
      </p>
      <dl>
        <dt>Helt block</dt>
        <dd>
          <code>{example.full.join(", ") || "—"}</code>
        </dd>
        <dt>Kortat block</dt>
        <dd>
          <code>{example.truncated.join(", ") || "—"}</code>
        </dd>
        <dt>Bortvalt block</dt>
        <dd>
          <code>{example.dropped.join(", ") || "—"}</code>
        </dd>
      </dl>
      <p>
        I versionstelemetrins <code>meta.dynamicContextPruning</code> visar{" "}
        <code>truncatedBlockKeys</code> vilka behållna block som kortades. Saknas fältet i ett äldre
        kvitto är deras längd okänd. Bildindata har ett separat kvitto.
      </p>
      <SourceLink path="src/lib/gen/tokens.ts" />
    </details>
  );
}
