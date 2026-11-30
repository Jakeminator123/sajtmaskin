import type { Metadata } from "next";
import { getAdminUserForPage } from "@/lib/auth/admin";
import { isRosaAlinaTextAvailable } from "@/lib/openclaw/alina-rosa-availability";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { DemoWorkspace } from "../_components/demo-workspace";

export const metadata: Metadata = { title: "Byggaren · Demo" };
export const dynamic = "force-dynamic";

export default async function DemoBuilderPage({ searchParams }: { searchParams?: Promise<{ guide?: string }> } = {}) {
  const guided = (await searchParams)?.guide === "rosa";
  const voiceConfigured = process.env.VERCEL_ENV !== "production" && Boolean(hostedAlina());
  const textConfigured = guided && isRosaAlinaTextAvailable();
  const admin = (voiceConfigured || textConfigured) && (await getAdminUserForPage()).ok;
  return <DemoWorkspace key={guided ? "guide" : "demo"} liveAlina={voiceConfigured && admin} guided={guided}
    adviceAccess={!textConfigured ? "offline" : admin ? "available" : "guest"} />;
}
