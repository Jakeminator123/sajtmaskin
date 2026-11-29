import type { Metadata } from "next";
import { getAdminUserForPage } from "@/lib/auth/admin";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { DemoWorkspace } from "../_components/demo-workspace";

export const metadata: Metadata = { title: "Byggaren · Demo" };
export const dynamic = "force-dynamic";

export default async function DemoBuilderPage() {
  const liveAlina = process.env.VERCEL_ENV !== "production" && Boolean(hostedAlina()) && (await getAdminUserForPage()).ok;
  return <DemoWorkspace liveAlina={liveAlina} />;
}
