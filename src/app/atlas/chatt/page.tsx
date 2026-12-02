import type { Metadata } from "next";
import { Workbench } from "./workbench";
import "./workbench.css";

export const metadata: Metadata = { title: "Provchatt · Sajtmaskins atlas" };

export default function AtlasChatPage() {
  return <Workbench />;
}
