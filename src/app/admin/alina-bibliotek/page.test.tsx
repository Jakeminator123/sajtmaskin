import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { admin, redirect } = vi.hoisted(() => ({
  admin: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("@/lib/auth/admin", () => ({ getAdminUserForPage: admin }));
vi.mock("next/navigation", () => ({ redirect }));
// The lab itself is a heavy client surface with its own tests; the page only gates and greets.
vi.mock("@/components/alina-library/LibraryLab", () => ({
  LibraryLab: ({ firstName, registries }: { firstName: string | null; registries: { namespace: string }[] }) => (
    <div data-testid="library-lab" data-first-name={firstName ?? ""}>{registries.map((r) => r.namespace).join(" ")}</div>
  ),
}));

const { default: AlinaLibraryPage } = await import("./page");

async function render(query: { [key: string]: string | string[] | undefined } = {}) {
  const element = await AlinaLibraryPage({ searchParams: Promise.resolve(query) });
  return element ? renderToStaticMarkup(element) : "";
}

describe("/admin/alina-bibliotek", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends a non-admin away and renders nothing when the check itself fails", async () => {
    admin.mockResolvedValue({ ok: false, reason: "denied" });
    await expect(render()).rejects.toThrow("NEXT_REDIRECT /");
    admin.mockResolvedValue({ ok: false, reason: "unavailable", message: "db down" });
    expect(await render()).toBe("");
  });

  it("opens the lab with the admin's first name", async () => {
    admin.mockResolvedValue({ ok: true, user: { id: "a", email: "admin@example.test", name: "  Jakob Eberg " } });
    expect(await render()).toContain('data-first-name="Jakob"');
    admin.mockResolvedValue({ ok: true, user: { id: "a", email: "admin@example.test", name: null } });
    expect(await render()).toContain('data-first-name=""');
  });

  it("redirects old project bookmarks to the builder after the admin check", async () => {
    admin.mockResolvedValue({ ok: true, user: { id: "a", email: "admin@example.test", name: "Jakob" } });
    await expect(render({ projekt: " proj-1 " })).rejects.toThrow("NEXT_REDIRECT /builder?project=proj-1&skiss=1");
    await expect(render({ projekt: ["proj-2", "proj-3"] })).rejects.toThrow("/builder?project=proj-2&skiss=1");
    await expect(render({ projekt: "a&other=b" })).rejects.toThrow("/builder?project=a%26other%3Db&skiss=1");
    expect(await render()).toContain("@shadcn");
    expect(await render({ projekt: "x".repeat(201) })).toContain("@shadcn");
  });
});
