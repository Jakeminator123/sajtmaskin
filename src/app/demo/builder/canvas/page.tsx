import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
import { buildInitSheet } from "@/lib/atlas/init-sheet";
import { CatalogProvider } from "./catalog-context";
import { InitCanvas } from "./init-canvas";
import "./canvas.css";
import "@/components/atlas/init-atlas.css";

export const metadata: Metadata = { title: "Genereringscanvas · Byggdemo" };

export default function CanvasPage() {
  const localAtlas =
    process.env.NODE_ENV === "development" &&
    existsSync(join(process.cwd(), "public/demo/atlas-lokalt.html"));
  return (
    <CatalogProvider sheet={buildInitSheet()}>
      <InitCanvas localAtlas={localAtlas} />
    </CatalogProvider>
  );
}
