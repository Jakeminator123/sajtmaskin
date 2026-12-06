import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { demoAlinaAccess } from "../_lib/live-alina";
import { DemoWorkspace } from "../_components/demo-workspace";
import { StudioInit } from "../_components/studio-init";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";

export const metadata: Metadata = { title: "Byggaren · Demo" };
export const dynamic = "force-dynamic";

export default async function DemoBuilderPage({ searchParams }: {
  searchParams?: Promise<{ guide?: string; resume?: string; source?: string; project?: string; promptId?: string; chatId?: string }>;
} = {}) {
  const params = await searchParams;
  if (params?.guide === "rosa") {
    if (process.env.VERCEL_ENV === "production") notFound();
    const query = params.resume ? "?" + new URLSearchParams({ resume: params.resume }) : "";
    redirect("/atlas/mall" + query);
  }
  if (params?.source === GUIDED_BUILD_SOURCE && params.project && (params.promptId || params.chatId)) {
    const { getCurrentUserFromCookies } = await import("@/lib/auth/auth");
    const owner = await getCurrentUserFromCookies();
    return <StudioInit key={params.project} project={params.project} ownerId={owner?.id ?? null} />;
  }
  const access = await demoAlinaAccess();
  return <DemoWorkspace liveAlina={access.voice} liveAdvice={access.text} />;
}
