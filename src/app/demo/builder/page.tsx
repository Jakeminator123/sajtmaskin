import type { Metadata } from "next";
import { DemoWorkspace } from "../_components/demo-workspace";

export const metadata: Metadata = { title: "Byggaren · Demo" };

export default function DemoBuilderPage() {
  return <DemoWorkspace />;
}
