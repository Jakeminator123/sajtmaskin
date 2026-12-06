import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
import { InitCanvas } from "./init-canvas";
import type { PageSketch } from "./plan-detail";
import { stages, type StageId } from "./stages";

vi.mock("./plan-detail", () => ({
  PlanDetail: ({
    id,
    onChoice,
    sketch,
    onSketch,
  }: {
    id: StageId;
    onChoice: (scaffoldId: string, variantId: string) => void;
    sketch: PageSketch;
    onSketch: (key: string, change: PageSketch[string]) => void;
  }) => {
    if (id === "variant") {
      return <button onClick={() => onChoice("", "vald-variant")}>Prova varianten</button>;
    }
    if (id === "scaffold") {
      return <button onClick={() => onChoice("landing-page", "varm")}>Använd i provet</button>;
    }
    if (id === "pages") {
      return (
        <label>
          Rubrik i skissen
          <input
            value={sketch["/#0"]?.heading ?? ""}
            onChange={(event) => onSketch("/#0", { heading: event.target.value })}
          />
        </label>
      );
    }
    return null;
  },
}));

type PlanRequest = {
  prompt: string;
  brief: object | null;
  scaffoldId?: string;
  variantId?: string;
};
const fetchPlan = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function planRequest(init: RequestInit): PlanRequest {
  return JSON.parse(String(init.body));
}

function planResponse(input: PlanRequest) {
  return Response.json({
    prompt: input.prompt,
    brief: input.brief,
    hint: {},
    routes: { routes: [{ path: "/" }] },
    dossiers: { selected: [], deferred: [] },
    buildSpec: {},
  });
}

function openCanvas(liveAlina = false) {
  render(<InitCanvas liveAlina={liveAlina} />);
}

function editPrompt(prompt: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Din prompt" }), {
    target: { value: prompt },
  });
}

function chooseStep(id: StageId) {
  const map = screen.getByRole("navigation", { name: "Genereringens nodträd" });
  fireEvent.click(within(map).getByText(stages[id].title));
}

function activeStep() {
  return screen.getByRole("button", { current: "step" });
}

function jsonButton() {
  return screen.getByRole("button", { name: "JSON" }) as HTMLButtonElement;
}

async function start() {
  fireEvent.click(screen.getByRole("button", { name: "Starta genomgång" }));
  await screen.findByRole("button", { current: "step", name: /Förmatchning/ });
}

describe("init-canvasens plan och utkast", () => {
  beforeEach(() => {
    fetchPlan.mockReset();
    fetchPlan.mockImplementation(async (_url, init) => planResponse(planRequest(init)));
    vi.stubGlobal("fetch", fetchPlan);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([["scaffold", "portfolio", "scaffoldId"], ["dossiers", "resend-contact-form", "dossierIds"], ["variant", "vald-variant", "variantId"]] as const)(
    "applies optional %s advice through the existing plan controls only on click", async (stage, id, field) => {
      fetchPlan.mockImplementation(async (url, init) => url.includes("/alina/advice") ? Response.json({ choices: [
        { id, label: "Katalogval", title: "För din ateljé", reason: "Beställningen nämner konst.", effect: "Bilderna syns först.", status: "Lokal plan" },
      ] }) : planResponse(planRequest(init)));
      openCanvas(true);
      await start();
      chooseStep(stage);
      const count = () => fetchPlan.mock.calls.filter(([url]) => url.endsWith("/plan")).length;
      const before = count();
      fireEvent.click(screen.getByRole("button", { name: /Fråga Alina/ }));
      const apply = await screen.findByRole("button", { name: "Prova i sidplanen" });
      expect(count()).toBe(before);
      fireEvent.click(apply);
      expect(JSON.parse(String(fetchPlan.mock.calls.at(-1)?.[1].body))[field]).toEqual(field === "dossierIds" ? [id] : id);
      await screen.findByRole("button", { current: "step", name: new RegExp(stages[stage].title) });
    }
  );

  it("discards a late reply after the customer navigates to another decision", async () => {
    let answer!: (r: Response) => void;
    fetchPlan.mockImplementation(async (url, init) => url.includes("/alina/advice")
      ? new Promise<Response>(resolve => { answer = resolve; }) : planResponse(planRequest(init)));
    openCanvas(true);
    await start();
    chooseStep("scaffold");
    fireEvent.click(screen.getByRole("button", { name: /Fråga Alina/ }));
    chooseStep("variant");
    await act(async () => answer(Response.json({ choices: [{ id: "old", title: "Föråldrat råd" }] })));
    expect(screen.queryByText("Föråldrat råd")).toBeNull();
    expect(screen.queryByRole("button", { name: "Prova i sidplanen" })).toBeNull();
  });

  it("döljer gammal plan, visar API-fel och räknar om via nästa steg vid återförsök", async () => {
    openCanvas();
    editPrompt("Prompt A");
    await start();
    chooseStep("prompt");
    editPrompt("Prompt B");
    chooseStep("variant");
    expect(jsonButton().disabled).toBe(true);
    expect(screen.getByText(/Beställningen har ändrats/)).toBeTruthy();

    chooseStep("prompt");
    fetchPlan.mockResolvedValueOnce(Response.json({ error: "Prova igen" }, { status: 400 }));
    const next = screen.getByRole("button", { name: "Nästa steg" });
    fireEvent.click(next);
    expect((await screen.findByRole("alert")).textContent).toContain("Prova igen");
    expect(jsonButton().disabled).toBe(true);

    fireEvent.click(next);
    await screen.findByRole("button", { current: "step", name: /Förmatchning/ });
    expect(planRequest(fetchPlan.mock.lastCall![1]).prompt).toBe("Prompt B");
    fireEvent.click(jsonButton());
    expect(screen.getByText(/"prompt": "Prompt B"/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("behåller skiss och explicit variant vid omräkning av samma brief under Auto scaffold", async () => {
    openCanvas();
    editPrompt("Testprompt");
    await start();

    chooseStep("variant");
    fireEvent.click(screen.getByRole("button", { name: "Prova varianten" }));
    await screen.findByText("Provplan beräknad");
    chooseStep("pages");
    const sketch = screen.getByRole("textbox", { name: "Rubrik i skissen" });
    fireEvent.change(sketch, { target: { value: "Min rubrik" } });

    chooseStep("brief");
    fireEvent.click(screen.getByText("Läs in Deep Brief från Network"));
    fireEvent.click(screen.getByRole("button", { name: "Räkna om med briefen" }));
    await screen.findByText("Provplan beräknad");
    expect(planRequest(fetchPlan.mock.lastCall![1])).toMatchObject({
      scaffoldId: "",
      variantId: "vald-variant",
    });
    chooseStep("pages");
    expect(
      (screen.getByRole("textbox", { name: "Rubrik i skissen" }) as HTMLInputElement).value,
    ).toBe("Min rubrik");
  });

  it("tillämpar ett katalogval före första körningen tillsammans med aktuell prompt och brief", async () => {
    openCanvas();
    editPrompt("Skapa en ateljé");
    fireEvent.click(screen.getByText("Läs in Deep Brief från Network"));
    const brief = { projectTitle: "Ateljé" };
    fireEvent.change(screen.getByRole("textbox", { name: /^JSON från/ }), {
      target: { value: JSON.stringify({ meta: { brief } }) },
    });
    chooseStep("scaffold");
    fireEvent.click(screen.getByRole("button", { name: "Använd i provet" }));
    await screen.findByRole("button", { current: "step", name: /Variant/ });

    expect(fetchPlan).toHaveBeenCalledTimes(1);
    expect(planRequest(fetchPlan.mock.lastCall![1])).toMatchObject({
      prompt: "Skapa en ateljé",
      brief,
      scaffoldId: "landing-page",
      variantId: "varm",
    });
  });

  it("behåller en vald kartnod när en tidigare beräkning blir klar", async () => {
    const pending = Promise.withResolvers<Response>();
    fetchPlan.mockReturnValueOnce(pending.promise);
    openCanvas();
    fireEvent.click(screen.getByRole("button", { name: "Starta genomgång" }));
    chooseStep("variant");

    await act(async () => pending.resolve(planResponse(planRequest(fetchPlan.mock.lastCall![1]))));

    expect(activeStep().textContent).toContain(stages.variant.title);
    expect(jsonButton().disabled).toBe(false);
  });

  it("avbryter en inaktuell beräkning när utkastet redigeras", async () => {
    const pending = Promise.withResolvers<Response>();
    fetchPlan.mockReturnValueOnce(pending.promise);
    openCanvas();
    fireEvent.click(screen.getByRole("button", { name: "Starta genomgång" }));
    const oldRequest = fetchPlan.mock.lastCall![1];
    editPrompt("En ny beställning");

    expect(oldRequest.signal?.aborted).toBe(true);
    await start();
    await act(async () => pending.resolve(planResponse(planRequest(oldRequest))));

    fireEvent.click(jsonButton());
    expect(screen.getByText(/"prompt": "En ny beställning"/)).toBeTruthy();
  });
});
