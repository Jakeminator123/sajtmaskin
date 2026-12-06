import type { Metadata } from "next";
import { RosaWorkspace } from "./rosa-workspace";
import "../demo/builder/canvas/canvas.css";
import "../atlas/chatt/workbench.css";

export const metadata: Metadata = { title: "Rosa kartan och provchatten · Sajtmaskin" };

export default function RosaPage() {
  return <RosaWorkspace />;
}
