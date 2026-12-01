import type { Browser, BrowserContext } from "playwright-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openCustomerProbePage, probeCustomerControl, provesCustomerControl } from "./customer-render-browser";
import { createCustomerRenderPlan } from "./customer-render-evidence";

vi.mock("@/lib/capture/browser", () => ({
  applyCaptureRequestGate: vi.fn(),
  buildCaptureHostGate: () => async () => true,
}));

const previewUrl = "https://p-0123456789abcdef0123.vm.sajtmaskin.com/chat_1";
const socketBase = previewUrl.replace(/^https:/, "wss:");
const documentId = "smd_11111111-1111-4111-8111-111111111111";
const viewerId = "smv_22222222-2222-4222-8222-222222222222";
const hmrQuery = "?id=" + documentId + "&__sm_viewer=" + viewerId;
const signalOrder = 'Förädla bara startsidans öppningssektion till en modern, redaktionell tolkning av en restaurerad analog mätpanel. Låt rubrik och text stå till vänster och en egen signalillustration stå till höger på desktop. Stapla naturligt på mobil. Lägg i signalillustrationen två tydliga kontroller "Före service" och "Efter service" som faktiskt byter kurva och läsbart statusläge med mus och tangentbord. Använd befintlig kod, SVG och CSS utan nya npm-beroenden. Sätt den synliga huvudrubriken exakt till "När ljudet får nytt liv" i samma öppningssektion eftersom förra ändringen inte sparades. Behåll ordmärket Tenn & Ton, menyn och ankaren, "Se hur vi jobbar", 399 kr, 7–10 arbetsdagar och verkstad@tennochton.example. Lämna övriga sektioners innehåll och form orörda.';

function probeBrowser(fixture: { reducedMotion?: (value: string | undefined) => void; wait?: (ms: number) => void } = {}) {
  const context = {
    route: vi.fn<BrowserContext["route"]>(),
    routeWebSocket: vi.fn<BrowserContext["routeWebSocket"]>(),
  };
  const page = {
    context: () => context,
    close: vi.fn(async () => {}),
    goto: async () => ({ ok: () => true }),
    url: () => previewUrl,
    waitForLoadState: async () => {},
    waitForTimeout: async (ms: number) => fixture.wait?.(ms),
    evaluate: async <T>(evaluate: () => T) => evaluate(),
    locator: (selector: string) => {
      const elements = () => Array.from(document.querySelectorAll<HTMLElement>(selector));
      return {
        evaluateAll: async <T, A>(evaluate: (items: HTMLElement[], arg: A) => T, arg: A) => evaluate(elements(), arg),
        nth: (index: number) => ({
          evaluate: async <T, A>(evaluate: (el: HTMLElement, arg: A) => T, arg: A) => evaluate(elements()[index]!, arg),
          click: async () => elements()[index]?.click(),
          focus: async () => elements()[index]?.focus(),
        }),
      };
    },
    keyboard: { press: async () => (document.activeElement as HTMLElement | null)?.click() },
  };
  const browser = {
    newPage: async (options: { reducedMotion?: string }) => {
      fixture.reducedMotion?.(options.reducedMotion);
      return page;
    },
  } as unknown as Browser;
  return { browser, context };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.querySelector("[data-probe-script]")?.remove();
  document.body.replaceChildren();
});

describe("customer render interaction probes", () => {
  it.each([
    "/_next/hmr" + hmrQuery,
    "/_next/webpack-hmr" + hmrQuery,
    "/_next/turbopack-hmr" + hmrQuery,
    "/_next/hmr?id=web",
  ])("only receives same-preview HMR before input (%s)", async (socketPath) => {
    const { browser, context } = probeBrowser();
    const opened = await openCustomerProbePage({ browser, previewUrl, route: "/", deadlineAt: Date.now() + 2_000,
      reducedMotion: "no-preference" });
    expect(opened).not.toBeNull();
    const socketGate = context.routeWebSocket.mock.calls[0]![1];
    const httpGate = context.route.mock.calls[0]![1]!;
    const upstream = { close: vi.fn(async () => {}), onMessage: vi.fn(), send: vi.fn() };
    const makeSocket = (url: string) => ({
      url: () => url,
      protocols: () => [],
      close: vi.fn(async () => {}),
      connectToServer: vi.fn(() => upstream),
      onMessage: vi.fn(),
      send: vi.fn(),
    });
    const invalidUrls = [
      socketBase.replace("0123456789abcdef0123", "1234567890abcdef0123") + "/_next/hmr" + hmrQuery,
      socketBase.replace("/chat_1", "/other") + "/_next/hmr" + hmrQuery,
      socketBase + "/_next/hmr/other" + hmrQuery,
      socketBase + "/_next/%68mr" + hmrQuery,
      socketBase + "/_next/%" + hmrQuery,
      socketBase + "/_next/hmr" + hmrQuery + "&forward=other",
      socketBase + "/_next/hmr" + hmrQuery + "&__sm_viewer=" + viewerId,
      socketBase + "/_next/hmr" + hmrQuery + "&id=" + documentId,
      socketBase + "/_next/hmr?id=" + documentId + "&__sm_viewer=invalid",
      socketBase + "/_next/hmr?id=web&__sm_viewer=" + viewerId,
      socketBase + "/_next/hmr?__sm_viewer=" + viewerId,
    ];
    for (const invalidUrl of invalidUrls) {
      const invalid = makeSocket(invalidUrl);
      await socketGate(invalid as never);
      expect(invalid.close).toHaveBeenCalledOnce();
      expect(invalid.connectToServer).not.toHaveBeenCalled();
    }

    const socket = makeSocket(socketBase + socketPath);
    await socketGate(socket as never);
    expect(socket.connectToServer).toHaveBeenCalledOnce();
    socket.onMessage.mock.calls[0]![0]("client payload");
    upstream.onMessage.mock.calls[0]![0]("server hydration frame");
    expect(upstream.send).not.toHaveBeenCalled();
    expect(socket.send).toHaveBeenCalledWith("server hydration frame");

    const request = (method: string) => ({ abort: vi.fn(), fallback: vi.fn(), request: () => ({
      url: () => previewUrl + "/app.js", method: () => method,
    }) });
    const safeRead = request("GET");
    const unsafeWrite = request("POST");
    await httpGate(safeRead as never, safeRead.request() as never);
    await httpGate(unsafeWrite as never, unsafeWrite.request() as never);
    expect(safeRead.fallback).toHaveBeenCalledOnce();
    expect(unsafeWrite.abort).toHaveBeenCalledOnce();
    await opened!.sealNetwork();
    expect(socket.close).toHaveBeenCalledOnce();
    expect(upstream.close).toHaveBeenCalledOnce();
    const lateRead = request("GET");
    await httpGate(lateRead as never, lateRead.request() as never);
    await socketGate(socket as never);
    expect(lateRead.abort).toHaveBeenCalledOnce();
    expect(socket.connectToServer).toHaveBeenCalledOnce();
    upstream.onMessage.mock.calls[0]![0]("late server frame");
    expect(socket.send).toHaveBeenCalledOnce();
  });

  it.each([
    "ready", "pressed only", "curve only", "status only", "style only",
    "transparent SVG group", "hidden SVG group", "visible horizontal curve",
    "other panel", "hidden status", "generic pressed only", "dead", "unhydrated",
  ] as const)("checks the ordered control on the %s DOM", async (mode) => {
    const horizontal = mode === "visible horizontal curve";
    const shouldChange = mode === "ready" || horizontal;
    const nextPath = horizontal ? "M0 0 L2 0" : "M0 0 L1 1";
    let clock = 0;
    let elapsed = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 120, height: 24 }));
    const script = document.createElement("script");
    script.src = "/chat_1/_next/static/chunk.js";
    script.setAttribute("data-probe-script", "");
    document.head.append(script);
    const clicks: string[] = [];
    const signals: Array<{ status: string | null; path: string | null }> = [];
    const { browser } = probeBrowser({
      reducedMotion: (modality) => {
        elapsed = 0;
        vi.stubGlobal("matchMedia", () => ({ matches: modality === "reduce" }));
        document.body.innerHTML = `
          <main>
            <button type="button" aria-pressed="false">Visa instrumentbild</button>
            <figure aria-label="Mätpanel">
              <button type="button" aria-pressed="true">Före service</button>
              <button type="button" aria-pressed="false">Efter service</button>
              <p role="status" ${mode === "hidden status" ? "hidden" : ""}>Ojämn signal</p>
              <svg>
                <g style="${mode === "transparent SVG group" ? "opacity:0" : mode === "hidden SVG group" ? "display:none" : ""}">
                  <g><path d="${horizontal ? "M0 0 L1 0" : "M0 0 L1 5"}" /></g>
                </g>
                <path d="M0 0 L6 2" />
              </svg>
            </figure>
            <section id="unrelated">
              <p role="status">Annan signal</p>
              <svg><path d="M0 0 L2 2" /></svg>
            </section>
          </main>`;
        for (const element of document.querySelectorAll<HTMLElement>("main,button,[role=status]")) {
          Object.defineProperty(element, "innerText", { get: () => element.textContent ?? "" });
        }
        for (const button of document.querySelectorAll("button")) {
          button.addEventListener("click", () => clicks.push(button.textContent!));
        }
        const decoy = document.querySelector("button")!;
        Object.defineProperty(decoy, "__reactProps$fixture", { value: { onClick: () => {} } });
      },
      wait: (ms) => {
        clock += ms;
        elapsed += ms;
        if (mode === "unhydrated" || elapsed !== 300) return;
        const panel = document.querySelector("figure")!;
        const [before, after] = panel.querySelectorAll("button");
        const reset = () => {
          before!.setAttribute("aria-pressed", "true");
          after!.setAttribute("aria-pressed", "false");
        };
        Object.defineProperty(before, "__reactProps$fixture", { value: { onClick: reset } });
        before!.addEventListener("click", reset);
        const onClick = () => {
          if (mode === "dead") return;
          before!.setAttribute("aria-pressed", "false");
          after!.setAttribute("aria-pressed", "true");
          if (mode === "pressed only" || mode === "generic pressed only") return;
          if (mode === "other panel") {
            document.querySelector("#unrelated [role=status]")!.textContent = "Ny annan signal";
            document.querySelector("#unrelated path")!.setAttribute("d", "M0 0 L3 3");
            return;
          }
          const status = panel.querySelector('[role="status"]')!;
          const path = panel.querySelector("path")!;
          if (mode === "style only") {
            path.style.transform = "translateY(3px)";
            (status as HTMLElement).style.color = "red";
            return;
          }
          if (mode !== "curve only") status.textContent = "Jämn signal";
          if (mode !== "status only") path.setAttribute("d", nextPath);
          if (shouldChange) signals.push({ status: status.textContent, path: path.getAttribute("d") });
        };
        Object.defineProperty(after, "__reactProps$fixture", { value: { onClick } });
        after!.addEventListener("click", onClick);
      },
    });
    const prompt = mode === "generic pressed only"
      ? 'Lägg till filtervalen "Före service" och "Efter service" som byter listans innehåll.'
      : signalOrder;
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes: ["/"] });
    expect(plan.controlLabels).toEqual(["Före service", "Efter service"]);
    expect(plan.controlResult).toBe(mode === "generic pressed only" ? undefined : "svg_curve_and_status");
    const evidence = await probeCustomerControl({ browser, previewUrl, route: plan.controlRoute!,
      labels: plan.controlLabels, result: plan.controlResult, deadlineAt: 15_000 });
    if (mode === "unhydrated") {
      expect(evidence).toBeNull();
      expect(clicks).toEqual([]);
      return;
    }
    if (mode === "hidden status") {
      expect(evidence).toMatchObject({ label: "Efter service", pointer: "unobserved", keyboardReducedMotion: "unobserved" });
      expect(clicks).toEqual([]);
      return;
    }
    const outcome = shouldChange ? "changed" : "no_change";
    expect(evidence).toMatchObject({ label: "Efter service", pointer: outcome, keyboardReducedMotion: outcome });
    expect(provesCustomerControl(evidence, "Efter service", "/")).toBe(shouldChange);
    expect(provesCustomerControl(evidence, "Före service", "/")).toBe(shouldChange);
    expect(provesCustomerControl(evidence, "Visa instrumentbild", "/")).toBe(false);
    expect(clicks).toEqual(["Efter service", "Efter service"]);
    expect(signals).toEqual(shouldChange
      ? [{ status: "Jämn signal", path: nextPath }, { status: "Jämn signal", path: nextPath }]
      : []);
  });
});
