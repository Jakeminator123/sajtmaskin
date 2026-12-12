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

export default async function AlinaLibraryPage() {
  // The layout gates /admin too, but layout and page render in parallel: check here as well.
  const access = await getAdminUserForPage();
  if (!access.ok) {
    if (access.reason === "denied") redirect("/");
    return null;
  }
  return <LibraryLab firstName={adminFirstName(access.user.name)} />;
}
