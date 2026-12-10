import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BuildFoundationTable, MISSING } from "@/components/atlas/build-foundation-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toBuildFoundationRow, type BuildFoundationRow } from "@/lib/atlas/build-foundation";
import { getAdminUserForPage } from "@/lib/auth/admin";
import {
  BUILD_FOUNDATION_PAGE_SIZE,
  getBuildFoundation,
  listBuildFoundations,
  normalizeChatIdQuery,
} from "@/lib/db/services/admin-build-foundation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Byggets grundval · Admin" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function BuildFoundationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The layout gates /admin too, but layout and page render in parallel: check
  // here as well so a non-admin request never reaches the database read.
  const access = await getAdminUserForPage();
  if (!access.ok) {
    if (access.reason === "denied") redirect("/");
    return null;
  }

  const params = await searchParams;
  const chatQuery = first(params.chat)?.trim() ?? "";
  const chatId = chatQuery ? normalizeChatIdQuery(chatQuery) : null;
  const pageNumber = Math.max(1, Number.parseInt(first(params.sida) ?? "1", 10) || 1);

  let rows: BuildFoundationRow[] = [];
  let hasMore = false;
  let notice: string | null = null;
  if (chatQuery) {
    const stored = chatId ? await getBuildFoundation(chatId) : null;
    if (stored) rows = [toBuildFoundationRow(stored)];
    else notice = chatId ? "Ingen chatt med det id:t." : "Ogiltigt chatt-id.";
  } else {
    const listed = await listBuildFoundations(pageNumber);
    rows = listed.rows.map(toBuildFoundationRow);
    hasMore = listed.hasMore;
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Byggets grundval</CardTitle>
          <CardDescription>
            Vad varje bygge valde från start, ur det som redan sparas. Uppgifter som inte sparades visas som «{MISSING}».
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-xs">
              Chatt-id
              <input
                name="chat"
                defaultValue={chatQuery}
                className="border-input bg-background h-9 w-72 rounded-md border px-2 text-sm"
              />
            </label>
            <button type="submit" className="bg-primary text-primary-foreground h-9 rounded-md px-4 text-sm font-medium">
              Slå upp
            </button>
            {chatQuery && (
              <Link href="/admin/grundval" className="text-sm underline">
                Visa senaste
              </Link>
            )}
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{chatQuery ? "Bygge" : `Senaste byggena, sida ${pageNumber}`}</CardTitle>
          <CardDescription>
            Planerade sidor kommer ur ruttplanen, byggda sidor ur första versionens filer. Modellnivå «(senaste)» betyder
            att startnivån inte sparades.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {notice ? (
            <p className="text-sm">{notice}</p>
          ) : rows.length === 0 ? (
            <p className="text-sm">Inga byggen.</p>
          ) : (
            <BuildFoundationTable rows={rows} />
          )}
          {!chatQuery && (
            <div className="flex gap-4 text-sm">
              {pageNumber > 1 && (
                <Link href={`/admin/grundval?sida=${pageNumber - 1}`} className="underline">
                  Nyare
                </Link>
              )}
              {hasMore && (
                <Link href={`/admin/grundval?sida=${pageNumber + 1}`} className="underline">
                  Äldre
                </Link>
              )}
              <span className="text-muted-foreground">{BUILD_FOUNDATION_PAGE_SIZE} per sida</span>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
