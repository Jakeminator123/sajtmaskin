// jsdom is already a runtime dependency; this repo does not ship @types/jsdom.
// @ts-expect-error -- no declaration file for "jsdom"
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { INSPECT_BRIDGE_MESSAGE } from "./inspect-bridge-feature";
import { INSPECT_BRIDGE_SCRIPT } from "./inspect-bridge-script";
import { describeInspectSvgTarget } from "./inspect-svg-target";

type PostedMessage = { data: Record<string, unknown>; targetOrigin: string };

const PROD_PARENTS = [
  "https://sajtmaskin.vercel.app",
  "https://sajtmaskin.se",
  "https://www.sajtmaskin.se",
  "https://sajtmaskin.com",
  "https://www.sajtmaskin.com",
] as const;

function inspectScriptSrc(parents: readonly string[], identity?: {
  versionId?: string;
  previewSessionId?: string;
  lifecycleToken?: string;
}): string {
  const params = new URLSearchParams();
  for (const origin of parents) params.append("parent", origin);
  if (identity?.versionId) params.set("versionId", identity.versionId);
  if (identity?.previewSessionId) {
    params.set("previewSessionId", identity.previewSessionId);
    params.set("lifecycleToken", identity.lifecycleToken ?? "");
  }
  return `https://sajtmaskin.vercel.app/api/inspect-bridge?${params.toString()}`;
}

function loadInspectScript(opts: { scriptSrc: string; href?: string }) {
  const posts: PostedMessage[] = [];
  const parentWindow = {
    postMessage(data: Record<string, unknown>, targetOrigin: string) {
      posts.push({ data, targetOrigin });
    },
  };
  const dom = new JSDOM(
    `<!doctype html><html><body><h1>Hej</h1><section id="hero">Hero</section></body></html>`,
    {
      url: opts.href ?? "https://preview.example/chat1",
      runScripts: "outside-only",
    },
  );
  const { window } = dom;
  Object.defineProperty(window, "parent", { configurable: true, value: parentWindow });
  const script = window.document.createElement("script");
  script.src = opts.scriptSrc;
  window.document.body.appendChild(script);
  Object.defineProperty(window.document, "currentScript", {
    configurable: true,
    value: script,
  });
  window.eval(INSPECT_BRIDGE_SCRIPT);
  return {
    window,
    parentWindow,
    posts,
    dispatch(init: { source: object; origin: string; data: unknown }) {
      const event = new window.MessageEvent("message", {
        origin: init.origin,
        data: init.data,
      });
      Object.defineProperty(event, "source", { configurable: true, value: init.source });
      window.dispatchEvent(event);
    },
  };
}

function readyPosts(posts: PostedMessage[]) {
  return posts.filter((post) => post.data.type === INSPECT_BRIDGE_MESSAGE.ready);
}

/**
 * Scriptet serveras rått som en sträng och kan inte typkontrolleras mot
 * `INSPECT_BRIDGE_MESSAGE`. Testerna nedan är därför kontraktet: driftar de isär
 * blir bron tyst i previewen utan att något annat går sönder.
 */
describe("INSPECT_BRIDGE_SCRIPT", () => {
  it("känner till exakt de meddelandetyper som parent-sidan lyssnar på", () => {
    for (const type of Object.values(INSPECT_BRIDGE_MESSAGE)) {
      expect(INSPECT_BRIDGE_SCRIPT).toContain(`"${type}"`);
    }
  });

  it("skickar upp fälten som klassificeringen behöver", () => {
    // Egen text (inte barnens) skiljer en literal från en wrapper; `src` och
    // antalet barn avgör bild- respektive textåtgärden.
    expect(INSPECT_BRIDGE_SCRIPT).toContain("ownText: ownTextOf(el)");
    expect(INSPECT_BRIDGE_SCRIPT).toContain("childElementCount:");
    expect(INSPECT_BRIDGE_SCRIPT).toContain('src: clean(el.getAttribute && el.getAttribute("src"))');
  });

  it("stämplar varje child-meddelande med previewens hostägda identitet", () => {
    expect(INSPECT_BRIDGE_SCRIPT).toContain("identity: IDENTITY");
    expect(INSPECT_BRIDGE_SCRIPT).toContain('versionId: qp("versionId")');
    expect(INSPECT_BRIDGE_SCRIPT).toContain('previewSessionId: qp("previewSessionId")');
    expect(INSPECT_BRIDGE_SCRIPT).toContain('lifecycleToken: qp("lifecycleToken")');
  });

  it("lyssnar på drag för rektangelmarkering och följer elementet vid scroll", () => {
    expect(INSPECT_BRIDGE_SCRIPT).toContain('document.addEventListener("mousedown", onDown, true)');
    expect(INSPECT_BRIDGE_SCRIPT).toContain('document.addEventListener("mouseup", onUp, true)');
    expect(INSPECT_BRIDGE_SCRIPT).toContain('window.addEventListener("scroll", onViewportChange, true)');
    expect(INSPECT_BRIDGE_SCRIPT).toContain("post(T.region,");
    expect(INSPECT_BRIDGE_SCRIPT).toContain("post(T.rect,");
  });

  it("städar upp allt drag-tillstånd när läget slås av", () => {
    expect(INSPECT_BRIDGE_SCRIPT).toContain(
      "lastHover = null; tracked = null; dragStart = null; dragging = false; suppressClick = false;",
    );
    expect(INSPECT_BRIDGE_SCRIPT).toContain('document.removeEventListener("mouseup", onUp, true)');
  });

  it("kan rapportera sektionsrektanglar utan att inspect-läget är på", () => {
    expect(INSPECT_BRIDGE_SCRIPT).toContain("function collectSections()");
    expect(INSPECT_BRIDGE_SCRIPT).toContain("post(T.sections,");
    expect(INSPECT_BRIDGE_SCRIPT).toContain("vpPercent:");
    expect(INSPECT_BRIDGE_SCRIPT).toContain("e.data.type === T.requestSections");
  });

  it("hoppar över parent-identiska wrappers så sektionstaket inte svälter footern", () => {
    // P2: MAX_SECTION_CANDIDATES räknas i DOM-ordning; nästlade fullbredds-divs
    // får inte äta alla platser innan <footer> nås.
    expect(INSPECT_BRIDGE_SCRIPT).toContain("function isNearIdenticalParent(el, r, vh)");
    expect(INSPECT_BRIDGE_SCRIPT).toContain("* 0.01");
    expect(INSPECT_BRIDGE_SCRIPT).toContain("if (isNearIdenticalParent(el, r, vh)) continue;");
  });

  it("fångar browser-runtime-fel och postar clientError oberoende av inspect-läge", () => {
    expect(INSPECT_BRIDGE_SCRIPT).toContain(`"${INSPECT_BRIDGE_MESSAGE.clientError}"`);
    expect(INSPECT_BRIDGE_SCRIPT).toContain('window.addEventListener("error"');
    expect(INSPECT_BRIDGE_SCRIPT).toContain('window.addEventListener("unhandledrejection"');
    expect(INSPECT_BRIDGE_SCRIPT).toContain("console.error");
    // Bugbot high: Reacts vanligaste mismatch-texter ("Text content does not
    // match server-rendered HTML") innehåller inte "hydrat" — filtret måste
    // täcka även dem.
    expect(INSPECT_BRIDGE_SCRIPT).toContain("/hydrat|server[- ]rendered|not match|didn.t match|mismatch/i");
    // Bugbot medium: händelser utan message/error (t.ex. resursfel) ska inte
    // postas som uncaught.
    expect(INSPECT_BRIDGE_SCRIPT).toContain("if (!e.message && !e.error) return;");
    expect(INSPECT_BRIDGE_SCRIPT).toContain('postClientError("uncaught"');
    expect(INSPECT_BRIDGE_SCRIPT).toContain('postClientError("unhandledrejection"');
    expect(INSPECT_BRIDGE_SCRIPT).toContain('postClientError("hydration"');
    expect(INSPECT_BRIDGE_SCRIPT).toContain("post(T.clientError,");
    // Tak + dedupe per sidladdning (inte gated på enabled/setMode).
    expect(INSPECT_BRIDGE_SCRIPT).toContain("MAX_CLIENT_ERRORS");
    expect(INSPECT_BRIDGE_SCRIPT).toContain("postedClientErrors");
  });
});

describe("INSPECT_BRIDGE_SCRIPT parent allowlist", () => {
  it("postar ready till varje exakt tillåten parent, inklusive .se och .com", () => {
    const identity = {
      versionId: "ver_1",
      previewSessionId: "ps_1",
      lifecycleToken: "life_1",
    };
    const { posts } = loadInspectScript({
      scriptSrc: inspectScriptSrc(PROD_PARENTS, identity),
    });

    const ready = readyPosts(posts);
    expect(ready.map((post) => post.targetOrigin)).toEqual([...PROD_PARENTS]);
    expect(ready.every((post) => post.targetOrigin !== "*")).toBe(true);
    expect(ready[0]?.data.source).toBe("sajtmaskin-inspect");
    expect(ready[0]?.data.identity).toEqual(identity);
    expect(ready.some((post) => post.targetOrigin === "https://sajtmaskin.se")).toBe(true);
    expect(ready.some((post) => post.targetOrigin === "https://sajtmaskin.vercel.app")).toBe(true);
    expect(ready.some((post) => post.targetOrigin === "https://sajtmaskin.com")).toBe(true);
  });

  it("avvisar set-mode från origin utanför allowlistan", () => {
    const harness = loadInspectScript({ scriptSrc: inspectScriptSrc(PROD_PARENTS) });
    harness.dispatch({
      source: harness.parentWindow,
      origin: "https://evil.example",
      data: { type: INSPECT_BRIDGE_MESSAGE.setMode, enabled: true },
    });
    expect(harness.window.document.documentElement.style.cursor).not.toBe("crosshair");
  });

  it("avvisar set-mode med tillåten origin men fel event.source", () => {
    const harness = loadInspectScript({ scriptSrc: inspectScriptSrc(PROD_PARENTS) });
    harness.dispatch({
      source: harness.window,
      origin: "https://sajtmaskin.se",
      data: { type: INSPECT_BRIDGE_MESSAGE.setMode, enabled: true },
    });
    expect(harness.window.document.documentElement.style.cursor).not.toBe("crosshair");
  });

  it("accepterar set-mode från parent-fönstret och en tillåten origin", () => {
    const harness = loadInspectScript({ scriptSrc: inspectScriptSrc(PROD_PARENTS) });
    harness.dispatch({
      source: harness.parentWindow,
      origin: "https://sajtmaskin.se",
      data: { type: INSPECT_BRIDGE_MESSAGE.setMode, enabled: true },
    });
    expect(harness.window.document.documentElement.style.cursor).toBe("crosshair");
  });

  it("keeps the path pick and captures its SVG root using the same DOM reader as the worker", () => {
    const harness = loadInspectScript({ scriptSrc: inspectScriptSrc(PROD_PARENTS) });
    const { document } = harness.window;
    const card = document.createElement("section");
    card.id = ["cover", "example"].join("-");
    card.setAttribute("data-sajtmaskin-source", "components/cover.tsx:18");
    card.innerHTML = '<svg role="img" aria-labelledby="cover-title"><title id="cover-title">Paper print</title><path d="M0 0"/>' +
      '<text>Visible title</text><text style="display:none">Hidden label</text><defs><text>Unused definition</text></defs></svg>' +
      '<button aria-label="Save"><svg aria-hidden="true"><path d="M1 1"/></svg></button>';
    document.body.appendChild(card);
    for (const element of card.querySelectorAll("svg,text")) {
      element.getClientRects = () => [{ width: 100, height: 40 }];
      element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 40 });
    }
    const path = card.querySelector("path");
    document.elementsFromPoint = () => [path];
    document.elementFromPoint = () => path;
    harness.dispatch({ source: harness.parentWindow, origin: PROD_PARENTS[0],
      data: { type: INSPECT_BRIDGE_MESSAGE.setMode, enabled: true } });
    path.dispatchEvent(new harness.window.MouseEvent("click", { bubbles: true, clientX: 24, clientY: 15 }));

    const pick = harness.posts.find(({ data }) => data.type === INSPECT_BRIDGE_MESSAGE.pick)?.data.payload;
    const expected = { selector: '#cover-example svg[role="img"]', name: "Paper print",
      text: "Visible title", sourcePath: "components/cover.tsx:18" };
    expect(pick).toMatchObject({ tag: "path", svgTarget: expected });
    const workerRead = harness.window.eval(`(${describeInspectSvgTarget.toString()})`);
    expect(workerRead({ selector: "#cover-example > svg > path", x: 24, y: 15 })).toEqual(expected);
    expect(workerRead({ selector: "#cover-example path", x: 24, y: 15 })).toBeNull();
    expect(workerRead({ selector: "#hero", x: 24, y: 15 })).toBeNull();
    harness.window.close();
  });

  it("räknar likadana element vid klick (samma tagg, klass och föräldrakedja), inte vid hover", () => {
    const harness = loadInspectScript({ scriptSrc: inspectScriptSrc(PROD_PARENTS) });
    const { document } = harness.window;
    const list = document.createElement("ol");
    // Fem steg ur samma `.map` (klassen med olika blanksteg räknas lika), en
    // strong med annan klass och en strong utanför listan.
    list.innerHTML = [1, 2, 3, 4, 5]
      .map((n) => `<li class="step"><p><strong class="${n === 2 ? " font-semibold text-foreground" : "font-semibold  text-foreground"}">Er del:</strong> steg ${n}</p></li>`)
      .join("") + '<li class="step"><p><strong class="font-bold">Er del:</strong></p></li>';
    document.body.appendChild(list);
    const loose = document.createElement("p");
    loose.innerHTML = '<strong class="font-semibold text-foreground">Er del:</strong>';
    document.body.appendChild(loose);
    const fourth = list.querySelectorAll("strong")[3];
    document.elementsFromPoint = () => [fourth];
    document.elementFromPoint = () => fourth;
    harness.dispatch({ source: harness.parentWindow, origin: PROD_PARENTS[0],
      data: { type: INSPECT_BRIDGE_MESSAGE.setMode, enabled: true } });
    fourth.dispatchEvent(new harness.window.MouseEvent("mousemove", { bubbles: true, clientX: 5, clientY: 5 }));
    fourth.dispatchEvent(new harness.window.MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));

    const hover = harness.posts.find(({ data }) => data.type === INSPECT_BRIDGE_MESSAGE.hover)?.data.payload;
    const pick = harness.posts.find(({ data }) => data.type === INSPECT_BRIDGE_MESSAGE.pick)?.data.payload;
    expect(pick).toMatchObject({ tag: "strong", twins: { count: 5, index: 4 } });
    if (hover) expect(hover).not.toHaveProperty("twins");

    const lone = document.createElement("h2");
    lone.className = "title";
    lone.textContent = "Ensam";
    document.body.appendChild(lone);
    document.elementsFromPoint = () => [lone];
    document.elementFromPoint = () => lone;
    lone.dispatchEvent(new harness.window.MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
    const picks = harness.posts.filter(({ data }) => data.type === INSPECT_BRIDGE_MESSAGE.pick);
    expect(picks.at(-1)?.data.payload).toMatchObject({ tag: "h2", twins: { count: 1, index: 1 } });
    harness.window.close();
  });

  it("bekräftar redo på nytt när den tillåtna föräldern har fått versionsuppgifterna", () => {
    const identity = { versionId: "ver_1", previewSessionId: "ps_1", lifecycleToken: "life_1" };
    const harness = loadInspectScript({ scriptSrc: inspectScriptSrc(PROD_PARENTS, identity) });
    const startup = readyPosts(harness.posts);
    const before = harness.posts.length;
    harness.dispatch({
      source: harness.parentWindow,
      origin: PROD_PARENTS[0],
      data: { type: INSPECT_BRIDGE_MESSAGE.requestReady },
    });
    expect(readyPosts(harness.posts.slice(before))).toEqual(startup);
    expect(startup.length).toBe(PROD_PARENTS.length);
  });

  it("accepterar request-sections från rätt parent och postar till hela allowlistan", () => {
    const harness = loadInspectScript({ scriptSrc: inspectScriptSrc(PROD_PARENTS) });
    const before = harness.posts.length;
    harness.dispatch({
      source: harness.parentWindow,
      origin: "https://sajtmaskin.com",
      data: { type: INSPECT_BRIDGE_MESSAGE.requestSections },
    });
    const sectionPosts = harness.posts
      .slice(before)
      .filter((post) => post.data.type === INSPECT_BRIDGE_MESSAGE.sections);
    expect(sectionPosts.map((post) => post.targetOrigin)).toEqual([...PROD_PARENTS]);
    expect(sectionPosts.every((post) => post.data.source === "sajtmaskin-inspect")).toBe(true);
  });

  it("använder location.origin för same-origin-shimmen utan wildcard", () => {
    const harness = loadInspectScript({
      href: "https://sajtmaskin.se/api/preview-render?chatId=c1",
      scriptSrc: "/api/inspect-bridge",
    });
    const ready = readyPosts(harness.posts);
    expect(ready).toHaveLength(1);
    expect(ready[0]?.targetOrigin).toBe("https://sajtmaskin.se");
    expect(ready.every((post) => post.targetOrigin !== "*")).toBe(true);

    harness.dispatch({
      source: harness.window,
      origin: "https://sajtmaskin.se",
      data: { type: INSPECT_BRIDGE_MESSAGE.setMode, enabled: true },
    });
    expect(harness.window.document.documentElement.style.cursor).not.toBe("crosshair");

    harness.dispatch({
      source: harness.parentWindow,
      origin: "https://sajtmaskin.se",
      data: { type: INSPECT_BRIDGE_MESSAGE.setMode, enabled: true },
    });
    expect(harness.window.document.documentElement.style.cursor).toBe("crosshair");
  });

  it("stämplar version/session/lifecycle och postar inte till ogiltig parent-query", () => {
    const { posts } = loadInspectScript({
      scriptSrc: inspectScriptSrc(["*", "https://evil.example/path", "https://sajtmaskin.se"], {
        versionId: "ver_locked",
        previewSessionId: "ps_locked",
        lifecycleToken: "life_locked",
      }),
    });
    const ready = readyPosts(posts);
    expect(ready.map((post) => post.targetOrigin)).toEqual(["https://sajtmaskin.se"]);
    expect(ready[0]?.data.identity).toEqual({
      versionId: "ver_locked",
      previewSessionId: "ps_locked",
      lifecycleToken: "life_locked",
    });
    expect(posts.some((post) => post.targetOrigin === "*")).toBe(false);
  });
});
