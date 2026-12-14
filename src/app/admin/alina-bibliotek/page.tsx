import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LibraryLab } from "@/components/alina-library/LibraryLab";
import { getAdminUserForPage } from "@/lib/auth/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Alinas bibliotek · Admin" };

/** "Jakob Eberg" → "Jakob". Null when the account has no name. */
function adminFirstName(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first.slice(0, 40) : null;
}

/** `?projekt=<id>`: the project whose build basis keeps the sketch. The preparation routes prove it is the admin's own. */
function projectParam(value: string | string[] | undefined): string | null {
  const id = (Array.isArray(value) ? value[0] : value)?.trim();
  return id && id.length <= 200 ? id : null;
}

export default async function AlinaLibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  // The layout gates /admin too, but layout and page render in parallel: check here as well.
  const access = await getAdminUserForPage();
  if (!access.ok) {
    if (access.reason === "denied") redirect("/");
    return null;
  }
  const projectId = projectParam((await searchParams).projekt);
  return <LibraryLab firstName={adminFirstName(access.user.name)} projectId={projectId} />;
}
