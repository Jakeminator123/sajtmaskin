import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ControlMapView } from "@/components/atlas/control-map-view";
import { getAdminUserForPage } from "@/lib/auth/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Styrkartan · Admin" };

export default async function ControlMapPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The layout gates /admin too, but layout and page render in parallel: check here as well.
  const access = await getAdminUserForPage();
  if (!access.ok) {
    if (access.reason === "denied") redirect("/");
    return null;
  }
  return <ControlMapView searchParams={await searchParams} />;
}
