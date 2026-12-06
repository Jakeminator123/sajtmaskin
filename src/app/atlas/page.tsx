import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import { canTalkToDemoAlina } from "../demo/_lib/live-alina";
import { buildInitSheet } from "@/lib/atlas/init-sheet";
import { atlasSourceRevision } from "@/lib/atlas/source-revision";
import { AtlasSourceProvider } from "@/components/atlas/source-link";
import { CatalogProvider } from "../demo/builder/canvas/catalog-context";
import { InitCanvas } from "../demo/builder/canvas/init-canvas";
import { isStageId } from "../demo/builder/canvas/stages";
import "../demo/builder/canvas/canvas.css";
import "@/components/atlas/init-atlas.css";

export const metadata: Metadata = { title: "Genereringsatlas · Sajtmaskin" };

export default async function CanvasPage({
  searchParams,
}: {
  searchParams: Promise<{ steg?: string | string[] }>;
}) {
  const { steg } = await searchParams;
  const liveAlina = await canTalkToDemoAlina();
  const initialStage = isStageId(steg) ? steg : undefined;
  const localAtlas =
    process.env.NODE_ENV === "development" &&
    existsSync(join(process.cwd(), "public/demo/atlas-lokalt.html"));
  return (
    <AtlasSourceProvider revision={atlasSourceRevision(process.cwd())}>
      <CatalogProvider sheet={buildInitSheet()}>
        <InitCanvas
          key={initialStage ?? "prompt"}
          liveAlina={liveAlina}
          localAtlas={localAtlas}
          initialStage={initialStage}
        />
      </CatalogProvider>
    </AtlasSourceProvider>
  );
}
