import Link from "next/link";
import { ChangeOrderButton } from "@/components/atlas/change-order-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { githubBlobUrl, isCommitSha, type EnvStatus } from "@/lib/atlas/change-order";
import {
  CONTROL_AREAS,
  CONTROL_KIND_FILTERS,
  CONTROL_KIND_LABEL,
  CONTROL_MAP,
  CONTROL_VIEWS,
  filterControlRows,
  isEditable,
  readControlFilter,
  type ControlAreaId,
  type ControlKind,
  type ControlRow,
  type SourceRef,
} from "@/lib/atlas/control-map";
import {
  readControlValues,
  readEnvStatus,
  type ControlValueItem,
  type ValueOrigin,
} from "@/lib/atlas/control-map-values";
import { atlasSourceRevision } from "@/lib/atlas/source-revision";

const KIND_CLASS: Record<ControlKind, string> = {
  "reglage-senare": "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  pr: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  låst: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  visa: "border-border bg-muted/40 text-muted-foreground",
};

const ORIGIN_CLASS: Record<ValueOrigin, string> = {
  miljö: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  manifest: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  kod: "border-border bg-muted/40 text-muted-foreground",
};

const ENV_STATUS_LABEL: Record<EnvStatus, string> = {
  satt: "satt här",
  "inte satt": "inte satt här",
  avvisad: "satt men avvisad",
};

const ENV_STATUS_CLASS: Record<EnvStatus, string> = {
  satt: ORIGIN_CLASS.miljö,
  "inte satt": ORIGIN_CLASS.kod,
  avvisad: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
};

const AREA_IDS = Object.keys(CONTROL_AREAS) as ControlAreaId[];

function Sources({ refs, revision }: { refs: readonly SourceRef[]; revision: string }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {refs.map(({ file, symbol }) => (
        <li key={`${file}-${symbol}`} className="text-[11px]">
          <a href={githubBlobUrl(revision, file)} target="_blank" rel="noreferrer" className="break-all underline-offset-2 hover:underline">
            <code>{file}</code>
          </a>{" "}
          <code className="text-muted-foreground break-all">· {symbol}</code>
        </li>
      ))}
    </ul>
  );
}

function Values({ items }: { items: readonly ControlValueItem[] }) {
  return (
    <ul className="grid gap-1 sm:grid-cols-2" data-testid="control-values">
      {items.map((item) => (
        <li key={`${item.label}-${item.detail ?? ""}`} className="flex items-center gap-2 rounded border px-2 py-1 text-xs">
          {item.swatches && (
            <span className="flex shrink-0 gap-0.5">
              {item.swatches.map((color, index) => (
                <span
                  key={`${color}-${index}`}
                  className="inline-block size-4 rounded-sm border"
                  style={{ backgroundColor: color }}
                  title={color}
                />
              ))}
            </span>
          )}
          <span className="flex min-w-0 flex-col">
            <span>
              <span className="font-medium">{item.label}</span>: {item.value}
            </span>
            {item.detail && <code className="text-muted-foreground break-all text-[10px]">{item.detail}</code>}
            {item.note && <span className="text-[10px] text-red-700 dark:text-red-300">{item.note}</span>}
          </span>
          {item.origin && (
            <Badge variant="outline" className={`ml-auto ${ORIGIN_CLASS[item.origin]}`}>
              {item.origin}
            </Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

function Row({
  row,
  values,
  revision,
  envStatus,
}: {
  row: ControlRow;
  values: readonly ControlValueItem[] | undefined;
  revision: string;
  envStatus: Readonly<Record<string, EnvStatus>>;
}) {
  const editable = isEditable(row);
  const rowEnv = Object.fromEntries((row.envKeys ?? []).map(({ key }) => [key, envStatus[key] ?? "inte satt"])) as Record<
    string,
    EnvStatus
  >;
  return (
    <li id={row.id} className="flex flex-col gap-1.5 rounded-md border px-3 py-2" data-testid={`row-${row.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground font-mono text-xs">{row.id}</span>
        <span className="text-sm font-medium">{row.label}</span>
        <Badge variant="outline" className={KIND_CLASS[row.kind]}>
          {CONTROL_KIND_LABEL[row.kind]}
        </Badge>
        <Badge variant="outline">Risk {row.risk}</Badge>
        {row.localOnly && <Badge variant="outline">Bara lokalt</Badge>}
      </div>
      <p className="text-xs">
        {row.kind === "låst" && <span className="font-medium">Varför låst: </span>}
        {row.reason}
      </p>
      {row.riskNote && <p className="text-muted-foreground text-xs">Om det blir fel: {row.riskNote}</p>}
      {values && <Values items={values} />}
      {row.envKeys && (
        <div className="flex flex-col gap-0.5 text-[11px]" data-testid={`env-${row.id}`}>
          <span className="font-medium">Miljövariabler som går före koden:</span>
          <ul className="flex flex-col gap-0.5">
            {row.envKeys.map(({ key, scope }) => (
              <li key={key} className="flex flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <code className="break-all">{key}</code>
                  <Badge variant="outline" className={ENV_STATUS_CLASS[rowEnv[key] ?? "inte satt"]}>
                    {ENV_STATUS_LABEL[rowEnv[key] ?? "inte satt"]}
                  </Badge>
                </span>
                <span className="text-muted-foreground">Styr: {scope}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {editable && <span className="text-[11px] font-medium">Ändra här:</span>}
      <Sources refs={row.sources} revision={revision} />
      {row.siblings && (
        <p className="text-[11px]" data-testid={`siblings-${row.id}`}>
          <span className="font-medium">{`Samma slags fil för andra ${row.siblings.noun}:`}</span>{" "}
          <code className="break-all">{row.siblings.pattern}</code>{" "}
          <span className="text-muted-foreground">{row.siblings.choose}</span>
        </p>
      )}
      {row.context && (
        <>
          <span className="text-[11px] font-medium">Läs, ändra inte:</span>
          <Sources refs={row.context} revision={revision} />
        </>
      )}
      {row.mustKeep && (
        <div className="flex flex-col gap-0.5 text-[11px]" data-testid={`keep-${row.id}`}>
          <span className="font-medium">Måste stå kvar:</span>
          <ul className="flex flex-col gap-0.5">
            {row.mustKeep.map(({ file, text, why }) => (
              <li key={`${file}-${text}`}>
                <code className="break-all">{text}</code> <span className="text-muted-foreground">i {file.split("/").pop()}: {why}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {row.view && (
        <Link href={CONTROL_VIEWS[row.view].href} className="text-xs underline">
          Mer i {CONTROL_VIEWS[row.view].label}
        </Link>
      )}
      {editable && <ChangeOrderButton row={row} revision={revision} envStatus={rowEnv} />}
    </li>
  );
}

/**
 * The body of `/admin/atlas` («Styrkartan»). Read only: the page checks admin
 * access before rendering this.
 */
export function ControlMapView({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const filter = readControlFilter(searchParams);
  const rows = filterControlRows(CONTROL_MAP, filter);
  const values = readControlValues();
  const envStatus = readEnvStatus();
  const revision = atlasSourceRevision(process.cwd());
  const editable = CONTROL_MAP.filter(isEditable).length;
  const locked = CONTROL_MAP.filter((row) => row.kind === "låst").length;
  const viewOnly = CONTROL_MAP.filter((row) => row.kind === "visa").length;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Styrkartan</CardTitle>
          <CardDescription>
            Allt som styr hur kundernas sajter blir, på ett ställe. Här ändras ingenting. En ändringsbar rad har en
            färdig ändringsorder som du kopierar till en agent; agenten gör ändringen i en PR som kan återställas.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm" data-testid="control-map-counts">
            {CONTROL_MAP.length} styrytor: {editable} ändringsbara, {locked} låsta, {viewOnly} bara visning.{" "}
            <span className="text-muted-foreground">
              Källorna visas {isCommitSha(revision) ? `vid commit ${revision.slice(0, 9)}` : `på grenen ${revision}`}.
            </span>
          </p>
          <p className="flex flex-wrap gap-3 text-sm">
            {Object.values(CONTROL_VIEWS).map((view) => (
              <Link key={view.href} href={view.href} className="underline">
                {view.label}
              </Link>
            ))}
          </p>
          <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
            <label className="flex min-w-0 flex-col gap-1 text-xs">
              Klass
              <select name="klass" defaultValue={filter.kind} className="border-input bg-background h-9 w-full min-w-0 rounded-md border px-2 text-sm">
                {CONTROL_KIND_FILTERS.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs">
              Område
              <select name="omrade" defaultValue={filter.area ?? ""} className="border-input bg-background h-9 w-full min-w-0 rounded-md border px-2 text-sm">
                <option value="">Alla områden</option>
                {AREA_IDS.map((id) => (
                  <option key={id} value={id}>
                    {id}. {CONTROL_AREAS[id]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs">
              Sök
              <input
                name="q"
                defaultValue={filter.query}
                placeholder="Till exempel typsnitt eller alina"
                className="border-input bg-background h-9 w-full min-w-0 rounded-md border px-2 text-sm"
              />
            </label>
            <button type="submit" className="bg-primary text-primary-foreground h-9 rounded-md px-4 text-sm font-medium">
              Visa
            </button>
          </form>
        </CardContent>
      </Card>

      {rows.length === 0 && <p className="text-sm">Inga rader matchar.</p>}

      {AREA_IDS.map((area) => {
        const inArea = rows.filter((row) => row.area === area);
        if (inArea.length === 0) return null;
        return (
          <Card key={area}>
            <CardHeader>
              <CardTitle>
                {area}. {CONTROL_AREAS[area]}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="flex flex-col gap-2">
                {inArea.map((row) => (
                  <Row key={row.id} row={row} values={values[row.id]} revision={revision} envStatus={envStatus} />
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
