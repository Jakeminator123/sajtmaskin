import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import type { BuildFoundationRow } from "@/lib/atlas/build-foundation";

/** Table of `/admin/grundval`. Renders only the mapped row: no user or contact data reaches it. */

export const MISSING = "saknas";

function Missing() {
  return <span className="text-muted-foreground italic">{MISSING}</span>;
}

function Value({ value }: { value: string | null | undefined }) {
  return value ? <>{value}</> : <Missing />;
}

function Routes({ routes }: { routes: string[] | null }) {
  if (!routes) return <Missing />;
  return (
    <span title={routes.join(" ")}>
      {routes.length} <span className="text-muted-foreground text-[11px]">{routes.join(" ")}</span>
    </span>
  );
}

function FoundationRow({ row }: { row: BuildFoundationRow }) {
  return (
    <tr className="border-t align-top">
      <td className="py-1.5 pr-2 whitespace-nowrap">
        {new Date(row.createdAt).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })}
      </td>
      <td className="py-1.5 pr-2">
        <div><Value value={row.company} /></div>
        <Link href={`/admin/grundval?chat=${encodeURIComponent(row.chatId)}`} className="text-muted-foreground text-[11px] underline">
          {row.chatId}
        </Link>
      </td>
      <td className="py-1.5 pr-2">
        <Value value={row.entry} />
        {row.campaignBrief && (
          <div
            className={`text-[11px] ${row.campaignBrief.missing ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}
          >
            {row.campaignBrief.text}
          </div>
        )}
      </td>
      <td className="py-1.5 pr-2"><Value value={row.target} /></td>
      <td className="py-1.5 pr-2"><Value value={row.scaffoldId} /></td>
      <td className="py-1.5 pr-2"><Value value={row.variantId} /></td>
      <td className="py-1.5 pr-2"><Value value={row.look} /></td>
      <td className="py-1.5 pr-2"><Routes routes={row.plannedRoutes} /></td>
      <td className="py-1.5 pr-2">
        <Routes routes={row.builtRoutes} />
        {row.pagesDiffer && (
          <Badge variant="outline" className="ml-1 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
            skiljer
          </Badge>
        )}
        {row.missingRoutes.length > 0 && (
          <div className="text-[11px] text-amber-700 dark:text-amber-300">Ej byggd: {row.missingRoutes.join(" ")}</div>
        )}
      </td>
      <td className="py-1.5 pr-2">
        {row.blocks === null ? <Missing /> : row.blocks.length === 0 ? "inga" : row.blocks.join(", ")}
        {row.blocksFallback && (
          <div className="text-[11px] text-amber-700 dark:text-amber-300">{row.blocksFallback}</div>
        )}
      </td>
      <td className="py-1.5 pr-2 whitespace-nowrap">
        {row.modelTier ? (
          <>
            {row.modelTier.label}
            {row.modelTier.latestOnly && <span className="text-muted-foreground text-[11px]"> (senaste)</span>}
          </>
        ) : (
          <Missing />
        )}
      </td>
      <td className="py-1.5 pr-2 whitespace-nowrap"><Value value={row.deployment} /></td>
    </tr>
  );
}

export function BuildFoundationTable({ rows }: { rows: BuildFoundationRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1 pr-2">Tid</th>
            <th className="py-1 pr-2">Bolag · chatt</th>
            <th className="py-1 pr-2">Ingång</th>
            <th className="py-1 pr-2">Typ</th>
            <th className="py-1 pr-2">Scaffold</th>
            <th className="py-1 pr-2">Variant</th>
            <th className="py-1 pr-2">Look</th>
            <th className="py-1 pr-2">Sidor planerade</th>
            <th className="py-1 pr-2">Sidor byggda</th>
            <th className="py-1 pr-2">Byggblock</th>
            <th className="py-1 pr-2">Modellnivå</th>
            <th className="py-1 pr-2">Miljö · commit</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <FoundationRow key={row.chatId} row={row} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
