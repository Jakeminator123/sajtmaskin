import { redirect } from "next/navigation";
import { GuidedAlinaProjectProvider } from "@/components/builder/shell/GuidedAlinaRead";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";
import { classicBuilderHref, type BuilderSearchParams } from "@/lib/builder/studio-ui";
import { isRosaAlinaTextAvailable } from "@/lib/openclaw/alina-rosa-availability";
import { BuilderPageClient } from "./BuilderPageClient";

export default async function BuilderPage({
  searchParams,
}: {
  searchParams: Promise<BuilderSearchParams>;
}) {
  const params = await searchParams;
  if ([params.ui].flat().includes("studio")) redirect(classicBuilderHref(params));
  if (
    params.source === GUIDED_BUILD_SOURCE &&
    typeof params.project === "string" &&
    params.project &&
    isRosaAlinaTextAvailable()
  ) {
    const { getAdminUserForPage } = await import("@/lib/auth/admin");
    const admin = await getAdminUserForPage();
    if (admin.ok) {
      const { getProjectByIdForOwner } = await import("@/lib/db/services/projects");
      const project = await getProjectByIdForOwner(params.project, { userId: admin.user.id }).catch(
        (error) => {
          console.error("[builder] Could not verify guided Alina project", error);
          return null;
        },
      );
      if (
        project &&
        project.user_id === admin.user.id &&
        project.category === GUIDED_BUILD_SOURCE
      ) {
        return (
          <GuidedAlinaProjectProvider projectId={project.id}>
            <BuilderPageClient />
          </GuidedAlinaProjectProvider>
        );
      }
    }
  }
  return <BuilderPageClient />;
}
