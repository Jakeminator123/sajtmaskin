import { afterEach, describe, expect, it } from "vitest";
import { INSPECT_CAPTURE_EVENT, type InspectCaptureEventDetail } from "@/lib/builder/inspect-events";
import { buildJsxElementRegistry } from "@/lib/builder/jsx-element-registry";
import {
  bridgePickLocation, dispatchBridgeInspectPoint, matchForElement, type BridgePick,
} from "./usePreviewInspectBridge";

// ALINAPEK5: punkten till chatten bär «rätt fil, osäker rad» när registret
// inte kan välja rad men filen är entydig.
describe("dispatchBridgeInspectPoint", () => {
  const seen: InspectCaptureEventDetail[] = [];
  const listener = (event: Event) => seen.push((event as CustomEvent<InspectCaptureEventDetail>).detail);
  afterEach(() => {
    window.removeEventListener(INSPECT_CAPTURE_EVENT, listener);
    seen.length = 0;
  });
  const pick = (extra: Partial<BridgePick>): BridgePick => ({
    element: { tag: "img", className: "h-full w-full object-cover", text: null },
    match: null,
    rect: { x: 0, y: 0, width: 100, height: 50 },
    click: { x: 50, y: 25 },
    viewport: { w: 1000, h: 800 },
    ...extra,
  });

  it("skickar filen och kandidatraderna utan rad när toppen är delad i en fil", () => {
    window.addEventListener(INSPECT_CAPTURE_EVENT, listener);
    dispatchBridgeInspectPoint(pick({ candidates: { filePath: "app/page.tsx", lineNumbers: [72, 122, 145] } }), "https://p.example/");
    expect(seen[0]?.element).toMatchObject({ sourcePath: "app/page.tsx", sourceLine: null, sourceLineCandidates: [72, 122, 145] });
    expect(seen[0]?.pointSummary).toContain("→ app/page.tsx");
  });

  it("skickar fil och rad vid säker träff, och inga kandidater", () => {
    window.addEventListener(INSPECT_CAPTURE_EVENT, listener);
    const [item] = buildJsxElementRegistry([{ name: "page.tsx", path: "app/page.tsx", type: "file",
      content: '<Image src="/a.svg" alt="Bana" className="h-full w-full object-cover" />' }]);
    dispatchBridgeInspectPoint(pick({ match: { item: item!, score: 120 } }), "https://p.example/");
    expect(seen[0]?.element).toMatchObject({ sourcePath: "app/page.tsx", sourceLine: 1 });
    expect(seen[0]?.element).not.toHaveProperty("sourceLineCandidates");
  });

  it("utan träff och kandidater: ingen källfil", () => {
    window.addEventListener(INSPECT_CAPTURE_EVENT, listener);
    dispatchBridgeInspectPoint(pick({}), "https://p.example/");
    expect(seen[0]?.element).toMatchObject({ sourcePath: null, sourceLine: null });
    expect(seen[0]?.element).not.toHaveProperty("sourceLineCandidates");
  });

  // Granskningen av #2176 (M34): sidans egen källmärkning är reserv utan rad.
  it("utan träff: sidans egen källmärkning blir källfil utan rad, och den vinner över kandidater i en annan fil", () => {
    window.addEventListener(INSPECT_CAPTURE_EVENT, listener);
    const element = { tag: "img", className: "kort", text: null, sourcePath: "components/hero.tsx" };
    dispatchBridgeInspectPoint(pick({ element }), "https://p.example/");
    dispatchBridgeInspectPoint(pick({ element, candidates: { filePath: "app/page.tsx", lineNumbers: [1, 2] } }), "https://p.example/");
    for (const point of seen) {
      expect(point.element).toMatchObject({ sourcePath: "components/hero.tsx", sourceLine: null });
      expect(point.element).not.toHaveProperty("sourceLineCandidates");
    }
    expect(seen).toHaveLength(2);
  });
});

// Granskningen av #2176 (M32): bryggan skickar bildens alt och src till registret.
describe("matchForElement", () => {
  const registry = buildJsxElementRegistry([{ name: "page.tsx", path: "app/page.tsx", type: "file", content: [
    '<Image src="/a.jpg" alt="Hamnen" className="kort" />',
    '<Image src="/b.jpg" alt="Båten" className="kort" />',
  ].join("\n") }]);
  const element = { tag: "img", className: "kort", text: null };

  it("sidans alt skiljer tvillingarna åt", () => {
    expect(matchForElement(registry, { ...element, alt: "Båten", src: "/_next/image?w=64" }).match?.item.lineNumber).toBe(2);
  });

  it("sidans src skiljer tvillingarna åt", () => {
    expect(matchForElement(registry, { ...element, src: "/_next/image?url=%2Fa.jpg&w=64" }).match?.item.lineNumber).toBe(1);
  });

  it("utan alt och src: rätt fil, osäker rad", () => {
    expect(matchForElement(registry, element)).toEqual({
      match: null, candidates: { filePath: "app/page.tsx", lineNumbers: [1, 2] },
    });
  });
});

// Granskningen av #2176 (F2): menyn får registrets kolumn.
describe("bridgePickLocation", () => {
  it("ger fil, rad och kolumn för träffen, annars ingenting", () => {
    const [, second] = buildJsxElementRegistry([{ name: "page.tsx", path: "app/page.tsx", type: "file",
      content: '<nav><Link href="/">Hem</Link> <Link href="/om">Om</Link></nav>' }]).filter((item) => item.tag === "a");
    expect(bridgePickLocation({ match: { item: second!, score: 100 } }))
      .toEqual({ filePath: "app/page.tsx", lineNumber: 1, column: 32 });
    expect(bridgePickLocation({ match: null })).toBeNull();
  });
});
