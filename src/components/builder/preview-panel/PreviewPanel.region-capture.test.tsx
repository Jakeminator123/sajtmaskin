import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { PreviewPanel } from "./PreviewPanel";
import { usePreviewSurfaceMode } from "./usePreviewSurfaceMode";
import { INSPECT_BRIDGE_MESSAGE } from "@/lib/builder/inspect-bridge-feature";
import { INSPECT_CAPTURE_EVENT } from "@/lib/builder/inspect-events";

const { session, screenshot } = vi.hoisted(() => ({ session: vi.fn(), screenshot: vi.fn() }));
vi.mock("@/lib/hooks/useIntegrationStatus", () => ({ useIntegrationStatus: () => ({ integrationStatus: null, integrationError: null }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: async () => ({ id: "capture-user" }) }));
vi.mock("@/lib/rate-limit", () => ({ withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler() }));
vi.mock("@/lib/gen/preview/session-store", () => ({ getActivePreviewSessionAsync: session }));
vi.mock("@/lib/gen/preview/tier2-config", () => ({ getPreviewHostBaseUrl: () => "https://preview.example/p" }));
vi.mock("@/lib/ssrf-guard", () => ({ isDisallowedHost: () => false, hostResolvesToPrivate: async () => false }));
vi.mock("@/lib/capture/browser", () => ({
  applyCaptureRequestGate: vi.fn(), assertFinalUrlAllowed: vi.fn(),
  launchCaptureBrowser: async () => ({
    close: async () => {},
    newPage: async () => ({
      goto: async () => {}, url: () => "https://preview.example/p/chat_1",
      waitForLoadState: async () => {}, waitForTimeout: async () => {}, screenshot,
      evaluate: async (_fn: unknown, value: unknown) => value && typeof value === "object" && "pointX" in value
        ? { resolvedX: 200, resolvedY: 100, pointSummary: "Markerad yta", element: null }
        : undefined,
    }),
  }),
}));
vi.mock("next/dynamic", async () => {
  const ReactMod = await import("react");
  return { default: (loader: () => Promise<{ default: React.ComponentType<unknown> }>) => {
    const Lazy = ReactMod.lazy(loader);
    return function DynamicTestWrapper(props: Record<string, unknown>) {
      return <ReactMod.Suspense fallback={null}><Lazy {...props} /></ReactMod.Suspense>;
    };
  } };
});

const { POST } = await import("@/app/api/inspector-capture/route");
const pixelPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkGQAAAAASUVORK5CYII=", "base64");
const identity = { versionId: "ver_1", previewSessionId: "ps_1", lifecycleToken: "life_1" };
const props = {
  chatId: "chat_1", versionId: identity.versionId, previewUrl: "https://preview.example/p/chat_1",
  activePreviewSessionId: identity.previewSessionId, activePreviewLifecycleToken: identity.lifecycleToken,
};
const region = { rect: { x: 100, y: 80, width: 400, height: 240 }, viewport: { w: 1000, h: 800 },
  scroll: { x: 0, y: 320 }, elements: [{ tag: "section", text: "Sommar" }] };

function InspectOn(props: React.ComponentProps<typeof PreviewPanel>) {
  const surface = usePreviewSurfaceMode({ previewUrl: props.previewUrl ?? null, canShowCode: true, inspectorEnabled: true });
  return <PreviewPanel {...props} surface={{ ...surface, inspectMode: true }} />;
}
function postRegion(source: Window, tuple: Omit<typeof identity, "lifecycleToken"> & { lifecycleToken: string | null } = identity) {
  window.dispatchEvent(new MessageEvent("message", { source, origin: "https://preview.example",
    data: { type: INSPECT_BRIDGE_MESSAGE.region, source: "sajtmaskin-inspect", identity: tuple, payload: region },
  }));
}
function currentFrame() {
  const frame = document.getElementById("preview-iframe") as HTMLIFrameElement;
  expect(frame).toBeTruthy();
  return frame;
}

describe("PreviewPanel markera → bifoga områdesbild", () => {
  const capture = vi.fn();
  const requests: Record<string, unknown>[] = [];
  let response: Promise<Response> | undefined;
  beforeEach(() => {
    vi.clearAllMocks(); requests.length = 0; response = undefined;
    vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_INSPECT_BRIDGE", "1");
    session.mockResolvedValue({ ...identity, previewUrl: props.previewUrl });
    screenshot.mockResolvedValue(pixelPng);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/inspector-capture") {
        requests.push(JSON.parse(String(init?.body)));
        response = POST(new Request("http://localhost/api/inspector-capture", init));
        return response;
      }
      return Response.json({ success: false, files: [], elements: [] });
    }));
    window.addEventListener(INSPECT_CAPTURE_EVENT, capture);
  });
  afterEach(() => {
    window.removeEventListener(INSPECT_CAPTURE_EVENT, capture);
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });

  it.each(["life_1", null])("skickar full identitet genom capture-routen och skapar bildreferensen (lifecycle %s)", async (lifecycleToken) => {
    const tuple = { ...identity, lifecycleToken };
    session.mockResolvedValue({ ...tuple, previewUrl: props.previewUrl });
    render(<InspectOn {...props} activePreviewLifecycleToken={lifecycleToken} />);
    act(() => postRegion(currentFrame().contentWindow!, tuple));
    const send = await screen.findByRole("button", { name: "Skicka bild av ytan" });
    await act(async () => { fireEvent.click(send); });
    expect(toast.error).not.toHaveBeenCalledWith("Capture kräver en fullständig aktuell preview-identitet.");
    await waitFor(() => expect(capture).toHaveBeenCalledOnce());
    expect(requests[0]).toMatchObject({ chatId: props.chatId, ...tuple, scrollY: 320,
      region: { xPercent: 10, yPercent: 10, widthPercent: 40, heightPercent: 30 } });
    expect(capture.mock.calls[0][0].detail).toMatchObject({ demoUrl: props.previewUrl,
      previewDataUrl: `data:image/png;base64,${pixelPng.toString("base64")}`, clip: { x: 90, y: 70, width: 420, height: 260 } });
    expect(toast.success).toHaveBeenCalledWith("Bild av ytan tillagd i chatten.");
  });

  it("behåller serverns stale-skydd och begär synk i stället för en bildreferens", async () => {
    const resync = vi.fn();
    session.mockResolvedValue({ ...identity, previewSessionId: "ps_other", previewUrl: props.previewUrl });
    render(<InspectOn {...props} onPreviewSessionSuspect={resync} />);
    act(() => postRegion(currentFrame().contentWindow!));
    const send = await screen.findByRole("button", { name: "Skicka bild av ytan" });
    await act(async () => { fireEvent.click(send); });
    expect(await response?.then((result) => result.status)).toBe(409);
    expect(resync).toHaveBeenCalledOnce();
    expect(capture).not.toHaveBeenCalled();
    expect(screenshot).not.toHaveBeenCalled();
  });

  it("ignorerar en markering från annan frame eller gammal version/session", () => {
    render(<InspectOn {...props} />);
    act(() => {
      postRegion({} as Window);
      postRegion(currentFrame().contentWindow!, { ...identity, versionId: "ver_old" });
      postRegion(currentFrame().contentWindow!, { ...identity, previewSessionId: "ps_old" });
      postRegion(currentFrame().contentWindow!, { ...identity, lifecycleToken: "life_old" });
    });
    expect(screen.queryByRole("button", { name: "Skicka bild av ytan" })).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it.each(["chat", "version", "session", "lifecycle", "url", "frame"] as const)(
    "bifogar inte ett sent lyckat capture-svar när %s har bytts", async (change) => {
      let finish!: (buffer: Buffer) => void;
      screenshot.mockReturnValueOnce(new Promise<Buffer>((resolve) => { finish = resolve; }));
      const view = render(<InspectOn {...props} />);
      act(() => postRegion(currentFrame().contentWindow!));
      fireEvent.click(await screen.findByRole("button", { name: "Skicka bild av ytan" }));
      await waitFor(() => expect(screenshot).toHaveBeenCalledOnce());
      if (change === "frame") fireEvent.load(currentFrame());
      else view.rerender(<InspectOn {...props} {...{
        chat: { chatId: "chat_2" }, version: { versionId: "ver_2" },
        session: { activePreviewSessionId: "ps_2" }, lifecycle: { activePreviewLifecycleToken: "life_2" },
        url: { previewUrl: `${props.previewUrl}?reload=2` },
      }[change]} />);
      expect(screen.queryByRole("button", { name: "Skicka bild av ytan" })).toBeNull();
      await act(async () => { finish(pixelPng); await response; });
      expect(capture).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalledWith("Bild av ytan tillagd i chatten.");
    },
  );
});
