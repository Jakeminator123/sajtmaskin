import { redirect } from "next/navigation";
import { classicBuilderHref, type BuilderSearchParams } from "@/lib/builder/studio-ui";
import { BuilderPageClient } from "./BuilderPageClient";

export default async function BuilderPage({ searchParams }: { searchParams: Promise<BuilderSearchParams> }) {
  const params = await searchParams;
  if ([params.ui].flat().includes("studio")) redirect(classicBuilderHref(params));
  return <BuilderPageClient />;
}
