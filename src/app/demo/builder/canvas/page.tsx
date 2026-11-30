import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import { getAdminUserForPage } from "@/lib/auth/admin";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { buildInitSheet } from "@/lib/atlas/init-sheet";
import { atlasSourceRevision } from "@/lib/atlas/source-revision";
import { AtlasSourceProvider } from "@/components/atlas/source-link";
import { CatalogProvider } from "./catalog-context";
import { InitCanvas } from "./init-canvas";
import { isStageId } from "./stages";
import "./canvas.css";
import "@/components/atlas/init-atlas.css";

export const metadata: Metadata = { title: "Genereringscanvas · Byggdemo" };

export default async function CanvasPage({
  searchParams,
}: {
  searchParams: Promise<{ steg?: string | string[] }>;
}) {
  const { steg } = await searchParams;
  const liveAlina = process.env.VERCEL_ENV !== "production" && Boolean(hostedAlina()) && (await getAdminUserForPage()).ok;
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
