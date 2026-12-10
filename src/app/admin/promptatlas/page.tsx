import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  buildPromptAtlasPreview,
  listPromptAtlasOptions,
  PROMPT_ATLAS_SCENARIO,
  resolvePromptAtlasSelection,
} from "@/lib/atlas/prompt-atlas";
import {
  CORE_READERS,
  DECISION_CHAINS,
  PRE_BLOCKS,
  type Driver,
  type SourceRef,
  type StepKind,
} from "@/lib/atlas/prompt-atlas-registry";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Promptatlas · Admin" };

/** The owner's three choices; sections they drive are highlighted. */
const CHOSEN: ReadonlySet<Driver> = new Set(["scaffold", "variant", "look"]);

const KIND_CLASS: Record<StepKind, string> = {
  hård: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  tips: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  modell: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
};

function Source({ source }: { source: SourceRef }) {
  return (
    <code className="text-muted-foreground break-all text-[11px]">
      {source.file} · {source.symbol}
    </code>
  );
}

function Select({ name, value, options }: { name: string; value: string; options: Array<{ id: string; label: string }> }) {
  return (
    <select
      name={name}
      defaultValue={value}
      className="border-input bg-background h-9 w-full rounded-md border px-2 text-sm"
    >
      {options.map(({ id, label }) => (
        <option key={id} value={id} title={id}>
          {label}
        </option>
      ))}
    </select>
  );
}

export default async function PromptAtlasPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const selection = resolvePromptAtlasSelection(await searchParams);
  const options = listPromptAtlasOptions(selection.scaffoldId);
  const preview = buildPromptAtlasPreview(selection);
  const kept = preview.blocks.filter((block) => block.kept);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Promptatlas</CardTitle>
          <CardDescription>
            Kodmodellens systemprompt = statisk del (prompt-core) + dynamisk del. Den dynamiska delen byggs här på
            servern med samma kod som vid ett riktigt första bygge, utan modellanrop. Briefen och ordern är fasta
            exempel, så bara scaffold, variant och look ändrar texten.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="mb-3 rounded-md border px-3 py-2 text-sm" data-testid="promptatlas-scenario">
            <span className="font-medium">Scenario:</span> {PROMPT_ATLAS_SCENARIO.label}.{" "}
            <code className="text-muted-foreground text-xs">
              buildIntent: {PROMPT_ATLAS_SCENARIO.buildIntent} · generationMode: {PROMPT_ATLAS_SCENARIO.generationMode} ·
              scaffoldMode: {PROMPT_ATLAS_SCENARIO.scaffoldMode} · lifecycleStage: {PROMPT_ATLAS_SCENARIO.lifecycleStage}
            </code>{" "}
            Andra lägen (uppföljning, automatiskt scaffoldval, integrationsfas) visas inte.
            {preview.buildIntent !== PROMPT_ATLAS_SCENARIO.buildIntent && (
              <>
                {" "}
                Vald scaffold är en app-scaffold, så bygget räknas som{" "}
                <code className="text-xs">buildIntent: {preview.buildIntent}</code>, precis som i produktionen.
              </>
            )}
          </p>
          <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
            <label className="flex flex-col gap-1 text-xs">
              Scaffold
              <Select name="scaffold" value={selection.scaffoldId} options={options.scaffolds} />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              Variant
              <Select name="variant" value={selection.variantId} options={options.variants} />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              Look
              <Select name="look" value={selection.lookId} options={options.looks} />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              Exempel
              <Select name="exempel" value={selection.exampleId} options={options.examples} />
            </label>
            <button
              type="submit"
              className="bg-primary text-primary-foreground h-9 rounded-md px-4 text-sm font-medium"
            >
              Visa
            </button>
          </form>
          <p className="text-muted-foreground mt-2 text-xs">
            Byter du scaffold väljs scaffoldens standardvariant. Scaffolden skickas i läget{" "}
            <code className="text-xs">{preview.serializeMode}</code>. Dossierer (integrationer), kundtolkning och förblocken
            (bland annat versionens designplan) ingår inte i förhandsvisningen.
          </p>
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Statisk del</CardDescription>
            <CardTitle>{preview.staticChars.toLocaleString("sv-SE")} tecken</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Dynamisk del</CardDescription>
            <CardTitle>{preview.dynamicChars.toLocaleString("sv-SE")} tecken</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Sektioner som skickas</CardDescription>
            <CardTitle>
              {kept.length} av {preview.blocks.length} · {preview.usedTokens.toLocaleString("sv-SE")} av{" "}
              {preview.budgetTokens.toLocaleString("sv-SE")} token
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>1. Statisk del: prompt-core</CardTitle>
          <CardDescription>
            Samma text vid varje generering. Ändras i <code className="text-xs">config/prompt-core/*.md</code> (backoffice: Core Rules),
            ordningen i <code className="text-xs">config/codegen-core-manifest.json</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {preview.staticFragments.map((fragment) => (
            <details key={fragment.path} className="rounded-md border px-3 py-2">
              <summary className="cursor-pointer text-sm">
                <code className="text-xs">{fragment.path}</code>{" "}
                <span className="text-muted-foreground text-xs">{fragment.chars.toLocaleString("sv-SE")} tecken</span>
              </summary>
              <pre className="bg-muted/40 mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded p-2 text-xs">
                {fragment.text}
              </pre>
            </details>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>2. Dynamisk del: sektion för sektion</CardTitle>
          <CardDescription>
            Efter <code className="text-xs">{preview.separator.trim().replace(/\n+/g, " ")}</code>. Markerade sektioner påverkas av
            scaffold, variant eller look.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <div className="rounded-md border border-dashed px-3 py-2 text-xs">
            <p className="font-medium">Förblock före sektionerna (visas inte här)</p>
            <ul className="mt-1 list-disc pl-5">
              {PRE_BLOCKS.map((block) => (
                <li key={block.label}>
                  {block.label} · beror på {block.drivers.join(", ")} · <Source source={block.source} />
                </li>
              ))}
            </ul>
          </div>
          {preview.blocks.map((block) => {
            const chosen = block.entry?.drivers.some((driver) => CHOSEN.has(driver)) ?? false;
            return (
              <details
                key={block.key}
                className={cn("rounded-md border px-3 py-2", chosen && "border-primary/50 bg-primary/5")}
              >
                <summary className="cursor-pointer text-sm">
                  <span className="font-medium">## {block.title}</span>{" "}
                  <span className="text-muted-foreground text-xs">
                    {block.chars.toLocaleString("sv-SE")} tecken
                    {block.required ? " · krävs" : ""}
                    {block.kept ? "" : " · föll bort i budgeten"}
                  </span>
                </summary>
                {block.entry && (
                  <div className="mt-2 flex flex-col gap-1 text-xs">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-muted-foreground">Beror på:</span>
                      {block.entry.drivers.map((driver) => (
                        <Badge key={driver} variant={CHOSEN.has(driver) ? "default" : "outline"}>
                          {driver}
                        </Badge>
                      ))}
                      <span className="text-muted-foreground ml-2">Ändras i:</span>
                      {block.entry.editable.map((place) => (
                        <Badge key={place} variant="secondary">
                          {place}
                        </Badge>
                      ))}
                    </div>
                    {block.entry.untested && (
                      <p className="text-amber-600">Inget test renderar den här sektionen; raden kan vara inaktuell.</p>
                    )}
                    {block.entry.note && <p className="text-muted-foreground">{block.entry.note}</p>}
                    <Source source={block.entry.source} />
                  </div>
                )}
                <pre className="bg-muted/40 mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded p-2 text-xs">
                  {block.text || "(skickas inte: föll bort i budgeten)"}
                </pre>
              </details>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>3. Vilka modeller får vad</CardTitle>
          <CardDescription>Bara kodmodellen läser prompt-core. Övriga steg har egna systemprompter.</CardDescription>
        </CardHeader>
        <CardContent>
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 pr-2">Steg</th>
                <th className="py-1 pr-2">prompt-core</th>
                <th className="py-1 pr-2">Dynamisk del</th>
                <th className="py-1 pr-2">Egen systemprompt</th>
                <th className="py-1">Källa</th>
              </tr>
            </thead>
            <tbody>
              {CORE_READERS.map((reader) => (
                <tr key={reader.step} className="border-t align-top">
                  <td className="py-1 pr-2">{reader.step}</td>
                  <td className="py-1 pr-2">{reader.core ? "Ja" : "Nej"}</td>
                  <td className="py-1 pr-2">{reader.dynamic ? "Ja" : "Nej"}</td>
                  <td className="py-1 pr-2">
                    <code className="text-xs">{reader.own}</code>
                  </td>
                  <td className="py-1">
                    <Source source={reader.source} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {DECISION_CHAINS.map((chain, index) => (
        <Card key={chain.id}>
          <CardHeader>
            <CardTitle>
              {index + 4}. {chain.title}
            </CardTitle>
            <CardDescription>{chain.summary}</CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="flex flex-col gap-1">
              {chain.steps.map((step, stepIndex) => (
                <li key={`${chain.id}-${stepIndex}`} className="flex flex-col gap-0.5 rounded-md border px-3 py-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted-foreground text-xs">{stepIndex + 1}.</span>
                    <Badge variant="outline" className={KIND_CLASS[step.kind]}>
                      {step.kind}
                    </Badge>
                    <span>{step.label}</span>
                  </div>
                  <Source source={step.source} />
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
