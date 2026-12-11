import { afterEach, describe, expect, it } from "vitest";
import { INSPECT_CAPTURE_EVENT, type InspectCaptureEventDetail } from "@/lib/builder/inspect-events";
import { judgeElementRepetition } from "@/lib/builder/element-repetition";
import { classifyInspectedElement } from "@/lib/builder/inspect-element-actions";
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

  // LISTPEK: punkten till chatten fungerar som förut och bär «ett av flera».
  it("bär upprepningen till chatten bara när elementet är ett av flera", () => {
    window.addEventListener(INSPECT_CAPTURE_EVENT, listener);
    dispatchBridgeInspectPoint(pick({}), "https://p.example/",
      { kind: "several", reason: "list", count: 5, index: 4 });
    dispatchBridgeInspectPoint(pick({}), "https://p.example/",
      { kind: "several", reason: "component", count: null, index: null });
    dispatchBridgeInspectPoint(pick({}), "https://p.example/", { kind: "one" });
    dispatchBridgeInspectPoint(pick({}), "https://p.example/", { kind: "unknown", count: 3, index: 2 });
    dispatchBridgeInspectPoint(pick({}), "https://p.example/");
    expect(seen.map((point) => point.element?.repetition ?? null)).toEqual([
      { kind: "list", count: 5, index: 4 },
      { kind: "component", count: null, index: null },
      null, null, null,
    ]);
    expect(seen[2]?.element).not.toHaveProperty("repetition");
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

// Andra granskningen av #2176 (R2-1, M15–M18): en delad topp på samma rad
// ger ingen kolumn, och då gissar menyn inte. Kedjan registret → plats →
// menyn som i PreviewPanel.
describe("delad topp på samma rad: menyn gissar inte", () => {
  const several = {
    available: false,
    reason: "Raden har flera element av samma slag, så vi vet inte vilket du menar. Ändra det i kodvyn i stället.",
  };
  const actionsFor = (line: string, hint: Parameters<typeof matchForElement>[1] & { tag: string }, element: { ownText?: string; src?: string } = {}) => {
    const content = ["export default function P() {", "  return (", `    ${line}`, "  );", "}"].join("\n");
    const files = [{ name: "page.tsx", path: "app/page.tsx", type: "file" as const, content }];
    const registry = buildJsxElementRegistry(files);
    const { match } = matchForElement(registry, hint);
    const location = bridgePickLocation({ match });
    return { location, actions: classifyInspectedElement({
      element: { tag: hint.tag, ownText: element.ownText ?? null, text: hint.text ?? null, src: element.src ?? null, childElementCount: 0 },
      location, fileContent: content,
      repetitionAt: (index) => judgeElementRepetition({
        files, registry, filePath: location?.filePath ?? "", index, element: { tag: hint.tag, className: hint.className },
      }),
    }) };
  };

  it("M15: `<a>` och `<Link>` med samma klasser: varken borttagning eller textändring", () => {
    const { location, actions } = actionsFor('<p><a href={x} className="n">{a}</a> · <Link href={y} className="n">{b}</Link></p>',
      { tag: "a", className: "n", text: "Instagram" }, { ownText: "Instagram" });
    expect(location).toEqual({ filePath: "app/page.tsx", lineNumber: 3 });
    expect(actions).toEqual({ editText: several, replaceImage: several, deleteElement: several });
  });

  it("M16: `<img>` och `<Image>`: varken borttagning eller bildbyte", () => {
    const src = "/_next/image?url=%2Fb.jpg&w=640&q=75";
    const { location, actions } = actionsFor('<div className="r"><img src={a} alt={a} className="i" /><Image src="/b.jpg" alt={b} className="i" /></div>',
      { tag: "img", className: "i", alt: "B", src }, { src });
    expect(location).not.toHaveProperty("column");
    expect(actions).toEqual({ editText: several, replaceImage: several, deleteElement: several });
  });

  it("M17: två likadana `<span>`: ingen textändring på den första", () => {
    const { location, actions } = actionsFor('<p className="f"><span className="d">·</span> Kontakt <span className="d">·</span> Om</p>',
      { tag: "span", className: "d", text: "·" }, { ownText: "·" });
    expect(location).not.toHaveProperty("column");
    expect(actions.editText).toEqual(several);
    expect(actions.deleteElement).toEqual(several);
  });

  it("M18: två identiska `<img>`: varken bildbyte eller borttagning", () => {
    const { location, actions } = actionsFor('<div className="r"><img src="/a.jpg" alt="A" className="i" /><img src="/a.jpg" alt="A" className="i" /></div>',
      { tag: "img", className: "i", alt: "A", src: "/a.jpg" }, { src: "/a.jpg" });
    expect(location).not.toHaveProperty("column");
    expect(actions).toEqual({ editText: several, replaceImage: several, deleteElement: several });
  });

  it("en tvilling som skiljs ut av alt behåller kolumnen och får exakt sin bild", () => {
    const line = '<div className="r"><img src="/a.jpg" alt="A" className="i" /><img src="/b.jpg" alt="B" className="i" /></div>';
    const { location, actions } = actionsFor(line, { tag: "img", className: "i", alt: "B", src: "/b.jpg" }, { src: "/b.jpg" });
    expect(location?.column).toBe(line.indexOf('<img src="/b.jpg"') + 5);
    expect(actions.replaceImage).toMatchObject({ available: true, target: { find: 'src="/b.jpg"' } });
    // Två `<img>` på raden: servern kan inte ta en kolumn.
    expect(actions.deleteElement).toEqual(several);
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
