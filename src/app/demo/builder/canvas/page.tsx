import type { Metadata } from "next";
import { InitCanvas } from "./init-canvas";
import "./canvas.css";

export const metadata: Metadata = { title: "Genereringscanvas · Byggdemo" };

export default function CanvasPage() {
  return <InitCanvas />;
}
