import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewPanel } from "./PreviewPanel";
import { usePreviewSurfaceMode } from "./usePreviewSurfaceMode";
import { INSPECT_BRIDGE_MESSAGE } from "@/lib/builder/inspect-bridge-feature";
import { INSPECT_CAPTURE_EVENT, type InspectCaptureEventDetail } from "@/lib/builder/inspect-events";
import { REPETITION_REASONS } from "@/lib/builder/inspect-element-actions";
import { usePreviewInspectBridge } from "./inspect/usePreviewInspectBridge";

vi.mock("@/lib/hooks/useIntegrationStatus", () => ({
  useIntegrationStatus: () => ({
    integrationStatus: null,
    integrationError: null,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("next/dynamic", async () => {
  const ReactMod = await import("react");
  return {
    __esModule: true,
    default: (loader: () => Promise<{ default: React.ComponentType<unknown> }>) => {
      const Lazy = ReactMod.lazy(loader);
      return function DynamicTestWrapper(props: Record<string, unknown>) {
        return (
          <ReactMod.Suspense fallback={null}>
            <Lazy {...props} />
          </ReactMod.Suspense>
        );
      };
    },
  };
});

const { getBlocksByCategory, getComponentsByCategory } = vi.hoisted(() => ({
  getBlocksByCategory: vi.fn(),
  getComponentsByCategory: vi.fn(),
}));

vi.mock("@/lib/shadcn/registry-service", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/shadcn/registry-service")>();
  return { ...actual, getBlocksByCategory, getComponentsByCategory };
});

const PREVIEW_A = "https://preview.example/ver_1";
const PREVIEW_B = "https://preview.example/ver_1?t=boot2";

function buildPreviewPanelProps(
  overrides?: Partial<React.ComponentProps<typeof PreviewPanel>>,
): React.ComponentProps<typeof PreviewPanel> {
  return {
    chatId: "chat_1",
    versionId: "ver_1",
    previewUrl: PREVIEW_A,
    onNavigatePreviewUrl: vi.fn(),
    onFilesSaved: vi.fn(),
    ...overrides,
  };
}

function attachFakeContentWindow(iframe: HTMLIFrameElement): Window {
  const fakeWindow = {} as Window;
  Object.defineProperty(iframe, "contentWindow", {
    configurable: true,
    get: () => fakeWindow,
  });
  return fakeWindow;
}

function postBridgeMessage(
  source: Window,
  type: string,
  payload?: Record<string, unknown>,
  identity?: { versionId: string; previewSessionId: string; lifecycleToken: string | null },
) {
  window.dispatchEvent(
    new MessageEvent("message", {
      source,
      origin: "null",
      data: {
        type,
        source: "sajtmaskin-inspect",
        ...(identity ? { identity } : {}),
        ...(payload ? { payload } : {}),
      },
    }),
  );
}

function InspectOnHarness(props: React.ComponentProps<typeof PreviewPanel>) {
  const surface = usePreviewSurfaceMode({
    previewUrl: props.previewUrl ?? null,
    canShowCode: Boolean(props.chatId && props.versionId),
    inspectorEnabled: true,
  });
  return <PreviewPanel {...props} surface={{ ...surface, inspectMode: true }} />;
}

describe("PreviewPanel inspect bridge recovery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_INSPECT_BRIDGE", "1");
    vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "");
    getBlocksByCategory.mockResolvedValue([]);
    getComponentsByCategory.mockResolvedValue([]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ success: false, files: [], elements: [] }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("ber den redan laddade previewn bekräfta redo när versionen blir aktuell", () => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    const child = iframe.contentWindow!;
    const post = vi.spyOn(child, "postMessage").mockImplementation(() => {});
    const ready = vi.fn();
    const iframeRef = { current: iframe };
    const identity = { versionId: "ver_1", previewSessionId: "ps_1", lifecycleToken: "life_1" };
    const options = {
      ...identity,
      enabled: true,
      inspectMode: true,
      previewUrl: PREVIEW_A,
      iframeRef,
      elementRegistryRef: { current: [] },
      fetchFilesForRegistry: vi.fn(),
      setInspectStatus: vi.fn(),
      setLastCodeMatch: vi.fn(),
      onBridgeReady: ready,
    };
    const view = renderHook(
      ({ current }) => usePreviewInspectBridge({ ...options, active: current, identityCurrent: current }),
      { initialProps: { current: false } },
    );
    try {
      act(() => postBridgeMessage(child, INSPECT_BRIDGE_MESSAGE.ready, undefined, identity));
      expect(ready).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
      view.rerender({ current: true });
      expect(post).toHaveBeenCalledWith({ type: INSPECT_BRIDGE_MESSAGE.requestReady }, new URL(PREVIEW_A).origin);
      act(() => postBridgeMessage(child, INSPECT_BRIDGE_MESSAGE.ready, undefined, identity));
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
      post.mockRestore();
      iframe.remove();
    }
  });

  it("sen ready återupptar bridge", async () => {
    const view = render(<InspectOnHarness {...buildPreviewPanelProps()} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    view.rerender(<InspectOnHarness {...buildPreviewPanelProps({ previewUrl: PREVIEW_B })} />);

    const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
    expect(iframe).toBeTruthy();
    const contentWindow = attachFakeContentWindow(iframe!);

    await act(async () => {
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.ready);
    });

    await act(async () => {
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.pick, {
        tag: "button",
        text: "Köp nu",
        ownText: "Köp nu",
        childElementCount: 0,
        rect: { x: 40, y: 80, width: 120, height: 40 },
        viewport: { w: 1280, h: 800 },
        click: { x: 100, y: 100 },
      });
    });

    vi.useRealTimers();
    await waitFor(() => {
      expect(screen.getByRole("menu")).toBeTruthy();
    });
    expect(screen.getByText(/Valt: button/i)).toBeTruthy();
  }, 15000);

  it("fallbacken finns kvar", async () => {
    render(<InspectOnHarness {...buildPreviewPanelProps()} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    vi.useRealTimers();
    await waitFor(() => {
      expect(screen.getByText("Inspektion aktiv")).toBeTruthy();
    });
  }, 15000);

  it("ett manuellt motorval rycks inte tillbaka av ett sent ready", async () => {
    render(<InspectOnHarness {...buildPreviewPanelProps()} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    vi.useRealTimers();
    const aiButton = await waitFor(() =>
      screen.getByTitle("Analysera koden med AI"),
    );
    fireEvent.click(aiButton);
    await waitFor(() => {
      expect(screen.getByText(/AI identifierar elementet i koden/i)).toBeTruthy();
    });

    const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
    expect(iframe).toBeTruthy();
    const contentWindow = attachFakeContentWindow(iframe!);

    await act(async () => {
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.ready);
    });

    expect(screen.getByText(/AI identifierar elementet i koden/i)).toBeTruthy();
  }, 15000);

  it("ett klick på den redan valda motorn släcker inte återhämtningen", async () => {
    render(<InspectOnHarness {...buildPreviewPanelProps()} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    vi.useRealTimers();
    const mapButton = await waitFor(() =>
      screen.getByTitle("Map: forkompilerad elementkarta med hover"),
    );
    fireEvent.click(mapButton);

    const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
    expect(iframe).toBeTruthy();
    const contentWindow = attachFakeContentWindow(iframe!);

    await act(async () => {
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.ready);
    });

    await waitFor(() => {
      expect(screen.queryByText("Inspektion aktiv")).toBeNull();
    });
  }, 15000);

  it("forged meddelande utan source-stämpel ignoreras (pick öppnas inte)", async () => {
    render(<InspectOnHarness {...buildPreviewPanelProps()} />);

    const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
    expect(iframe).toBeTruthy();
    const contentWindow = attachFakeContentWindow(iframe!);

    await act(async () => {
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.ready);
    });

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: contentWindow,
          origin: "null",
          data: {
            type: INSPECT_BRIDGE_MESSAGE.pick,
            // saknar source: "sajtmaskin-inspect"
            payload: {
              tag: "button",
              text: "Forged",
              rect: { x: 10, y: 10, width: 40, height: 20 },
              viewport: { w: 1280, h: 800 },
              click: { x: 20, y: 20 },
            },
          },
        }),
      );
    });

    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByText(/Valt: button/i)).toBeNull();
  }, 15000);

  it("ignorerar ready och pick från en äldre preview-lifecycle", async () => {
    render(
      <InspectOnHarness
        {...buildPreviewPanelProps({
          activePreviewSessionId: "ps_new",
          activePreviewLifecycleToken: "life_new",
        })}
      />,
    );

    const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
    expect(iframe).toBeTruthy();
    const contentWindow = attachFakeContentWindow(iframe!);
    const pick = {
      tag: "button",
      text: "Gammal CTA",
      rect: { x: 10, y: 10, width: 80, height: 30 },
      viewport: { w: 1280, h: 800 },
      click: { x: 40, y: 20 },
    };

    await act(async () => {
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.ready, undefined, {
        versionId: "ver_old",
        previewSessionId: "ps_old",
        lifecycleToken: "life_old",
      });
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.pick, pick, {
        versionId: "ver_old",
        previewSessionId: "ps_old",
        lifecycleToken: "life_old",
      });
    });

    expect(screen.queryByRole("menu")).toBeNull();

    await act(async () => {
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.ready, undefined, {
        versionId: "ver_1",
        previewSessionId: "ps_new",
        lifecycleToken: "life_new",
      });
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.pick, pick, {
        versionId: "ver_1",
        previewSessionId: "ps_new",
        lifecycleToken: "life_new",
      });
    });

    vi.useRealTimers();
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
  }, 15000);

  it("visar avvisat ready (fel identitet) som status i stället för tyst död", async () => {
    // Prod 2026-08-31: hosten injicerade bridge-scriptet utan
    // identitetsparametrar → parent släppte ready helt tyst och inspektorn
    // dog spårlöst i kartläget. Avvisningen ska synas — utan att accepteras.
    render(
      <InspectOnHarness
        {...buildPreviewPanelProps({
          activePreviewSessionId: "ps_new",
          activePreviewLifecycleToken: "life_new",
        })}
      />,
    );

    // Låt ready-timeouten falla ner till kartläget så statuspanelen renderas.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
    expect(iframe).toBeTruthy();
    const contentWindow = attachFakeContentWindow(iframe!);

    await act(async () => {
      postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.ready, undefined, {
        versionId: "ver_old",
        previewSessionId: "ps_old",
        lifecycleToken: "life_old",
      });
    });

    vi.useRealTimers();
    await waitFor(() => {
      expect(
        screen.getByText(/Inspector-bron svarade med fel preview-identitet/i),
      ).toBeTruthy();
    });
    // Fortfarande fail-closed: ingen pick-meny och ingen bridge-återhämtning.
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByText("Inspektion aktiv")).toBeTruthy();
  }, 15000);

  // LISTPEK (granskningen av #2184, M39–M41): panelen ger elementmenyn
  // versionens filer och sidans räkning, och punkten till chatten bär domen.
  it("menyn bedömer upprepning med versionens filer och sidans räkning", async () => {
    const page = [
      "export default function Page() {",
      "  return (",
      "    <main>",
      "      <h1 className=\"rubrik\">Välkommen hit</h1>",
      "      <ul>{[\"Ett\", \"Två\", \"Tre\"].map((item) => <li key={item} className=\"rad\">{item}</li>)}</ul>",
      "    </main>",
      "  );",
      "}",
    ].join("\n");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/files?versionId=")
        ? new Response(JSON.stringify({ files: [{ name: "app/page.tsx", content: page }] }), {
          status: 200, headers: { "Content-Type": "application/json" } })
        : new Response(JSON.stringify({ success: false }), { status: 503, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const captured: InspectCaptureEventDetail[] = [];
    const onCapture = (event: Event) => captured.push((event as CustomEvent<InspectCaptureEventDetail>).detail);
    window.addEventListener(INSPECT_CAPTURE_EVENT, onCapture);
    try {
      render(<InspectOnHarness {...buildPreviewPanelProps()} />);
      const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
      const contentWindow = attachFakeContentWindow(iframe!);
      await act(async () => {
        postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.ready);
      });
      vi.useRealTimers();
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/files?versionId="))).toBe(true));
      const item = (label: string) => screen.getAllByRole("menuitem").find((node) => node.textContent?.startsWith(label))!;
      const pickAt = async (payload: Record<string, unknown>) => {
        await act(async () => {
          postBridgeMessage(contentWindow, INSPECT_BRIDGE_MESSAGE.pick, {
            childElementCount: 0,
            rect: { x: 40, y: 80, width: 120, height: 40 },
            viewport: { w: 1280, h: 800 },
            click: { x: 100, y: 100 },
            ...payload,
          });
        });
        await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
      };

      // Ett ensamt element: källan läses ur versionens filer, så textändringen står öppen.
      // Registret byggs när filerna har kommit: klicka igen tills menyn har läst dem.
      let open = false;
      for (let attempt = 0; attempt < 20 && !open; attempt += 1) {
        await pickAt({ tag: "h1", className: "rubrik", text: "Välkommen hit", ownText: "Välkommen hit", twins: { count: 1, index: 1 } });
        open = item("Ändra texten").getAttribute("aria-disabled") === "false";
        if (!open) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      }
      expect(open).toBe(true);

      // En rad i en lista: sidans räkning (3, nummer 2) ger beskedet med antal och följer med till chatten.
      await pickAt({ tag: "li", className: "rad", text: "Två", ownText: "Två", twins: { count: 3, index: 2 } });
      await waitFor(() => expect(item("Ta bort elementet").getAttribute("title")).toBe(REPETITION_REASONS.listShown));
      expect(item("Ta bort elementet").getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(item("Skicka punkt till chatten"));
      expect(captured.at(-1)?.element?.repetition).toEqual({ kind: "list", count: 3, index: 2 });
    } finally {
      window.removeEventListener(INSPECT_CAPTURE_EVENT, onCapture);
    }
  }, 15000);
});
