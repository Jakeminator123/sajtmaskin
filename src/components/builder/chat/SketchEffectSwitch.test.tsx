/**
 * Effektbrytaren (L4 PR H2): läser effektens läge ur versionen som visas,
 * byter genom `…/site-effects` och lämnar den nya versionen till byggaren som
 * andra snabbändringar. Vid fel står läget kvar och kunden får veta varför;
 * medan anropet pågår går brytaren inte att trycka på igen.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { BASE_OPS, buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { QUICK_EDIT_APPLIED_EVENT_NAME, type QuickEditAppliedPayload } from "@/lib/builder/quick-edit-applied-event";
import type { SketchReceiptEffect } from "@/lib/gen/verify/sketch-receipt";
import { resetSiteEffectReadsForTests, SketchEffectSwitch } from "./SketchEffectSwitch";

const REVEAL: SketchReceiptEffect = { part: "p1", effect: "scroll-reveal", enabled: true, status: "switchable", reducedMotion: true };
const NAME = "Tona in vid scroll på Hero";

function effectsFile(enabled: boolean) {
  return renderSiteEffectsModule(buildSketch([...BASE_OPS, { op: "set_effect", partId: "p1", effect: "scroll-reveal", enabled }]));
}

type Route = (init?: RequestInit) => Promise<Response> | Response;
let filesRoute: Route;
let switchRoute: Route;
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("/api/engine/chats/chat-1/files?versionId=")) return filesRoute(init);
  if (url === "/api/engine/chats/chat-1/site-effects") return switchRoute(init);
  throw new Error(`unexpected request ${url}`);
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const filesWith = (enabled: boolean, revision = "rev-1") => () =>
  json({ versionId: "v1", filesRevision: revision, files: [{ name: SITE_EFFECTS_PATH, content: effectsFile(enabled) }, { name: "app/page.tsx", content: "" }] });

const applied: QuickEditAppliedPayload[] = [];
const onApplied = (event: Event) => applied.push((event as CustomEvent<QuickEditAppliedPayload>).detail);

beforeEach(() => {
  resetSiteEffectReadsForTests();
  applied.length = 0;
  fetchMock.mockClear();
  filesRoute = filesWith(true);
  switchRoute = () => json({ ok: true, changed: 1, versionId: "v1-1", filesRevision: "rev-2", previewUrl: "https://p.example/",
    previewSessionId: "s1", lifecycleToken: "t1", previewMode: "patched" });
  vi.stubGlobal("fetch", fetchMock);
  window.addEventListener(QUICK_EDIT_APPLIED_EVENT_NAME, onApplied);
});

afterEach(() => {
  window.removeEventListener(QUICK_EDIT_APPLIED_EVENT_NAME, onApplied);
  cleanup();
  vi.unstubAllGlobals();
});

const switchControl = () => screen.getByRole("switch", { name: NAME });
const postedBodies = () => fetchMock.mock.calls
  .filter(([url]) => String(url).endsWith("/site-effects"))
  .map(([, init]) => JSON.parse(String((init as RequestInit).body)));

describe("SketchEffectSwitch", () => {
  it("is a named, keyboard-reachable switch that shows the effect's state", async () => {
    render(<SketchEffectSwitch chatId="chat-1" versionId="v1" effect={REVEAL} partTitle="Hero" />);
    const control = await waitFor(() => switchControl());
    expect(control.tagName).toBe("BUTTON");
    expect(control.getAttribute("aria-checked")).toBe("true");
    control.focus();
    expect(document.activeElement).toBe(control);
  });

  it("switches off through the site-effects route and hands the new version to the builder", async () => {
    render(<SketchEffectSwitch chatId="chat-1" versionId="v1" effect={REVEAL} partTitle="Hero" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(switchControl());
    await waitFor(() => expect(switchControl().getAttribute("aria-checked")).toBe("false"));
    expect(postedBodies()).toEqual([{
      baseVersionId: "v1", baseFilesRevision: "rev-1", engineLatestKnownVersionId: "v1",
      change: { kind: "effect", part: "p1", effect: "scroll-reveal", enabled: false },
    }]);
    expect(applied).toEqual([{ chatId: "chat-1", versionId: "v1-1", previewUrl: "https://p.example/",
      previewSessionId: "s1", lifecycleToken: "t1", previewMode: "patched" }]);
    expect(screen.getByRole("status").textContent).toContain("Sparad som ny version");
    // Only the version's files and the switch route: nothing to the build engine or the chat stream.
    for (const [url] of fetchMock.mock.calls) expect(String(url)).toMatch(/\/(files\?versionId=v1|site-effects)$/);
  });

  it("switches back on and reads the new version once the builder shows it", async () => {
    filesRoute = filesWith(false);
    const view = render(<SketchEffectSwitch chatId="chat-1" versionId="v1" effect={REVEAL} partTitle="Hero" />);
    // The receipt said on; the shown version (after an earlier switch) says off.
    await waitFor(() => expect(switchControl().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(switchControl());
    await waitFor(() => expect(switchControl().getAttribute("aria-checked")).toBe("true"));
    expect(postedBodies()[0].change.enabled).toBe(true);
    filesRoute = filesWith(true, "rev-2");
    view.rerender(<SketchEffectSwitch chatId="chat-1" versionId="v1-1" effect={REVEAL} partTitle="Hero" />);
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("versionId=v1-1"))).toBe(true));
    expect(switchControl().getAttribute("aria-checked")).toBe("true");
  });

  it("keeps the state and says why when the server refuses", async () => {
    switchRoute = () => json({ ok: false, reason: "base_busy", error: "Base version is busy", retryable: true }, 409);
    render(<SketchEffectSwitch chatId="chat-1" versionId="v1" effect={REVEAL} partTitle="Hero" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(switchControl());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Versionen kontrolleras just nu. Försök igen om en stund.");
    expect(switchControl().getAttribute("aria-checked")).toBe("true");
    expect(applied).toEqual([]);
  });

  it("says that the save is uncertain when the request breaks, and keeps the state", async () => {
    switchRoute = () => { throw new TypeError("Failed to fetch"); };
    render(<SketchEffectSwitch chatId="chat-1" versionId="v1" effect={REVEAL} partTitle="Hero" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(switchControl());
    expect((await screen.findByRole("alert")).textContent).toContain("Se versionshistoriken");
    expect(switchControl().getAttribute("aria-checked")).toBe("true");
  });

  it("is locked while the request runs", async () => {
    let answer!: (response: Response) => void;
    switchRoute = () => new Promise<Response>((resolve) => { answer = resolve; });
    render(<SketchEffectSwitch chatId="chat-1" versionId="v1" effect={REVEAL} partTitle="Hero" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(switchControl());
    await waitFor(() => expect(postedBodies()).toHaveLength(1));
    expect((switchControl() as HTMLButtonElement).disabled).toBe(true);
    expect(switchControl().getAttribute("aria-busy")).toBe("true");
    fireEvent.click(switchControl());
    expect(postedBodies()).toHaveLength(1);
    await act(async () => answer(json({ ok: true, changed: 1, versionId: "v1-1", previewUrl: null, previewSessionId: null })));
    await waitFor(() => expect((switchControl() as HTMLButtonElement).disabled).toBe(false));
    expect(switchControl().getAttribute("aria-checked")).toBe("false");
  });

  it("waits while a build or the check runs", async () => {
    render(<SketchEffectSwitch chatId="chat-1" versionId="v1" effect={REVEAL} partTitle="Hero" disabled />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect((switchControl() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(switchControl());
    expect(postedBodies()).toHaveLength(0);
  });

  it("offers no switch when the shown version has no effect file", async () => {
    filesRoute = () => json({ versionId: "v1", filesRevision: "rev-1", files: [{ name: "app/page.tsx", content: "" }] });
    render(<SketchEffectSwitch chatId="chat-1" versionId="v1" effect={REVEAL} partTitle="Hero" />);
    expect(await screen.findByText("Ändras i chatten")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
