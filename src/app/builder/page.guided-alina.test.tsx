import { beforeEach, describe, expect, it, vi } from "vitest";
import { GuidedAlinaProjectProvider } from "@/components/builder/shell/GuidedAlinaRead";
import { BuilderPageClient } from "./BuilderPageClient";
import BuilderPage from "./page";

const { available, admin, project } = vi.hoisted(() => ({
  available: vi.fn(),
  admin: vi.fn(),
  project: vi.fn(),
}));
vi.mock("@/lib/openclaw/alina-rosa-availability", () => ({ isRosaAlinaTextAvailable: available }));
vi.mock("@/lib/auth/admin", () => ({ getAdminUserForPage: admin }));
vi.mock("@/lib/db/services/projects", () => ({ getProjectByIdForOwner: project }));
vi.mock("@/components/builder/shell/GuidedAlinaRead", () => ({
  GuidedAlinaProjectProvider: () => null,
}));
vi.mock("./BuilderPageClient", () => ({ BuilderPageClient: () => null }));

const params = { source: "guided-init", project: "mine", chatId: "chat" };
const page = (query = params) => BuilderPage({ searchParams: Promise.resolve(query) });

describe("normal builder's guided Alina entry", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    available.mockReturnValue(true);
    admin.mockResolvedValue({ ok: true, user: { id: "owner" } });
    project.mockResolvedValue({ id: "mine", user_id: "owner", category: "guided-init" });
  });

  it("mounts only for the current admin's saved guided project", async () => {
    const result = await page();
    expect(project).toHaveBeenCalledWith("mine", { userId: "owner" });
    expect(result.type).toBe(GuidedAlinaProjectProvider);
    expect(result.props.projectId).toBe("mine");
  });

  it("skips owner lookups on ordinary builds and disabled surfaces", async () => {
    expect((await page({ ...params, source: "prompt" })).type).toBe(BuilderPageClient);
    available.mockReturnValue(false);
    expect((await page()).type).toBe(BuilderPageClient);
    expect(admin).not.toHaveBeenCalled();
    expect(project).not.toHaveBeenCalled();
  });

  it("requires admin even on a guided URL", async () => {
    admin.mockResolvedValue({ ok: false, reason: "denied" });
    expect((await page()).type).toBe(BuilderPageClient);
    expect(project).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { user_id: "another", category: "guided-init" },
    { user_id: "owner", category: null },
  ])("withholds Alina for a missing, foreign or ordinary project (%j)", async (record) => {
    project.mockResolvedValue(record);
    expect((await page()).type).toBe(BuilderPageClient);
  });
});
