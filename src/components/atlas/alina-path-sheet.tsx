import Link from "next/link";
import type { ReactNode } from "react";
import { ALINA_REGISTER_PATH, type AlinaPathOption, type AlinaPathSheet, type AlinaPathStep } from "@/lib/atlas/alina-path";
import { ALINA_BUILD_ANSWER_MAX } from "@/lib/kostnadsfri/alina-build-guide";
import { SourceLink } from "./source-link";

/**
 * «Alinas väg till byggaren» (`/atlas/alina`). Server-rendered: every value
 * comes from `buildAlinaPathSheet`, computed for this request. Only the source
 * links are client components (they read the revision from the provider).
 */

function Chips({ id, label, options }: { id: string; label: string; options: AlinaPathOption[] }) {
  return (
    <div className="vag-chipgroup" role="group" aria-labelledby={id}>
      <span className="vag-chiplabel" id={id}>
        {label}
      </span>
      <ul>
        {options.map((option) => (
          <li key={option.id || "grund"}>
            <Link
              href={option.href}
              prefetch={false}
              scroll={false}
              className="vag-chip"
              aria-current={option.selected ? "true" : undefined}
            >
              {option.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Pre({ id, label, children }: { id: string; label: string; children: string }) {
  return (
    <figure className="vag-pre">
      <figcaption id={id}>{label}</figcaption>
      <pre tabIndex={0} aria-labelledby={id}>
        {children}
      </pre>
    </figure>
  );
}

function Mark({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "accent" | "chosen" }) {
  return <span className={`vag-mark vag-mark-${tone}`}>{children}</span>;
}

function StepContent({ step }: { step: AlinaPathStep }) {
  switch (step.id) {
    case "mejl":
      return (
        <ol className="vag-route">
          {step.routes.map((route) => (
            <li key={route.path}>
              <span>{route.label}</span>
              <code>{route.path}</code>
            </li>
          ))}
        </ol>
      );
    case "forslag":
      return (
        <>
          <h3>Alinas hälsning</h3>
          {step.intro.lines.map((line) => (
            <p key={line} className="vag-quote">
              {line}
            </p>
          ))}
          <dl className="vag-facts">
            {step.intro.facts.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
          <p className="vag-quote">{step.countLine}</p>

          <h3>Frågorna</h3>
          <ol className="vag-questions">
            {step.questions.map((question) => (
              <li key={question.id}>
                <h4>{question.prompt}</h4>
                <p className="vag-small">
                  Rubrik i byggprompten: <q>{question.promptLabel}</q>. Fritext: <q>{question.freeTextPlaceholder}</q>
                </p>
                <ul className="vag-choices">
                  {question.choices.map((choice) => (
                    <li key={choice.id}>
                      <span>{choice.label}</span> <code>{choice.id}</code>
                      {choice.id === question.suggestedChoiceId && <Mark tone="accent">Alinas förslag</Mark>}
                      {choice.id === question.chosenId && <Mark tone="chosen">Valt i exemplet</Mark>}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>

          <h3>Stilen</h3>
          <ul className="vag-choices">
            {step.styles.map((style) => (
              <li key={style.id || "utkast"}>
                <span>{style.label}</span> <span className="vag-muted">{style.about}</span>
                {style.id && <code>{style.id}</code>}
                {style.selected && <Mark tone="chosen">Valt i exemplet</Mark>}
              </li>
            ))}
          </ul>

          <h3>Planen</h3>
          <p className="vag-small">
            Läst ur planens nyckel <code>{step.planKey}</code>.
          </p>
          <p className="vag-quote">{step.planLine}</p>
          <ul className="vag-choices">
            {step.plan.map((section) => (
              <li key={section.id}>
                <span>{section.label}</span> <code>{section.id}</code>
                {section.locked ? (
                  <Mark>Alltid med</Mark>
                ) : section.selected ? (
                  <Mark tone="chosen">Förvald</Mark>
                ) : (
                  <Mark>Kan läggas till</Mark>
                )}
              </li>
            ))}
          </ul>
          <p className="vag-quote">{step.cleanStartLine}</p>
          <p className="vag-small">
            Alinas sista rad när frågorna är besvarade: <q>{step.closingLine}</q>
          </p>
        </>
      );
    case "bygg":
      return (
        <>
          <Pre id="vag-payload" label="Kroppen till POST /api/kostnadsfri/<slug>/demo">
            {step.payload}
          </Pre>
          <p>
            <code>alinaStartInputSchema</code> godtar kroppen: <strong>{step.schemaAccepts ? "ja" : "nej"}</strong>
          </p>
          <dl className="vag-facts">
            <div>
              <dt>Svar som servern behåller</dt>
              <dd>
                {step.server.answers.length > 0
                  ? step.server.answers.map((answer) => `${answer.position}. ${answer.label ?? answer.kind}`).join(", ")
                  : "Inga"}
              </dd>
            </div>
            <div>
              <dt>Delar som servern behåller</dt>
              <dd>{step.server.sections ? <code>{step.server.sections.join(", ")}</code> : "Ingen plan"}</dd>
            </div>
            <div>
              <dt>Stil som servern behåller</dt>
              <dd>{step.server.style ? <code>{step.server.style}</code> : "Ingen, utkastets utseende leder"}</dd>
            </div>
          </dl>
        </>
      );
    case "prompt":
      return (
        <Pre id="vag-prompt" label={`Kundens första meddelande, ${step.prompt.length} tecken av högst 2\u00a0000`}>
          {step.prompt}
        </Pre>
      );
    case "forsta-bygget":
      return (
        <>
          <dl className="vag-facts">
            <div>
              <dt>Byggläge</dt>
              <dd>
                <code>{step.buildIntent}</code>
              </dd>
            </div>
            <div>
              <dt>Scaffold ur meddelandet</dt>
              <dd>{step.scaffold ? <><code>{step.scaffold.id}</code> {step.scaffold.label}</> : "Ingen"}</dd>
            </div>
            <div>
              <dt>Stilval</dt>
              <dd>{step.styleChoiceHint ? <code>{step.styleChoiceHint}</code> : "Inget, utkastets färger och ton leder"}</dd>
            </div>
            {step.styleKeywords.length > 0 && (
              <div>
                <dt>Stilord</dt>
                <dd>{step.styleKeywords.join(", ")}</dd>
              </div>
            )}
            <div>
              <dt>Designvariant</dt>
              <dd>
                {step.pinned ? (
                  <>
                    Låst av stilen: <code>{step.pinned.id}</code> {step.pinned.label}
                  </>
                ) : step.candidates.length > 0 ? (
                  <>Ingen låst. Briefen väljer bland {step.candidates.map((item) => item.id).join(", ")}</>
                ) : (
                  "Ingen låst och inga kandidater"
                )}
              </dd>
            </div>
          </dl>
          <Pre id="vag-context" label={`Underlaget till briefen och kodgenereringen, ${step.context.length} tecken`}>
            {step.context}
          </Pre>
        </>
      );
    case "rad":
      return (
        <>
          <h3>Råden</h3>
          <ul className="vag-tips">
            {step.guide.tips.map((tip) => (
              <li key={tip.id}>
                <strong>{tip.title}</strong>
                <span>{tip.text}</span>
              </li>
            ))}
          </ul>
          <h3>{step.guide.goalPrompt}</h3>
          <ul className="vag-tips">
            {step.guide.goals.map((goal) => (
              <li key={goal.id}>
                <strong>{goal.label}</strong>
                <span>{goal.advice}</span>
                <span className="vag-request">
                  Nästa ändring: <q>{goal.request}</q>
                </span>
              </li>
            ))}
          </ul>
          <h3>Följdfrågorna, en i taget</h3>
          <ul className="vag-tips">
            {step.guide.questions.map((question) => (
              <li key={question.id}>
                <strong>{question.prompt}</strong>
                {question.choices.length > 0 ? (
                  <span>Val: {question.choices.map((choice) => choice.label).join(", ")}, eller egna ord</span>
                ) : (
                  <span>Egna ord, högst {ALINA_BUILD_ANSWER_MAX} tecken</span>
                )}
                <span className="vag-request">
                  Rad i förslaget: <q>{question.request}</q>
                </span>
              </li>
            ))}
          </ul>
        </>
      );
    case "tratt":
      return (
        <>
          {step.groups.map((group) => (
            <div key={group.title} className="vag-group">
              <h3>{group.title}</h3>
              <p className="vag-small">
                {group.where}. Tabell <code>{group.table}</code>.
              </p>
              <ul className="vag-events">
                {group.events.map((event) => (
                  <li key={event.name}>
                    <code>{event.path ?? event.name}</code>
                    {event.timed && <Mark>tid i ms</Mark>}
                    {event.step !== undefined && <Mark>steg {event.step}</Mark>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <p>
            Siffrorna per mejl finns i <Link href="/admin/kostnadsfri">/admin/kostnadsfri</Link>.
          </p>
        </>
      );
    case "efter":
      return (
        <>
          <p className="vag-small">
            Registreringen loggas i <code>page_views</code>, en rad per steg och åtgärd.
          </p>
          <ul className="vag-events">
            {step.register.flatMap((row) =>
              row.paths.map((path) => (
                <li key={path}>
                  <code>{path}</code>
                </li>
              )),
            )}
          </ul>
        </>
      );
  }
}

export function AlinaPathView({ sheet }: { sheet: AlinaPathSheet }) {
  const { company, options } = sheet;
  return (
    <main className="vag-shell">
      <header className="vag-bar">
        <Link className="vag-brand" href="/atlas">
          Sajtmaskin <i>/</i> Atlas <i>/</i> <span>Alinas väg</span>
        </Link>
        <Link href="/atlas" className="vag-back">
          Till Atlas
        </Link>
      </header>
      <div className="vag-body">
        <div className="vag-heading">
          <h1>Alinas väg till byggaren</h1>
          <p>
            Det kostnadsfria flödet från mejlets länk till första bygget. Där ett steg kan räknas fram ur koden är det
            uträknat nu, för ett påhittat exempelföretag. Ändra valen nedan för att se hur stegen följer med.
          </p>
          <p className="vag-small">
            Vad Alina får göra, för vem och besluten bakom: <SourceLink path={ALINA_REGISTER_PATH} />
          </p>
        </div>

        <section className="vag-panel" aria-labelledby="vag-exempel">
          <h2 id="vag-exempel">Exemplet</h2>
          <p className="vag-small">Påhittat företag. Inga riktiga företagsuppgifter visas på sidan.</p>
          <dl className="vag-facts">
            <div>
              <dt>Företag</dt>
              <dd>{company.name}</dd>
            </div>
            <div>
              <dt>Bransch</dt>
              <dd>{company.industry}</dd>
            </div>
            <div>
              <dt>Ort</dt>
              <dd>{company.place}</dd>
            </div>
            <div>
              <dt>Registrerat</dt>
              <dd>{company.registered}</dd>
            </div>
            <div className="vag-wide">
              <dt>Verksamhet i registret</dt>
              <dd>{company.activity}</dd>
            </div>
          </dl>
          <h3>Välj</h3>
          <Chips id="vag-val-tema" label="Tema" options={options.themes} />
          {options.variants.length > 1 && <Chips id="vag-val-undertyp" label="Undertyp" options={options.variants} />}
          <Chips id="vag-val-atgard" label="Vad besökarna helst ska göra" options={options.actions} />
          <Chips id="vag-val-stil" label="Stil" options={options.styles} />
        </section>

        <nav className="vag-toc" aria-label="Stegen">
          <ol>
            {sheet.steps.map((step) => (
              <li key={step.id}>
                <a href={`#steg-${step.number}`}>
                  {step.number}. {step.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <ol className="vag-steps">
          {sheet.steps.map((step) => (
            <li key={step.id}>
              <section className="vag-step" id={`steg-${step.number}`} aria-labelledby={`steg-${step.number}-rubrik`}>
                <div className="vag-stephead">
                  <h2 id={`steg-${step.number}-rubrik`}>
                    <span className="vag-number">{step.number}</span> {step.title}
                  </h2>
                  <Mark tone={step.computed ? "accent" : "plain"}>
                    {step.computed ? "Läst ur koden nu" : "Beskrivet, inte körbart här"}
                  </Mark>
                </div>
                <p>{step.summary}</p>
                {step.limit && <p className="vag-limit">{step.limit}</p>}
                <StepContent step={step} />
                <div className="vag-sources">
                  <div>
                    <h3>Källa</h3>
                    <ul>
                      {step.sources.map((path) => (
                        <li key={path}>
                          <SourceLink path={path} />
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <h3>Test</h3>
                    <ul>
                      {step.tests.map((path) => (
                        <li key={path}>
                          <SourceLink path={path} />
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </section>
            </li>
          ))}
        </ol>
      </div>
    </main>
  );
}
