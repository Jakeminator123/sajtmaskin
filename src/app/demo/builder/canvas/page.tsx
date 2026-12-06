import { notFound, redirect } from "next/navigation";
import { isStageId } from "./stages";

export default async function CanvasBookmark({ searchParams }: {
  searchParams: Promise<{ steg?: string | string[] }>;
}) {
  if (process.env.VERCEL_ENV === "production") notFound();
  const { steg } = await searchParams;
  redirect(isStageId(steg) ? "/atlas?steg=" + steg : "/atlas");
}
