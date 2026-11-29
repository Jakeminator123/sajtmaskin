import { notFound, redirect } from "next/navigation";
import { classicBuilderHref, type BuilderSearchParams } from "@/lib/builder/studio-ui";

export default async function BuilderLabPage({ searchParams }: { searchParams: Promise<BuilderSearchParams> }) {
  if (process.env.VERCEL_ENV === "production") notFound();
  const params = await searchParams;
  if ([params.demo].flat().includes("1")) redirect("/demo");
  if ([params.project, params.chatId].flat().some(Boolean)) redirect(classicBuilderHref(params));
  redirect("/demo");
}
