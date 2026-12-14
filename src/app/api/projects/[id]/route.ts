import { NextRequest, NextResponse } from "next/server";
import {
  deleteProject,
  getProjectByIdForOwner,
  getProjectData,
  renameProjectIfNameIs,
  updateProject,
} from "@/lib/db/services/projects";
import { getCurrentUser } from "@/lib/auth/auth";
import { getSessionIdFromRequest } from "@/lib/auth/session";
import { readProjectDataCache, writeProjectDataCache } from "@/lib/projects/project-cache";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const MAX_PROJECT_ID_CHARS = 200;
const PROJECT_FIELD_LIMITS = {
  name: 200,
  category: 100,
  description: 5_000,
  thumbnail_path: 4_096,
} as const;

function invalidProjectId(id: string): boolean {
  return !id || id.length > MAX_PROJECT_ID_CHARS;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// GET /api/projects/[id] - Get single project with data
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (invalidProjectId(id)) {
      return NextResponse.json({ success: false, error: "Invalid project ID" }, { status: 400 });
    }
    const user = await getCurrentUser(request);
    const sessionId = getSessionIdFromRequest(request);

    // Ägaren prövas mot databasen också vid träff: ett gästprojekt som tagits
    // över eller raderats ska sluta svaras direkt, inte när posten går ut.
    // Cacheläsningen (och dess version) måste ske före `getProjectData`.
    const [cached, project] = await Promise.all([
      readProjectDataCache(id),
      getProjectByIdForOwner(id, {
        userId: user?.id ?? null,
        sessionId,
      }),
    ]);

    if (!project) {
      return NextResponse.json({ success: false, error: "Project not found" }, { status: 404 });
    }

    if (cached.hit) {
      console.info("[API/projects/:id] Redis cache hit for", id);
      return NextResponse.json({
        success: true,
        project,
        data: cached.value,
        cached: true,
      });
    }

    const projectData = await getProjectData(id);
    await writeProjectDataCache(id, cached.stamp, projectData);

    return NextResponse.json({
      success: true,
      project,
      data: projectData,
      cached: false,
    });
  } catch (error: unknown) {
    console.error("[API] Failed to get project:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to get project",
      },
      { status: 500 },
    );
  }
}

// PUT /api/projects/[id] - Update project
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (invalidProjectId(id)) {
      return NextResponse.json({ success: false, error: "Invalid project ID" }, { status: 400 });
    }
    const body = asRecord(await request.json().catch(() => null));
    if (!body) {
      return NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 });
    }
    const updateFields = ["name", "category", "description", "thumbnail_path"] as const;
    if (updateFields.some((field) => field in body && typeof body[field] !== "string")) {
      return NextResponse.json({ success: false, error: "Invalid project data" }, { status: 400 });
    }
    if (
      updateFields.some(
        (field) => typeof body[field] === "string" && body[field].length > PROJECT_FIELD_LIMITS[field],
      )
    ) {
      return NextResponse.json({ success: false, error: "Project data is too long" }, { status: 400 });
    }
    // `ifNameIs`: rename only while the stored name is still this one (the
    // builder's placeholder). Only `name` is written on this path.
    const ifNameIs = body.ifNameIs;
    if (
      ifNameIs !== undefined &&
      (typeof ifNameIs !== "string" ||
        ifNameIs.length > PROJECT_FIELD_LIMITS.name ||
        typeof body.name !== "string" ||
        !body.name.trim())
    ) {
      return NextResponse.json({ success: false, error: "Invalid project data" }, { status: 400 });
    }
    const user = await getCurrentUser(request);
    const sessionId = getSessionIdFromRequest(request);

    const ownerScope = { userId: user?.id ?? null, sessionId };
    const existing = await getProjectByIdForOwner(id, ownerScope);
    if (!existing) {
      return NextResponse.json({ success: false, error: "Project not found" }, { status: 404 });
    }

    // Cachen nollas i `renameProjectIfNameIs` och `updateProject` (project-cache.ts).
    if (typeof ifNameIs === "string") {
      const renamed = await renameProjectIfNameIs(id, ifNameIs, body.name as string, ownerScope);
      if (!renamed) {
        return NextResponse.json({ success: true, renamed: false, project: existing });
      }
      return NextResponse.json({ success: true, renamed: true, project: renamed });
    }

    const updated = await updateProject(id, body, ownerScope);

    return NextResponse.json({ success: true, project: updated });
  } catch (error: unknown) {
    console.error("[API] Failed to update project:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to update project",
      },
      { status: 500 },
    );
  }
}

// DELETE /api/projects/[id] - Delete project
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (invalidProjectId(id)) {
      return NextResponse.json({ success: false, error: "Invalid project ID" }, { status: 400 });
    }
    const user = await getCurrentUser(request);
    const sessionId = getSessionIdFromRequest(request);

    const ownerScope = { userId: user?.id ?? null, sessionId };
    const existing = await getProjectByIdForOwner(id, ownerScope);
    if (!existing) {
      return NextResponse.json({ success: false, error: "Project not found" }, { status: 404 });
    }

    // Nollar ägarens listor (`deleteProject` → project-cache.ts).
    const deleted = await deleteProject(id, ownerScope);

    if (!deleted) {
      return NextResponse.json({ success: false, error: "Project not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error("[API] Failed to delete project:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to delete project",
      },
      { status: 500 },
    );
  }
}
