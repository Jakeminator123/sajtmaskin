/**
 * L5c PR N: Alina's column in the preparation. Her cards become suggestions
 * under the requirements (fresh) or proposals here (late or refused); a sketch
 * change is always a proposal; nothing is applied without the customer's
 * click; a silent gateway says so and leaves the rest working. The transport
 * is canned: no request reaches Alina or a model.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LibraryStreamError, type LibraryTransport } from "@/components/alina-library/library-stream";
import type { LibraryChatEvent, LibraryChatRequest, LibraryProposal } from "@/lib/alina-library/contract";
import { createEmptySketch } from "@/lib/alina-library/sketch/operations";
import type { LibrarySketch, SketchPart } from "@/lib/alina-library/sketch/model";
import { emptyPreparationBasis, type PreparationAlinaProposal } from "@/lib/builder/preparation/use-preparation";
import {
  ALINA_UNAVAILABLE_TEXT,
  describeSketchChange,
  mergeCardSuggestions,
  PrepAlinaColumn,
  preparationAlinaEndpoint,
  sketchPageCountNote,
  type PrepAlinaController,
} from "./PrepAlinaColumn";

const usage = { lane: "fast", rounds: 1, toolCalls: 0, promptTokens: 1, completionTokens: 1, ms: 1 } as const;

function card(id: string, title: string, placement: string | null = null): LibraryProposal {
  const [registry, name] = id.split("/");
  return { id, ref: { registry, name }, title, why: `Passar för ${title}.`, placement, adaptations: [], facts: { exists: true } as never };
}

function part(overrides: Partial<SketchPart> & Pick<SketchPart, "id" | "kind" | "title">): SketchPart {
  return {
    route: "/", parentId: null, slot: null, source: null, capabilityId: null, hard: false,
    effects: [], tokens: {}, note: null, addedBy: "alina", ...overrides,
  };
}

function controller(overrides: Partial<PrepAlinaController> = {}): PrepAlinaController {
  return {
    basis: emptyPreparationBasis(),
    proposals: [],
    saveNow: vi.fn(async () => ({ status: "saved" as const })),
    submitAlinaChange: vi.fn(async () => "applied" as const),
    proposeAlinaChange: vi.fn(),
    applyProposal: vi.fn(),
    dismissProposal: vi.fn(),
    ...overrides,
  };
}

/** A transport that answers each question with the next list of events (or throws its error). */
function canned(...answers: (LibraryChatEvent[] | Error)[]) {
  const requests: LibraryChatRequest[] = [];
  const transport: LibraryTransport = (request) => {
    requests.push(request);
    const answer = answers.shift() ?? [];
    return (async function* () {
      if (answer instanceof Error) throw answer;
      for (const event of answer) yield event;
    })();
  };
  return { transport, requests };
}

async function ask(question: string) {
  fireEvent.change(screen.getByLabelText("Din fråga till Alina"), { target: { value: question } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Fråga Alina" }));
  });
}

describe("PrepAlinaColumn", () => {
  it("only offers the final cumulative sketch and never a partial or interrupted version", async () => {
    const ctrl = controller();
    const first = { ...createEmptySketch("Kontorshotellet"), nextPartNumber: 2,
      parts: [part({ id: "p1", kind: "section", title: "Kontor i Vasastan" })] };
    const next = { ...first, nextPartNumber: 3, parts: [...first.parts, part({ id: "p2", kind: "section", title: "Bildgalleri" })] };
    const events = [first, next].map((sketch) => ({ type: "sketch" as const, label: "Ändring", baseRevision: 4, sketch }));
    const { transport } = canned(events, [...events, { type: "done", usage }]);
    render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    await ask("Skissa");
    expect(ctrl.proposeAlinaChange).not.toHaveBeenCalled();
    await ask("Försök igen");
    expect(ctrl.proposeAlinaChange).toHaveBeenCalledTimes(1);
    expect(ctrl.proposeAlinaChange).toHaveBeenCalledWith({ baseRevision: 4, patch: { sketch: expect.objectContaining({
      parts: [expect.objectContaining({ source: { registry: "@sajtmaskin", name: "saas-hero" } }),
        expect.objectContaining({ title: "Bildgalleri", source: null })],
    }) } });
  });
  it("asks for the displayed URL only on approval, keeping the customer's unsent text", async () => {
    const url = "https://dg97.se/kontor";
    const { transport, requests } = canned(
      [{ type: "session", session: "t1" }, { type: "source_approval", url }, { type: "done", usage }],
      [{ type: "answer", text: "Kontorsrum" }, { type: "done", usage }],
    );
    const ctrl = controller();
    const { rerender } = render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    await ask("Hitta kontor och föreslå en skiss");
    expect(screen.getByText(url)).toBeTruthy();
    expect(requests).toHaveLength(1);
    const pending = { id: "p", baseRevision: 1, patch: { sketch: createEmptySketch() } };
    rerender(<PrepAlinaColumn projectId="p1" controller={{ ...ctrl, proposals: [pending] }} transport={transport} />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Läs sidan" }).disabled).toBe(true);
    rerender(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    const input = screen.getByLabelText("Din fråga till Alina") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Ett utkast" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Läs sidan" })));
    expect(requests[1]).toEqual({ question: `Läs sidan ${url}\nFortsätt med min förra fråga.`, session: "t1" });
    expect(input.value).toBe("Ett utkast");
    expect(screen.queryByRole("button", { name: "Läs sidan" })).toBeNull();
  });

  it("dismisses a page without sending another question when skipped", async () => {
    const { transport, requests } = canned([{ type: "source_approval", url: "https://dg97.se/" }, { type: "done", usage }]);
    render(<PrepAlinaColumn projectId="p1" controller={controller()} transport={transport} />);
    await ask("Vilken sida?");
    fireEvent.click(screen.getByRole("button", { name: "Hoppa över" }));
    expect(requests).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Läs sidan" })).toBeNull();
  });

  it("asks nothing on mount and saves the waiting change before the question", async () => {
    const ctrl = controller();
    const { transport, requests } = canned([{ type: "session", session: "t1" }, { type: "answer", text: "Hej!" }, { type: "done", usage }]);
    render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    expect(requests).toHaveLength(0);

    await ask("Vad passar en frisör?");
    expect(ctrl.saveNow).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([{ question: "Vad passar en frisör?" }]);
    expect(screen.getByText("Hej!")).toBeTruthy();
  });

  it("puts the composer's text in the basis before the save that precedes the question (pilot 2 F3)", async () => {
    const order: string[] = [];
    const ctrl = controller({ saveNow: vi.fn(async () => { order.push("save"); return { status: "saved" as const }; }) });
    const sync = vi.fn(() => { order.push("sync"); });
    const { transport, requests } = canned([{ type: "answer", text: "Hej!" }, { type: "done", usage }]);
    render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} syncBeforeAsk={sync} />);
    expect(sync).not.toHaveBeenCalled();

    await ask("Föreslå en första skiss");
    expect(order).toEqual(["sync", "save"]);
    expect(requests).toHaveLength(1);
  });

  it("asks nothing when the save before the question fails or another tab saved first (pilot 2 F3)", async () => {
    const saveNow = vi.fn()
      .mockResolvedValueOnce({ status: "stale" })
      .mockResolvedValueOnce({ status: "error", message: "Underlaget kunde inte sparas. Kontrollera anslutningen." })
      .mockRejectedValueOnce(new Error("x"));
    const { transport, requests } = canned();
    render(<PrepAlinaColumn projectId="p1" controller={controller({ saveNow })} transport={transport} />);

    await ask("Föreslå en första skiss");
    expect(screen.getByText(/ändrades i en annan flik/)).toBeTruthy();
    await ask("Föreslå en första skiss igen");
    expect(screen.getByText("Underlaget kunde inte sparas. Kontrollera anslutningen.")).toBeTruthy();
    await ask("En tredje gång");
    expect(screen.getByText("Underlaget kunde inte sparas.")).toBeTruthy();
    expect(saveNow).toHaveBeenCalledTimes(3);
    expect(requests).toHaveLength(0);
    // The column is free again for the next question.
    expect(screen.getByRole("button", { name: "Fråga Alina" })).toBeTruthy();
  });

  it("sends her cards as her own suggestions from the revision she read; the customer still adds each one", async () => {
    const basis = { ...emptyPreparationBasis(), suggestions: [{ id: "alina:@x/old", text: "Gammalt", by: "alina" as const }] };
    const ctrl = controller({ basis });
    const { transport } = canned([
      { type: "proposals", proposals: [card("@shadcn/booking", "Bokning", "Startsidan"), card("@x/old", "Gammalt")], baseRevision: 3 },
      { type: "answer", text: "Bokning passar." },
      { type: "done", usage },
    ]);
    render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    await ask("Bokning?");

    expect(ctrl.submitAlinaChange).toHaveBeenCalledWith({
      baseRevision: 3,
      patch: {
        suggestions: [
          { id: "alina:@x/old", text: "Gammalt", by: "alina" },
          { id: "alina:@shadcn/booking", text: "Bokning (Startsidan)", by: "alina" },
        ],
      },
    });
    // Nothing about the requirements or the choices is changed here.
    expect(ctrl.applyProposal).not.toHaveBeenCalled();
    expect(screen.getByText(/Klicka «Lägg till» på dem du vill ha med/)).toBeTruthy();
  });

  it("offers a separate gallery choice on a note and respects an exclusion", () => {
    const sketch = { ...createEmptySketch(), parts: [
      part({ id: "p1", kind: "section", title: "Hos oss", note: "Bildgalleri utan bildtexter" }),
    ] };
    const ctrl = controller({ proposals: [{ id: "p", baseRevision: 1, patch: { sketch } }] });
    const { rerender } = render(<PrepAlinaColumn projectId="p1" controller={ctrl} />);
    expect(ctrl.applyProposal).not.toHaveBeenCalled();
    expect(screen.getByText("shadcn · bildrutnät")).toBeTruthy();
    const input = screen.getByLabelText("Din fråga till Alina");
    fireEvent.change(input, { target: { value: "Föreslå även en prislista" } });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Fråga Alina" }).disabled).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(ctrl.saveNow).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Tillämpa bara skissen" }));
    expect(ctrl.applyProposal).toHaveBeenCalledWith("p");
    fireEvent.click(screen.getByRole("button", { name: "Tillämpa med bildgalleri" }));
    expect(ctrl.applyProposal).toHaveBeenCalledWith("p", true);
    ctrl.basis.choices.excludedDossierIds = ["gallery-lightbox"];
    rerender(<PrepAlinaColumn projectId="p1" controller={ctrl} />);
    expect(screen.queryByText("Tillämpa med bildgalleri")).toBeNull();
    expect(screen.queryByText("shadcn · bildrutnät")).toBeNull();
    expect(screen.getByText("shadcn · textkort")).toBeTruthy();
  });

  it("never applies a sketch change: it becomes a proposal, also for a function and a hard connection", async () => {
    const ctrl = controller();
    const sketch = createEmptySketch("Frisören");
    const { transport } = canned([
      { type: "sketch", sketch, label: "Lade till bokning", baseRevision: 5 },
      { type: "done", usage },
    ]);
    render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    await ask("Lägg bokning på skissen");
    expect(ctrl.proposeAlinaChange).toHaveBeenCalledWith({ baseRevision: 5, patch: { sketch } });
    expect(ctrl.submitAlinaChange).not.toHaveBeenCalled();
  });

  it("shows each proposal with what it would add, and applies or dismisses only on a click", () => {
    const next: LibrarySketch = {
      ...createEmptySketch("Frisören"),
      parts: [
        part({ id: "p1", kind: "section", title: "Bokning" }),
        part({ id: "p2", kind: "capability", title: "Onlinebokning", capabilityId: "booking", hard: true }),
      ],
    };
    const proposals: PreparationAlinaProposal[] = [
      { id: "prop-1", baseRevision: 2, patch: { sketch: next } },
      { id: "prop-2", baseRevision: 2, patch: { suggestions: [{ id: "alina:@a/faq", text: "FAQ", by: "alina" }] } },
    ];
    const ctrl = controller({ proposals });
    render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={canned().transport} />);

    const list = screen.getByRole("list", { name: "Alinas förslag att ta ställning till" });
    expect(within(list).getByText("Ny sektion: Bokning")).toBeTruthy();
    expect(within(list).getByText(/Ny koppling: Onlinebokning \(kräver ett eget konto/)).toBeTruthy();
    expect(within(list).getByText("FAQ")).toBeTruthy();
    expect(ctrl.applyProposal).not.toHaveBeenCalled();

    fireEvent.click(within(list).getAllByRole("button", { name: "Tillämpa" })[0]);
    expect(ctrl.applyProposal).toHaveBeenCalledWith("prop-1");
    fireEvent.click(within(list).getAllByRole("button", { name: "Avfärda" })[1]);
    expect(ctrl.dismissProposal).toHaveBeenCalledWith("prop-2");
  });

  it("says on the card when the sketch would build another number of pages than chosen in Byggval", () => {
    const onePage: LibrarySketch = { ...createEmptySketch(), parts: [part({ id: "p1", kind: "section", title: "Välkommen" })] };
    const basis = { ...emptyPreparationBasis(), choices: { ...emptyPreparationBasis().choices, pageCount: 3 } };
    const ctrl = controller({ basis, proposals: [{ id: "prop-1", baseRevision: 2, patch: { sketch: onePage } }] });
    render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={canned().transport} />);
    const list = screen.getByRole("list", { name: "Alinas förslag att ta ställning till" });
    expect(within(list).getByText("Ny sida: Startsida (/)")).toBeTruthy();
    expect(within(list).getByText(
      "Med skissen blir första bygget 1 sida; i Byggval valde du 3 sidor. Skissen gäller före Byggval.",
    )).toBeTruthy();
  });

  it("says nothing about pages when they match, when Byggval is on «Auto», or without a sketch", () => {
    const threePages: LibrarySketch = {
      ...createEmptySketch(),
      routes: [{ path: "/", title: "Startsida" }, { path: "/om", title: "Om" }, { path: "/kontakt", title: "Kontakt" }],
    };
    expect(sketchPageCountNote(threePages, 3)).toBeNull();
    expect(sketchPageCountNote(createEmptySketch(), 0)).toBeNull();
    expect(sketchPageCountNote(null, 3)).toBeNull();
    // Over the first build's three pages: three are built.
    const five = { ...threePages, routes: [...threePages.routes, { path: "/a", title: "A" }, { path: "/b", title: "B" }] };
    expect(sketchPageCountNote(five, 3)).toBeNull();
    expect(sketchPageCountNote(five, 2)).toContain("3 sidor; i Byggval valde du 2 sidor");
  });

  it.each([
    ["an error event", [{ type: "error", message: "Alina kunde inte svara just nu." } as LibraryChatEvent]],
    ["a 503", new LibraryStreamError("Alina svarar inte just nu.", 503)],
    ["no network", new TypeError("Failed to fetch")],
    ["a stream cut short", [{ type: "answer", text: "Halv" } as LibraryChatEvent]],
  ])("says so when Alina does not answer (%s), and the column stays usable", async (_label, answer) => {
    const ctrl = controller();
    const { transport } = canned(answer, [{ type: "answer", text: "Nu går det." }, { type: "done", usage }]);
    render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    await ask("Hej?");
    expect(screen.getByRole("alert").textContent).toBe(ALINA_UNAVAILABLE_TEXT);
    await ask("Igen?");
    expect(screen.getByText("Nu går det.")).toBeTruthy();
  });

  it("shows the day cap's own words on 429", async () => {
    const { transport } = canned(new LibraryStreamError("Ni har ställt dagens frågor till Alina för det här projektet.", 429));
    render(<PrepAlinaColumn projectId="p1" controller={controller()} transport={transport} />);
    await ask("Hej?");
    expect(screen.getByRole("alert").textContent).toContain("dagens frågor");
  });

  it("continues the conversation with the ticket, and starts a new one once when the ticket no longer holds", async () => {
    const { transport, requests } = canned(
      [{ type: "session", session: "ticket-1" }, { type: "answer", text: "Ett" }, { type: "done", usage }],
      new LibraryStreamError("Starta ett nytt samtal.", 409),
      [{ type: "session", session: "ticket-2" }, { type: "answer", text: "Två" }, { type: "done", usage }],
    );
    render(<PrepAlinaColumn projectId="p1" controller={controller()} transport={transport} />);
    await ask("Första");
    await ask("Andra");
    expect(requests).toEqual([
      { question: "Första" },
      { question: "Andra", session: "ticket-1" },
      { question: "Andra" },
    ]);
    expect(screen.getByText("Två")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stops her answer when the confirmation locks the column, and her late cards reach nothing (PR #2259 F2)", async () => {
    const ctrl = controller();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let signal: AbortSignal | undefined;
    const transport: LibraryTransport = (_request, abort) => {
      signal = abort;
      return (async function* () {
        yield { type: "session", session: "t1" } as LibraryChatEvent;
        await gate;
        yield { type: "proposals", proposals: [card("@shadcn/booking", "Bokning")], baseRevision: 2 } as LibraryChatEvent;
        yield { type: "done", usage } as LibraryChatEvent;
      })();
    };
    const view = render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    await ask("Bokning?");
    expect(signal?.aborted).toBe(false);

    // «Bekräfta och bygg»: the panel locks the column.
    view.rerender(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} disabled />);
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      release();
      await gate;
    });
    expect(ctrl.submitAlinaChange).not.toHaveBeenCalled();
    expect(ctrl.proposeAlinaChange).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Frågan avbröts när underlaget bekräftades. Fråga igen om du vill.");
  });

  it("says another tab changed the basis when that is why her answer stopped (PR #2259 N1)", async () => {
    let signal: AbortSignal | undefined;
    const transport: LibraryTransport = (_request, abort) => {
      signal = abort;
      return (async function* () {
        yield { type: "session", session: "t1" } as LibraryChatEvent;
        // The stream ends when it is stopped, as the real transport does.
        await new Promise<void>((resolve) => abort?.addEventListener("abort", () => resolve()));
      })();
    };
    const ctrl = controller();
    const view = render(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} />);
    await ask("Bokning?");
    await act(async () => {
      view.rerender(<PrepAlinaColumn projectId="p1" controller={ctrl} transport={transport} disabled lockReason="stale" />);
    });
    expect(signal?.aborted).toBe(true);
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toMatch(/ändrades i en annan flik/);
    expect(status).not.toMatch(/bekräftades/);
  });

  it("asks nothing while the panel is locked", async () => {
    const { transport, requests } = canned();
    render(<PrepAlinaColumn projectId="p1" controller={controller()} transport={transport} disabled />);
    expect((screen.getByRole("button", { name: "Fråga Alina" }) as HTMLButtonElement).disabled).toBe(true);
    await ask("Hej?");
    expect(requests).toHaveLength(0);
  });
});

describe("PrepAlinaColumn helpers", () => {
  it("posts to the project's own route", () => {
    expect(preparationAlinaEndpoint("a b")).toBe("/api/projects/a%20b/preparation/alina");
  });

  it("keeps at most 30 suggestions, the newest last, without repeating a card", () => {
    const current = Array.from({ length: 30 }, (_, index) => ({ id: `alina:@r/c${index}`, text: `C${index}`, by: "alina" as const }));
    const merged = mergeCardSuggestions(current, [card("@r/c1", "C1"), card("@r/new", "Ny")]);
    expect(merged).toHaveLength(30);
    expect(merged.at(-1)).toEqual({ id: "alina:@r/new", text: "Ny", by: "alina" });
    expect(merged.filter((item) => item.id === "alina:@r/c1")).toHaveLength(1);
  });

  it("describes a removed part and a soft function", () => {
    const current: LibrarySketch = { ...createEmptySketch(), parts: [part({ id: "p1", kind: "section", title: "Galleri" })] };
    const next: LibrarySketch = {
      ...createEmptySketch(),
      parts: [part({ id: "p2", kind: "capability", title: "Kontaktformulär", capabilityId: "contact-form" })],
    };
    expect(describeSketchChange(current, next)).toEqual(["Ny funktion: Kontaktformulär", "Tar bort: Galleri"]);
    expect(describeSketchChange(current, null)).toEqual(["Tar bort skissen."]);
  });

  it("shows every change on a part already there that reaches the build: note, source, tokens, effects (PR #2259 F3)", () => {
    const hero = part({
      id: "p1", kind: "section", title: "Hero",
      effects: [{ id: "marquee", enabled: true, level: null, origin: "added" }],
    });
    const base = createEmptySketch("Frisören");
    const current: LibrarySketch = { ...base, parts: [hero] };
    const next: LibrarySketch = {
      ...base,
      tokens: { ...base.tokens, primary: "#112233" },
      parts: [{
        ...hero,
        note: "Visa priserna direkt",
        source: { registry: "@magicui", name: "marquee" },
        tokens: { radius: "lg" },
        effects: [{ id: "scroll-parallax", enabled: true, level: null, origin: "added" }],
      }],
    };
    expect(describeSketchChange(current, next)).toEqual([
      "Anteckning på Hero: «Visa priserna direkt»",
      "Ny källa för Hero: @magicui/marquee",
      "Ändrar utseendet på Hero: rundning lg",
      "Ny effekt på Hero: Parallax",
      "Tar bort effekten Rullande rad från Hero",
      "Ändrar sajtens utseende: huvudfärg #112233",
    ]);
    // A new part says what it carries to the build.
    expect(describeSketchChange(base, { ...base, parts: [{ ...hero, id: "p9", note: "Mörk bakgrund" }] })).toEqual([
      "Ny sektion: Hero",
      "Effekter på Hero: Rullande rad",
      "Anteckning på Hero: «Mörk bakgrund»",
    ]);
    // Only the order: said so, never an empty card.
    expect(describeSketchChange(current, current)).toEqual(["Ändrar ordningen på delar som redan finns på skissen."]);
  });

  it("says a changed plan part, which reaches the build instruction (PR #2259 N2)", () => {
    const base = createEmptySketch("Frisören");
    const services = part({ id: "p1", kind: "section", title: "Tjänster", slot: "tjanster" });
    const current: LibrarySketch = { ...base, parts: [services] };
    expect(describeSketchChange(current, { ...base, parts: [{ ...services, slot: "utbud" }] }))
      .toEqual(["Ändrar platsen i planen för Tjänster"]);
    expect(describeSketchChange(current, { ...base, parts: [{ ...services, slot: null }] }))
      .toEqual(["Tjänster hör inte längre till någon del av planen"]);
  });
});
