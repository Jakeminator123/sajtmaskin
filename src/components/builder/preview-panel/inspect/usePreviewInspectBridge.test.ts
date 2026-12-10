import { afterEach, describe, expect, it } from "vitest";
import { INSPECT_CAPTURE_EVENT, type InspectCaptureEventDetail } from "@/lib/builder/inspect-events";
import { buildJsxElementRegistry } from "@/lib/builder/jsx-element-registry";
import { dispatchBridgeInspectPoint, type BridgePick } from "./usePreviewInspectBridge";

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
});
