import Link from "next/link";
import { ChangeOrderButton } from "@/components/atlas/change-order-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { githubBlobUrl, isCommitSha } from "@/lib/atlas/change-order";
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
} from "@/lib/atlas/control-map";
import { readControlValues, type ControlValueItem, type ValueOrigin } from "@/lib/atlas/control-map-values";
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

const AREA_IDS = Object.keys(CONTROL_AREAS) as ControlAreaId[];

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
}: {
  row: ControlRow;
  values: readonly ControlValueItem[] | undefined;
  revision: string;
}) {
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
      <ul className="flex flex-col gap-0.5">
        {row.sources.map(({ file, symbol }) => (
          <li key={`${file}-${symbol}`} className="text-[11px]">
            <a href={githubBlobUrl(revision, file)} target="_blank" rel="noreferrer" className="break-all underline-offset-2 hover:underline">
              <code>{file}</code>
            </a>{" "}
            <code className="text-muted-foreground break-all">· {symbol}</code>
          </li>
        ))}
      </ul>
      {row.view && (
        <Link href={CONTROL_VIEWS[row.view].href} className="text-xs underline">
          Mer i {CONTROL_VIEWS[row.view].label}
        </Link>
      )}
      {isEditable(row) && <ChangeOrderButton row={row} revision={revision} />}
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
                  <Row key={row.id} row={row} values={values[row.id]} revision={revision} />
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
