import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { classicBuilderHref } from "@/lib/builder/studio-ui";

/** Compatibility for bookmarks from the original preview. */
export function GET(request: NextRequest) {
  if (process.env.VERCEL_ENV === "production") return new Response(null, { status: 404 });
  const params = request.nextUrl.searchParams;
  if (params.getAll("demo").includes("1")) redirect("/demo");
  if (params.getAll("project").some(Boolean) || params.getAll("chatId").some(Boolean)) {
    redirect(classicBuilderHref(params));
  }
  redirect("/demo");
}
