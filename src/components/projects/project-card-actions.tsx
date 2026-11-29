import Link from "next/link";
import { PencilLine, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ProjectSite } from "@/lib/projects/project-client";
import type { BuilderUi } from "@/lib/builder/studio-ui";
import {
  projectCardBuilderHref,
  projectCardManageHref,
  projectCardMode,
} from "@/lib/projects/project-card-mode";

export function ProjectCardActions({
  projectId,
  builderUi,
  site,
}: {
  projectId: string;
  builderUi?: BuilderUi;
  site: ProjectSite | null | undefined;
}) {
  const mode = projectCardMode(site);
  const manageHref = projectCardManageHref(projectId, builderUi);
  const editHref = projectCardBuilderHref(projectId, builderUi);
  const manageIsPrimary = mode === "live" || mode === "progress" || mode === "problem";

  if (mode === "loading") {
    return (
      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Button asChild variant="outline" className="w-full gap-2">
          <Link href={manageHref}>
            <Settings2 className="h-4 w-4" />
            Hantera sajt
          </Link>
        </Button>
        <Button asChild variant="outline" className="w-full gap-2">
          <Link href={editHref}>
            <PencilLine className="h-4 w-4" />
            Redigera
          </Link>
        </Button>
      </div>
    );
  }

  // `/projects/[id]` treats a missing overview as "Projektet hittades inte".
  // A confirmed `null` must not keep a manage CTA that 404:s.
  if (mode === "legacy") {
    return (
      <div className="mt-4 grid grid-cols-1 gap-2">
        <Button asChild className="bg-brand-teal hover:bg-brand-teal/90 w-full gap-2">
          <Link href={editHref}>
            <PencilLine className="h-4 w-4" />
            Öppna i byggaren
          </Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
      {manageIsPrimary ? (
        <>
          <Button asChild className="bg-brand-teal hover:bg-brand-teal/90 w-full gap-2">
            <Link href={manageHref}>
              <Settings2 className="h-4 w-4" />
              Hantera sajt
            </Link>
          </Button>
          <Button asChild variant="outline" className="w-full gap-2">
            <Link href={editHref}>
              <PencilLine className="h-4 w-4" />
              Redigera
            </Link>
          </Button>
        </>
      ) : (
        <>
          <Button asChild className="bg-brand-teal hover:bg-brand-teal/90 w-full gap-2">
            <Link href={editHref}>
              <PencilLine className="h-4 w-4" />
              Fortsätt bygga
            </Link>
          </Button>
          <Button asChild variant="outline" className="w-full gap-2">
            <Link href={manageHref}>
              <Settings2 className="h-4 w-4" />
              Hantera sajt
            </Link>
          </Button>
        </>
      )}
    </div>
  );
}
