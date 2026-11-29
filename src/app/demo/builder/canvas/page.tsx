import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import { buildInitSheet } from "@/lib/atlas/init-sheet";
import { CatalogProvider } from "./catalog-context";
import { InitCanvas } from "./init-canvas";
import "./canvas.css";
import "@/components/atlas/init-atlas.css";

export const metadata: Metadata = { title: "Genereringscanvas · Byggdemo" };

export default async function CanvasPage({
  searchParams,
}: {
  searchParams: Promise<{ steg?: string | string[] }>;
}) {
  const { steg } = await searchParams;
  const initialStage =
    steg === "scaffold" || steg === "variant" || steg === "dossiers" || steg === "package"
      ? steg
      : undefined;
  const localAtlas =
    process.env.NODE_ENV === "development" &&
    existsSync(join(process.cwd(), "public/demo/atlas-lokalt.html"));
  return (
    <CatalogProvider sheet={buildInitSheet()}>
      <InitCanvas
        key={initialStage ?? "prompt"}
        localAtlas={localAtlas}
        initialStage={initialStage}
      />
    </CatalogProvider>
  );
}
