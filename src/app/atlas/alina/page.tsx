import type { Metadata } from "next";
import { buildAlinaPathSheet, readAlinaPathQuery, type AlinaPathQuery } from "@/lib/atlas/alina-path";
import { atlasSourceRevision } from "@/lib/atlas/source-revision";
import { AlinaPathView } from "@/components/atlas/alina-path-sheet";
import { AtlasSourceProvider } from "@/components/atlas/source-link";
import "./alina.css";

export const metadata: Metadata = { title: "Alinas väg till byggaren · Sajtmaskins atlas" };

export default async function AlinaPathPage({ searchParams }: { searchParams: Promise<AlinaPathQuery> }) {
  const sheet = buildAlinaPathSheet(readAlinaPathQuery(await searchParams));
  return (
    <AtlasSourceProvider revision={atlasSourceRevision(process.cwd())}>
      <AlinaPathView sheet={sheet} />
    </AtlasSourceProvider>
  );
}
