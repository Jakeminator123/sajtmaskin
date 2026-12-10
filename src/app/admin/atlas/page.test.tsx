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

  it("separates targets from read-only context, and names the variables that outrank a default", async () => {
    const area = await render({ omrade: "L" });
    const l6 = area.slice(area.indexOf('data-testid="row-L6"'), area.indexOf('data-testid="row-L7"'));
    const targets = l6.slice(l6.indexOf("Ändra här:"), l6.indexOf("Läs, ändra inte:"));
    const context = l6.slice(l6.indexOf("Läs, ändra inte:"), l6.indexOf('data-testid="change-order-L6"'));
    expect(targets).toContain("const CATALOG");
    expect(targets).not.toContain("NO_INVENTION");
    expect(context).toMatch(/<code>src\/lib\/kostnadsfri\/alina-plan\.ts<\/code>[\s\S]*NO_INVENTION/);
    const k4 = await render({ q: "AI-bild i öppningen" });
    expect(k4).toMatch(/data-testid="env-K4"[\s\S]*SAJTMASKIN_AI_OPENING_IMAGE_QUALITY[\s\S]*(satt här|inte satt här|satt men avvisad)/);
  });

  it("shows what must stay in a row's targets, and what each variable decides", async () => {
    const area = await render({ omrade: "L" });
    const l6 = area.slice(area.indexOf('data-testid="row-L6"'), area.indexOf('data-testid="row-L7"'));
    const keep = l6.slice(l6.indexOf('data-testid="keep-L6"'), l6.indexOf('data-testid="change-order-L6"'));
    expect(keep).toContain("Måste stå kvar:");
    expect(keep).toContain("${NO_INVENTION}");
    expect(keep).toContain("Never invent");
    const j4 = await render({ q: "Briefmodell" });
    // The row's own block, not the order text the copy button also renders.
    const env = j4.slice(j4.indexOf('data-testid="env-J4"'), j4.indexOf("Ändra här:"));
    const assist = getControlRow("J4")?.envKeys?.find(({ key }) => key === "SAJTMASKIN_ASSIST_MODEL");
    expect(env).toContain("SAJTMASKIN_ASSIST_MODEL");
    expect(env).toContain(`Styr: ${assist?.scope ?? "missing scope"}`);
  });

  it("shows the same kind of file for other variants, and the ground rule in the order", async () => {
    const { ORDER_GROUND_RULE } = await import("@/lib/atlas/change-order");
    const area = await render({ omrade: "E" });
    const e1 = area.slice(area.indexOf('data-testid="row-E1"'), area.indexOf('data-testid="row-E2"'));
    const siblings = e1.slice(e1.indexOf('data-testid="siblings-E1"'), e1.indexOf('data-testid="change-order-E1"'));
    expect(siblings).toContain("Samma slags fil för andra varianter:");
    expect(siblings).toContain(getControlRow("E1")?.siblings?.pattern ?? "missing pattern");
    expect(e1.slice(e1.indexOf('data-testid="change-order-E1"'))).toContain(ORDER_GROUND_RULE);
  });

  it("shows current values with colour swatches and the model's origin", async () => {
    const html = await render({ omrade: "J" });
    expect(html).toMatch(/data-testid="row-J1"[\s\S]*data-testid="control-values"/);
    expect(html).toMatch(/>(miljö|manifest)</);
    const looks = await render({ q: "looks:" });
    expect(looks).toContain("background-color:oklch(");
  });
});
