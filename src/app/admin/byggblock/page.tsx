import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  PROOF_STATE_LABEL,
  buildBuildingBlockAtlas,
  type BuildingBlockCommand,
  type BuildingBlockProofState,
  type BuildingBlockRow,
} from "@/lib/atlas/building-blocks";
import { StatCard, StatusBadge, type StatusTone } from "../components/ui-bits";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Byggblock · Admin" };

const PROOF_TONE: Record<BuildingBlockProofState, StatusTone> = {
  current: "ok",
  "due-soon": "warn",
  stale: "error",
  changed: "warn",
  invalid: "error",
  unverified: "off",
};

const KIND_LABEL = { hard: "Hårt", soft: "Mjukt" } as const;
const KIND_HEADING = {
  hard: "Hårda byggblock: kopplade till en tjänst",
  soft: "Mjuka byggblock: fristående",
} as const;

function readParam(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function Code({ children }: { children: React.ReactNode }) {
  return <code className="bg-muted/60 rounded px-1 py-0.5 font-mono text-[11px] break-all">{children}</code>;
}

function List({ items }: { items: string[] }) {
  return <>{items.map((item, index) => <span key={item}>{index > 0 && ", "}<Code>{item}</Code></span>)}</>;
}

function Commands({ commands }: { commands: readonly BuildingBlockCommand[] }) {
  return (
    <ol className="flex flex-col gap-2">
      {commands.map(({ label, command }) => (
        <li key={command} className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">{label}</span>
          <pre className="bg-muted/40 overflow-x-auto rounded-md border px-2 py-1.5 font-mono text-[11px] whitespace-pre-wrap break-all select-all">
            {command}
          </pre>
        </li>
      ))}
    </ol>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5 rounded-md border px-3 py-2 text-xs">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Selection({ block }: { block: BuildingBlockRow }) {
  const { selection } = block;
  const noWords =
    !selection.wordPatterns.length && !selection.inferenceFlags.length && !selection.scaffolds.length && !selection.suggestedByAlina;
  return (
    <Section title="Så väljs det">
      <p>
        Förmåga <Code>{block.capability}</Code> · grupp {block.group}
      </p>
      {selection.policy && (
        <>
          <p>När: {selection.policy.whenToUse}</p>
          {selection.policy.notWhen.length > 0 && <p>Inte: {selection.policy.notWhen.join("; ")}.</p>}
          {selection.policy.defaultAlternative && <p>Annars: {selection.policy.defaultAlternative}.</p>}
          <p>
            {selection.policy.requiresExplicitAsk ? "Kräver uttrycklig beställning." : "Kräver ingen uttrycklig beställning."}{" "}
            {selection.policy.suggestable ? "Kan föreslås." : "Föreslås inte."}
          </p>
          {selection.policy.rules.length > 0 && (
            <p>
              Regler:{" "}
              {selection.policy.rules.map((rule, index) => (
                <span key={rule.id} title={rule.text}>
                  {index > 0 && ", "}
                  <Code>{rule.id.split("-")[0]}</Code>
                </span>
              ))}
            </p>
          )}
        </>
      )}
      {!selection.policy && <p className="text-amber-600">Ingen regel i capability-policy.json för förmågan.</p>}
      {selection.wordPatterns.length > 0 && (
        <details>
          <summary className="cursor-pointer">
            Ordlistan: {selection.wordPatterns.length} mönster
            {selection.vetoPatterns.length > 0 && `, ${selection.vetoPatterns.length} spärrar`}
            {selection.requiresOrderEvidence && " · kräver kundens egna ord"}
          </summary>
          <ul className="mt-1 flex flex-col gap-1">
            {selection.wordPatterns.map((source) => (
              <li key={source}>
                <Code>{source}</Code>
              </li>
            ))}
            {selection.vetoPatterns.map((source) => (
              <li key={source}>
                Spärr: <Code>{source}</Code>
              </li>
            ))}
          </ul>
        </details>
      )}
      {selection.inferenceFlags.length > 0 && (
        <p>
          Ordflaggor via bryggan: <List items={selection.inferenceFlags} />
        </p>
      )}
      {selection.scaffolds.length > 0 && (
        <p>
          Tillval i scaffold: <List items={selection.scaffolds} />
        </p>
      )}
      {selection.suggestedByAlina && <p>Alina föreslår blocket i rosa byggaren.</p>}
      {noWords && (
        <p>
          Ingen ordlista, ordflagga, scaffold eller Alina leder till förmågan. Den kommer från en modells val ur katalogen
          eller ett klick i byggblockspanelen.
          {block.relations.excludes.length > 0 && " Orden nedan väljer bara bland blocken för förmågan."}
        </p>
      )}
      {block.relations.excludes.length > 0 && (
        <>
          <p>
            {selection.isDefault
              ? "Standardblock för förmågan. Väljs när texten inte pekar ut ett syskon."
              : "Väljs i stället för standardblocket när texten pekar ut det."}
          </p>
          {selection.markers.length > 0 && (
            <p>
              Ord som pekar ut blocket: <List items={selection.markers} />
            </p>
          )}
          {selection.weakMarkers.length > 0 && (
            <p>
              Räcker inte ensamt: <List items={selection.weakMarkers} />
            </p>
          )}
        </>
      )}
    </Section>
  );
}

function Relations({ block }: { block: BuildingBlockRow }) {
  const { relations } = block;
  return (
    <Section title="Samband">
      {relations.excludes.length > 0 ? (
        <p>
          Utesluter (samma förmåga, ett block per bygge): <List items={relations.excludes} />
        </p>
      ) : (
        <p>Ensamt om förmågan. Utesluter inget annat block.</p>
      )}
      {relations.sameGroup.length > 0 && (
        <p>
          Samma grupp i byggblockspanelen: <List items={relations.sameGroup} />
        </p>
      )}
      {relations.sameProvider.length > 0 && (
        <p>
          Samma leverantör: <List items={relations.sameProvider} />
        </p>
      )}
      {relations.sharedFiles.map((file) => (
        <p key={`shared-${file.output}`}>
          Delar <Code>{file.output}</Code> (samma innehåll) med <List items={file.with} />
        </p>
      ))}
      {relations.conflictingFiles.map((file) => (
        <p key={`conflict-${file.output}`} className="text-destructive">
          Krockar på <Code>{file.output}</Code> med <List items={file.with} />
        </p>
      ))}
    </Section>
  );
}

function Proof({ block }: { block: BuildingBlockRow }) {
  const { proof, ci } = block;
  return (
    <Section title="Bevis">
      <p>
        <StatusBadge tone={PROOF_TONE[proof.state]}>{proof.label}</StatusBadge> {proof.detail}
      </p>
      {proof.evidence ? (
        <>
          <p>
            Senaste prov i repot: {proof.evidence.date} · nivåer {proof.evidence.levels.join(", ") || "inga"} · commit{" "}
            <Code>{proof.evidence.commit.slice(0, 9)}</Code>
          </p>
          {proof.evidence.runUrl && (
            <p>
              Körning:{" "}
              <a className="text-primary break-all underline" href={proof.evidence.runUrl} rel="noreferrer" target="_blank">
                {proof.evidence.runUrl}
              </a>
            </p>
          )}
          {proof.evidence.notes && <p className="text-muted-foreground">{proof.evidence.notes}</p>}
        </>
      ) : (
        <p>Inget prov i repot. Manifestets datum {proof.lastVerified} är inget bevis.</p>
      )}
      <ul className="list-disc pl-4">
        <li>{ci.keylessBuild ? "Byggs utan nycklar i CI-provet «Dossier acceptance»." : "Ingår inte i CI-bygget: blocket har inga filer."}</li>
        {ci.keylessBuild &&
          (ci.acceptancePage ? (
            <li>Provet använder blocket på en riktig sida{block.kind === "hard" ? ", i demoläge" : ""}.</li>
          ) : ci.unmountedReason ? (
            <li>Provet bygger filerna men visar dem inte på någon sida: {ci.unmountedReason}</li>
          ) : (
            <li className="text-destructive">Saknar provsida i acceptance-mounts.ts.</li>
          ))}
        {ci.liveProbe && <li>Ingår i liveprovet «Provider live» med Sajtmaskins testkonton.</li>}
      </ul>
    </Section>
  );
}

function BlockCard({ block }: { block: BuildingBlockRow }) {
  return (
    <details className="rounded-md border px-3 py-2" data-block={block.id}>
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{block.label}</span>
        <Badge variant="outline">{KIND_LABEL[block.kind]}</Badge>
        <StatusBadge tone={PROOF_TONE[block.proof.state]}>{block.proof.label}</StatusBadge>
        <code className="text-muted-foreground text-[11px]">{block.id}</code>
      </summary>
      <div className="mt-3 grid gap-2 lg:grid-cols-2">
        <Section title="Vad det är">
          <p>{block.summary}</p>
          <p>Leverantör: {block.providers.length ? <List items={block.providers} /> : "ingen, fristående"}</p>
          <p>Paket: {block.dependencies.length ? <List items={block.dependencies} /> : "inga"}</p>
          {block.keys.length > 0 && (
            <p>
              Nycklar:{" "}
              {block.keys.map((key, index) => (
                <span key={key.key}>
                  {index > 0 && ", "}
                  <Code>{key.key}</Code>
                  {key.required ? "" : " (valfri)"}
                </span>
              ))}
            </p>
          )}
          <p>Byggs {block.buildsInIntegrations ? "i integrationssteget." : "direkt, i designsteget."}</p>
        </Section>
        <Section title="Levererar">
          {block.files.length ? (
            <ul className="flex flex-col gap-1">
              {block.files.map((file) => (
                <li key={file.source}>
                  <Code>{file.output}</Code> <span className="text-muted-foreground">· {file.role} · {file.mode}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p>Inga filer. Blocket är bara en instruktion till kodmodellen.</p>
          )}
        </Section>
        <Selection block={block} />
        <Relations block={block} />
        <Proof block={block} />
        <Section title="Kör provet">
          <Commands commands={block.commands} />
        </Section>
      </div>
    </details>
  );
}

function Filter({ name, value, options }: { name: string; value: string; options: Array<{ id: string; label: string }> }) {
  return (
    <select name={name} defaultValue={value} className="border-input bg-background h-9 w-full rounded-md border px-2 text-sm">
      {options.map(({ id, label }) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );
}

export default async function BuildingBlocksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const kind = readParam(params.klass);
  const state = readParam(params.status);
  const atlas = buildBuildingBlockAtlas();
  const shown = atlas.blocks.filter(
    (block) => (!kind || block.kind === kind) && (!state || block.proof.state === state),
  );
  const { counts } = atlas;
  const confirmed = counts.current + counts["due-soon"];
  const redo = counts.stale + counts.changed + counts.invalid;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Byggblock</CardTitle>
          <CardDescription>
            Alla byggblock i katalogen, lästa ur koden: manifesten i <Code>data/dossiers</Code>, reglerna i{" "}
            <Code>config/capability-policy.json</Code> och bevisposterna i <Code>data/dossiers/_evidence</Code>. Statusen räknas
            med samma regel som <Code>npm run dossiers:check-freshness</Code>: hårda block gäller {atlas.policy.hardMaxAgeDays}{" "}
            dagar, mjuka {atlas.policy.softMaxAgeDays}. Sidan läser bara. Inget prov startas härifrån.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form method="get" className="grid gap-3 sm:grid-cols-3 sm:items-end">
            <label className="flex flex-col gap-1 text-xs">
              Hårt eller mjukt
              <Filter
                name="klass"
                value={kind}
                options={[
                  { id: "", label: "Alla" },
                  { id: "hard", label: "Hårda" },
                  { id: "soft", label: "Mjuka" },
                ]}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              Status
              <Filter
                name="status"
                value={state}
                options={[
                  { id: "", label: "Alla" },
                  ...(Object.keys(PROOF_STATE_LABEL) as BuildingBlockProofState[]).map((id) => ({
                    id,
                    label: `${PROOF_STATE_LABEL[id]} (${counts[id]})`,
                  })),
                ]}
              />
            </label>
            <button type="submit" className="bg-primary text-primary-foreground h-9 rounded-md px-4 text-sm font-medium">
              Visa
            </button>
          </form>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Byggblock" value={counts.total} hint={`${counts.hard} hårda, ${counts.soft} mjuka`} />
        <StatCard label="Bekräftade" value={confirmed} tone={confirmed ? "ok" : undefined} />
        <StatCard label="Inte bekräftade" value={counts.unverified} tone={counts.unverified ? "warn" : undefined} />
        <StatCard label="Behöver nytt prov" value={redo} hint="Gått ut, ändrat eller ogiltigt bevis" tone={redo ? "error" : undefined} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Så körs proven</CardTitle>
          <CardDescription>
            Kopiera och kör i repot. Varje block har sina egna kommandon längre ner. Ett bevis checkas in för hand i{" "}
            <Code>data/dossiers/_evidence</Code> efter ett riktigt prov.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Commands commands={atlas.commands} />
        </CardContent>
      </Card>

      {(["hard", "soft"] as const).map((group) => {
        const blocks = shown.filter((block) => block.kind === group);
        if (!blocks.length) return null;
        return (
          <Card key={group}>
            <CardHeader>
              <CardTitle>
                {KIND_HEADING[group]} · {blocks.length}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {blocks.map((block) => (
                <BlockCard key={block.id} block={block} />
              ))}
            </CardContent>
          </Card>
        );
      })}
      {!shown.length && <p className="text-muted-foreground text-sm">Inga byggblock matchar urvalet.</p>}
    </div>
  );
}
