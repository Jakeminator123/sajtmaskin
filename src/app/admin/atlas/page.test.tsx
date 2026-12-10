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

const { default: ControlMapPage } = await import("./page");
const { getControlRow } = await import("@/lib/atlas/control-map");

async function render(params: Record<string, string> = {}) {
  const element = await ControlMapPage({ searchParams: Promise.resolve(params) });
  return element ? renderToStaticMarkup(element) : "";
}

describe("/admin/atlas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    admin.mockResolvedValue({ ok: true, user: { id: "admin", email: "admin@example.test" } });
  });

  it("requires admin", async () => {
    admin.mockResolvedValue({ ok: false, reason: "denied" });
    await expect(render()).rejects.toThrow("NEXT_REDIRECT /");
    admin.mockResolvedValue({ ok: false, reason: "unavailable", message: "db down" });
    expect(await render()).toBe("");
  });

  it("shows a locked row with its reason and no change order; an editable row has one", async () => {
    const html = await render();
    expect(html).toContain('data-testid="row-A1"');
    expect(html).toContain(getControlRow("A1")?.reason);
    expect(html).not.toContain('data-testid="change-order-A1"');
    expect(html).toContain('data-testid="change-order-E1"');
    expect(html).toContain("Kopiera ändringsorder");
  });

  it("filters on class, area and search via GET", async () => {
    const locked = await render({ klass: "last" });
    expect(locked).toContain('data-testid="row-A1"');
    expect(locked).not.toContain('data-testid="row-E1"');
    expect(locked).not.toContain('data-testid="row-A7"');
    expect(locked).not.toContain("Kopiera ändringsorder");
    expect(locked).toMatch(/<option value="last" selected="">/);

    const editable = await render({ klass: "andringsbar", omrade: "f" });
    expect(editable).toContain('data-testid="row-F1"');
    expect(editable).not.toContain('data-testid="row-F4"');
    expect(editable).not.toContain('data-testid="row-E1"');

    const search = await render({ q: "sidtak" });
    expect(search).toContain('data-testid="row-B7b"');
    expect(search).not.toContain('data-testid="row-B7a"');
  });

  it("shows current values with colour swatches and the model's origin", async () => {
    const html = await render({ omrade: "J" });
    expect(html).toMatch(/data-testid="row-J1"[\s\S]*data-testid="control-values"/);
    expect(html).toMatch(/>(miljö|manifest)</);
    const looks = await render({ q: "looks:" });
    expect(looks).toContain("background-color:oklch(");
  });
});
