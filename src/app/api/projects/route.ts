import { NextRequest, NextResponse } from "next/server";
import {
  createProject,
  getAllProjectsForOwner,
  getProjectDemoUrls,
} from "@/lib/db/services/projects";
import type { Project } from "@/lib/db/services/shared";
import { canCreateProject } from "@/lib/projects/project-cleanup";
import {
  invalidateProjectListCache,
  readProjectListCache,
  writeProjectListCache,
} from "@/lib/projects/project-list-cache";
import { isPaidProjectTier, projectLimitResponseBody } from "@/lib/projects/project-limit";
import { getCurrentUser } from "@/lib/auth/auth";
import { ensureSessionIdFromRequest, getSessionIdFromRequest } from "@/lib/auth/session";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// GET /api/projects - List all projects
export async function GET(request: NextRequest) {
  try {
    const user = await getCurrentUser(request);
    const sessionId = getSessionIdFromRequest(request);
    const userId = user?.id ?? null;

    // Versionen läses före databasen, så en ändring under läsningen inte
    // skrivs över av den gamla listan.
    const cached = await readProjectListCache<Array<Project & { demo_url?: string | null }>>(
      userId,
      sessionId,
    );
    if (cached.hit) {
      console.info("[API/projects] Redis cache hit");
      return NextResponse.json({
        success: true,
        projects: cached.value,
        cached: true,
      });
    }

    const projects = await getAllProjectsForOwner({
      userId: user?.id ?? null,
      sessionId,
    });

    // Korten behöver bara förhandsadressen: en fråga för hela listan.
    const demoUrls = await getProjectDemoUrls(projects.map((project) => project.id));
    const projectsWithPreview = projects.map((project) => ({
      ...project,
      demo_url: demoUrls.get(project.id) ?? null,
    }));

    // Under versionen som lästes före databasen (120 s).
    await writeProjectListCache(userId, sessionId, cached.stamp, projectsWithPreview);

    return NextResponse.json({ success: true, projects: projectsWithPreview, cached: false });
  } catch (error: unknown) {
    console.error("[API] Failed to get projects:", error);
    return NextResponse.json({ success: false, error: "Failed to get projects" }, { status: 500 });
  }
}

// POST /api/projects - Create new project
export async function POST(request: NextRequest) {
  const session = ensureSessionIdFromRequest(request);
  const attachSessionCookie = (response: Response) => {
    const setCookies =
      session.setCookies ?? (session.setCookie ? [session.setCookie] : []);
    for (const setCookie of setCookies) {
      response.headers.append("Set-Cookie", setCookie);
    }
    return response;
  };
  try {
    const body = asRecord(await request.json().catch(() => null));
    if (!body) {
      return attachSessionCookie(
        NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 }),
      );
    }
    const { name, category, description } = body;

    if (typeof name !== "string" || !name.trim()) {
      return attachSessionCookie(
        NextResponse.json({ success: false, error: "Project name is required" }, { status: 400 }),
      );
    }
    if (
      (category !== undefined && category !== null && typeof category !== "string") ||
      (description !== undefined && description !== null && typeof description !== "string")
    ) {
      return attachSessionCookie(
        NextResponse.json({ success: false, error: "Invalid project data" }, { status: 400 }),
      );
    }
    const normalizedCategory =
      typeof category === "string" ? category.trim() || undefined : undefined;
    const normalizedDescription =
      typeof description === "string" ? description.trim() || undefined : undefined;

    // Get user and session from request (cookies, not body)
    const user = await getCurrentUser(request);
    const sessionId = session.sessionId;
    if (normalizedCategory === "kostnadsfri" && !user?.id) {
      return attachSessionCookie(
        NextResponse.json(
          {
            success: false,
            error: "Logga in för att bygga hemsidan.",
            requiresAuth: true,
          },
          { status: 401 },
        ),
      );
    }
    const isPaidUser = isPaidProjectTier(user);

    const limitCheck = await canCreateProject(user?.id || null, sessionId || null, isPaidUser);

    if (!limitCheck.allowed) {
      console.info("[API/projects] Project limit reached:", {
        userId: user?.id,
        sessionId,
        current: limitCheck.current,
        limit: limitCheck.limit,
      });
      return attachSessionCookie(
        NextResponse.json(
          projectLimitResponseBody(limitCheck),
          { status: 403 },
        ),
      );
    }

    const project = await createProject(
      name.trim(),
      normalizedCategory,
      normalizedDescription,
      user ? undefined : sessionId || undefined, // sessionId only for anonymous
      user?.id, // userId for authenticated
    );

    // Invalidate projects list caches
    await invalidateProjectListCache(user?.id ?? null, sessionId);

    return attachSessionCookie(
      NextResponse.json({
        success: true,
        project,
        projectsRemaining: limitCheck.limit - limitCheck.current - 1,
      }),
    );
  } catch (error: unknown) {
    console.error("[API] Failed to create project:", error);
    return attachSessionCookie(
      NextResponse.json({ success: false, error: "Failed to create project" }, { status: 500 }),
    );
  }
}
