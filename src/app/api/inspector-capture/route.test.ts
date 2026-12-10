import { beforeEach, describe, expect, it, vi } from "vitest";
import { describeInspectSvgTarget } from "@/lib/builder/inspect-svg-target";

const getCurrentUser = vi.hoisted(() => vi.fn());
const launchCaptureBrowser = vi.hoisted(() => vi.fn());
const getPreviewHostBaseUrl = vi.hoisted(() => vi.fn());
const getActivePreviewSessionAsync = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/auth", () => ({
  getCurrentUser,
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

vi.mock("@/lib/builder/inspector-feature", () => ({
  isBuilderInspectorEnabled: () => true,
  getBuilderInspectorDisabledMessage: () => "Inspektorn är av.",
}));

vi.mock("@/lib/gen/preview/tier2-config", () => ({ getPreviewHostBaseUrl }));
vi.mock("@/lib/gen/preview/session-store", () => ({ getActivePreviewSessionAsync }));

vi.mock("@/lib/ssrf-guard", () => ({
  isDisallowedHost: () => false,
  hostResolvesToPrivate: async () => false,
}));

// Startpunkten mockas för att bevisa det viktigaste: en avvisad URL får aldrig
// hinna starta en Chromium.
vi.mock("@/lib/capture/browser", () => ({
  launchCaptureBrowser,
  applyCaptureRequestGate: vi.fn(),
  assertFinalUrlAllowed: vi.fn(),
}));

const respondWithPageView = vi.hoisted(() => vi.fn());
vi.mock("@/lib/openclaw/page-view.server", () => ({ respondWithPageView }));

const { POST } = await import("./route");

describe("POST /api/inspector-capture, läget page (ALINABILD)", () => {
  const pageRequest = () => new Request("http://localhost/api/inspector-capture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "page", chatId: "chat_1", versionId: "v1", route: "/om-oss", viewport: "mobile" }),
  });
  beforeEach(() => vi.clearAllMocks());

  it("kräver inloggning innan sidbilden tas", async () => {
    getCurrentUser.mockResolvedValue(null);
    expect((await POST(pageRequest())).status).toBe(401);
    expect(respondWithPageView).not.toHaveBeenCalled();
  });

  it("lämnar en inloggad begäran till sidbilden, som kontrollerar ägarskapet", async () => {
    getCurrentUser.mockResolvedValue({ id: "user-1" });
    respondWithPageView.mockResolvedValue(Response.json({ success: true, images: [], note: "x" }));
    const req = pageRequest();
    expect((await POST(req)).status).toBe(200);
    expect(respondWithPageView).toHaveBeenCalledWith(req, expect.objectContaining({ route: "/om-oss", viewport: "mobile" }));
  });
});

const currentIdentity = {
  chatId: "chat_1",
  versionId: "v1",
  previewSessionId: "ps_1",
  lifecycleToken: "life_1",
};

function captureRequest(
  url: string,
  identity: {
    chatId: string;
    versionId: string;
    previewSessionId: string;
    lifecycleToken: string | null;
  } | null = currentIdentity,
): Request {
  return new Request("http://localhost/api/inspector-capture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url,
      xPercent: 50,
      yPercent: 50,
      viewportWidth: 1280,
      viewportHeight: 800,
      ...(identity ?? {}),
    }),
  });
}

describe("POST /api/inspector-capture", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue(null);
    getPreviewHostBaseUrl.mockReturnValue("https://preview.example/p");
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_1",
      lifecycleToken: "life_1",
      versionId: "v1",
      previewUrl: "https://preview.example/p/abc",
    });
    launchCaptureBrowser.mockRejectedValue(new Error("browsern skulle aldrig ha startats"));
  });

  it("kräver inloggning innan något capture-arbete sker", async () => {
    const res = await POST(new Request("http://localhost/api/inspector-capture", { method: "POST" }));

    expect(res.status).toBe(401);
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("avvisar en gäst utan konto, även med en giltig session", async () => {
    // Gästen släpptes tidigare in hit och fick en bild som `/api/media/upload`
    // sedan 401:ade — bilden syntes lokalt men nådde aldrig modellen.
    const req = captureRequest("https://preview.example/p/abc");
    req.headers.set("x-session-id", "gäst-session");

    const res = await POST(req);

    expect(res.status).toBe(401);
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("avvisar en URL utanför preview-allowlisten utan att starta browsern", async () => {
    // Utan allowlisten är routen en publik screenshot-proxy: SSRF-kontrollen
    // godkänner varje PUBLIK värd.
    getCurrentUser.mockResolvedValue({ id: "user-1" });
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_1",
      lifecycleToken: "life_1",
      versionId: "v1",
      previewUrl: "https://angripare.example/hemligt",
    });

    const res = await POST(captureRequest("https://angripare.example/hemligt"));

    expect(res.status).toBe(403);
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("avvisar capture utan serverbunden preview-identitet", async () => {
    getCurrentUser.mockResolvedValue({ id: "user-1" });

    const res = await POST(captureRequest("https://preview.example/p/abc", null));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(expect.objectContaining({ staleIdentity: true }));
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("fail-closed när preview-host-basen inte är konfigurerad", async () => {
    getCurrentUser.mockResolvedValue({ id: "user-1" });
    getPreviewHostBaseUrl.mockReturnValue("");

    const res = await POST(captureRequest("https://preview.example/p/abc"));

    expect(res.status).toBe(503);
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("avvisar en stale preview-identitet innan Chromium startas", async () => {
    getCurrentUser.mockResolvedValue({ id: "user-1" });
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_new",
      lifecycleToken: "life_new",
      versionId: "v_new",
      previewUrl: "https://preview.example/p/abc",
    });

    const res = await POST(
      captureRequest("https://preview.example/p/abc", {
        chatId: "chat_1",
        versionId: "v_old",
        previewSessionId: "ps_old",
        lifecycleToken: "life_old",
      }),
    );

    expect(res.status).toBe(409);
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("släpper igenom preview-URL:en till startpunkten för en inloggad användare", async () => {
    // Den positiva vägen måste finnas med: annars kunde allowlisten vara låst
    // för hårt och alla fyra testerna ovan hade fortfarande varit gröna.
    getCurrentUser.mockResolvedValue({ id: "user-1" });

    const res = await POST(captureRequest("https://preview.example/p/abc"));

    expect(launchCaptureBrowser).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(502);
  });

  it.each(["svg-near-html", "html-near-html", "html-near-svg"] as const)("runs the actual point capture for %s", async (fixture) => {
    const url = "https://preview.example/p/abc";
    const svg = fixture === "svg-near-html";
    const nearbySvg = fixture === "html-near-svg";
    document.body.innerHTML = (nearbySvg
      ? '<svg id="nearby" class="action" role="button" aria-label="Nearby print"><text>Unselected title</text></svg>'
      : '<button id="nearby" class="action">Nearby action</button>') +
      (svg ? '<section id="figure"><svg aria-label="Paper print"><path class="stroke" d="M0 0"/>' +
        '<text>Visible<tspan style="display:none">Hidden label</tspan><tspan> title</tspan></text></svg></section>'
        : '<span id="plain">Ordinary text</span>');
    const leaf = document.querySelector(svg ? "path" : "#plain")!;
    const nearby = document.querySelector("#nearby")!;
    const bounds = new DOMRect(620, 370, 70, 50);
    for (const element of document.querySelectorAll("svg,text,tspan")) {
      vi.spyOn(element, "getClientRects").mockReturnValue([bounds] as unknown as DOMRectList);
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(bounds);
    }
    const lookup = (x: number) => x === 640 ? leaf : x === 628 ? nearby : document.body;
    const hitMethods = ["elementFromPoint", "elementsFromPoint"] as const;
    const originals = hitMethods.map((key) => Object.getOwnPropertyDescriptor(document, key));
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: lookup });
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: (x: number) => [lookup(x)] });
    const evaluate = vi.fn(async (fn: (value: never) => unknown, value: never) => fn(value));
    const page = { evaluate, waitForTimeout: vi.fn(async () => undefined), waitForLoadState: vi.fn(async () => undefined),
      goto: vi.fn(async () => undefined), url: () => url, screenshot: vi.fn(async () => Buffer.from("fixture")) };
    getCurrentUser.mockResolvedValue({ id: "user-1" });
    launchCaptureBrowser.mockResolvedValue({ newPage: async () => page, close: async () => undefined });
    try {
      const response = await POST(captureRequest(url));
      expect(response.status).toBe(200);
      const result = await response.json();
      if (svg) {
        expect(evaluate.mock.calls.some(([fn]) => fn === describeInspectSvgTarget)).toBe(true);
        expect(result.pointSummary).toBe("Träffade <path> vid x=640, y=400.");
        expect(result.element).toMatchObject({ tag: "path", className: "stroke", text: null,
          svgTarget: { selector: "#figure svg", name: "Paper print", text: "Visible title", sourcePath: null } });
        expect(JSON.stringify(result)).not.toContain("Hidden label");
      } else if (nearbySvg) {
        expect(evaluate.mock.calls.some(([fn]) => fn === describeInspectSvgTarget)).toBe(false);
        expect(result.pointSummary).toBe('Träffade <span> vid x=640, y=400. text="Ordinary text"');
        expect(result.element).toEqual({ tag: "span", id: "plain", className: null, text: "Ordinary text",
          ariaLabel: null, role: null, href: null, selector: "#plain", nearestHeading: null });
        expect(JSON.stringify(result)).not.toContain("Unselected title");
      } else {
        expect(evaluate.mock.calls.some(([fn]) => fn === describeInspectSvgTarget)).toBe(false);
        expect(result.pointSummary).toBe('Träffade <button> vid x=628, y=400 (justerad från klick x=640, y=400). text="Nearby action"');
        expect(result.element).toEqual({ tag: "button", id: "nearby", className: "action", text: "Nearby action",
          ariaLabel: null, role: null, href: null, selector: "#nearby", nearestHeading: null });
      }
    } finally {
      vi.restoreAllMocks();
      for (const [index, key] of hitMethods.entries()) {
        const descriptor = originals[index];
        if (descriptor) Object.defineProperty(document, key, descriptor);
        else Reflect.deleteProperty(document, key);
      }
      document.body.innerHTML = "";
    }
  });

  it("exponerar inte interna browserfel i 502-svaret", async () => {
    getCurrentUser.mockResolvedValue({ id: "user-1" });
    launchCaptureBrowser.mockRejectedValue(new Error("C:\\secret\\chromium-profile"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const res = await POST(captureRequest("https://preview.example/p/abc"));
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body).toEqual({
        success: false,
        error: "Kunde inte skapa punktbild. Kontrollera att URL:en är publik och att Playwright Chromium finns installerad.",
      });
      expect(JSON.stringify(body)).not.toContain("secret");
      expect(error).toHaveBeenCalledWith(
        "[API/inspector-capture] Capture failed:",
        expect.any(Error),
      );
    } finally {
      error.mockRestore();
    }
  });
});
