import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useDragControls } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoAlinaCall } from "./demo-alina-call";
import { createExampleWorkspace, studioReducer, useStudio } from "../_lib/use-studio";
import { demoCallOrder } from "../_lib/alina-call";
import { applyFollowUp } from "../_lib/mock-data";

let transcribe: ((value: string) => void) | undefined;
vi.mock("@/components/forms/voice-recorder", () => ({ VoiceRecorder: ({ onTranscript }: { onTranscript: (text: string) => void }) =>
  <button onClick={() => { transcribe = onTranscript; }}>Spela in</button> }));
vi.mock("@/components/avatar/alina-stage", () => ({ AlinaStage: ({ reply, waitingForModel, expression }: { reply: { text: string } | null; waitingForModel?: boolean; expression?: string }) =>
  <div data-testid="video" data-wait={Boolean(waitingForModel)} data-expression={expression}>{reply?.text}</div> }));

function Scenario() {
  const studio = useStudio();
  const seed = studio.set;
  useEffect(() => { seed(createExampleWorkspace()); }, [seed]);
  const { state } = studio;
  const controls = useDragControls();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  return <div ref={box}>
    <button onClick={() => studio.set({ composerMode: "ask" })}>Fråga</button>
    <button onClick={() => studio.set({ activeVersionId: null })}>Byt version</button>
    <button onClick={() => studio.submit("Bygg den")}>Bekräfta i panelen</button>
    <output data-testid="build">{state.pending?.version.prompt}</output>
    <output data-testid="queue">{state.queue.length}</output>
    <output data-testid="log">{state.messages.filter((m) => m.role === "assistant").map((m) => m.text).join(" ")}</output>
    {open && <DemoAlinaCall studio={studio} constraintsRef={box} dragControls={controls} onClose={() => setOpen(false)} />}
  </div>;
}
function send(text: string) {
  fireEvent.change(screen.getByLabelText("Skriv till Alina"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Skicka till Alina" }));
}
function answer(text: string, proposal: string | null = null) {
  return Response.json({ answer: text, proposal });
}
afterEach(() => { transcribe = undefined; vi.restoreAllMocks(); });

describe("Alina i demobygget", () => {
  it("lets the customer request a small change in the current project and explicitly build it", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer("Prova kortare starttext.", "Korta starttexten."));
    render(<Scenario />);
    fireEvent.click(screen.getByRole("button", { name: "Föreslå en liten ändring" }));
    const apply = await screen.findByRole("button", { name: "Bygg förslaget" });
    const sent = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(sent.workspace.version).toBe(1);
    expect(sent.workspace.order).toBeTruthy();
    expect(screen.getByTestId("build").textContent).toBe("");
    fireEvent.click(apply);
    expect(screen.getByTestId("build").textContent).toMatch(/Korta starttexten/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("visar ett beställt uttryck på rätt tur och låter OpenClaw svara utan att skapa en version", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    fetcher.mockResolvedValueOnce(answer("Javisst.")).mockResolvedValueOnce(answer("Jag lyssnar."));
    render(<Scenario />);
    send("Alina, se glad ut.");
    await waitFor(() => expect(screen.getByTestId("video").textContent).toBe("Javisst."));
    expect(screen.getByTestId("video").getAttribute("data-expression")).toBe("glad");
    send("Jag är arg.");
    await waitFor(() => expect(screen.getByTestId("video").textContent).toBe("Jag lyssnar."));
    expect(screen.getByTestId("video").hasAttribute("data-expression")).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("build").textContent).toBe("");
  });
  it("skiljer accept från en framtida beställning i både samtalet och panelen, även efter versionsbyte", () => {
    const base = createExampleWorkspace();
    const first = base.versions[0];
    const second = applyFollowUp(first, "Byt färg till grönt", null, 2);
    const proposal = { instruction: "Lägg till bokning.", versionId: second.id, pendingSince: null };
    const state = studioReducer({ ...base, versions: [first, second], activeVersionId: second.id }, {
      type: "callReply", question: "Vad föreslår du?", answer: "En bokningssektion.", proposal,
    });
    const switched = studioReducer(state, { type: "selectVersion", id: first.id });
    for (const text of ["Ja, kör på!", "Kör igång med ditt förslag", "Bygg förslaget", "Bygg gärna förslaget", "Bygg förslaget med en grön knapp", "Kan du bygga förslaget med en grön knapp", "Gör det", "Bygg den"]) {
      const submit = { type: "submit", prompt: text, at: 1, target: null } as const;
      expect(demoCallOrder(state, text)?.instruction).toBe(proposal.instruction + "\n" + text);
      expect(studioReducer(state, submit).pending?.version.prompt).toBe(proposal.instruction + "\n" + text);
      expect(demoCallOrder(switched, text)?.clarify).toBe(true);
      const clarified = studioReducer(switched, submit);
      expect(clarified.pending).toBeNull();
      expect(studioReducer(clarified, submit).pending).toBeNull();
    }
    for (const text of [
      "Kör på om det ser bra ut", "Kör på i morgon", "Kör på?", "Kolla https://example.com och säg om jag bör bygga en ny sida",
      "Bygg sidan om företaget godkänner ändringen", "Byt ut sektionen om priserna stiger",
      "Byt rubriken först på fredag", "Bygg en knapp om layouten hinner bli klar", "Bygg den i morgon",
      "Gör det när vi är överens", "Bygg förslaget när vi är överens", "Bygg den om jag bekräftar",
      "Bygg det när jag säger till", "Ändra färgen till röd när jag säger till", "Lägg till en sektion eller borde jag vänta?",
    ]) {
      expect(demoCallOrder(state, text)).toBeNull();
      const submit = { type: "submit", prompt: text, at: 1, target: null } as const;
      const discussed = studioReducer(state, submit);
      expect(discussed.pending).toBeNull();
      expect(studioReducer(discussed, submit).pending).toBeNull();
    }
    for (const text of ["Bygg den nya menyn", "Skapa det nya kontaktformuläret", "Byt rubriken till ”Vi ses senare”", "Lägg till en sektion om när vi öppnar"]) {
      expect(demoCallOrder(state, text)?.instruction).toBe(text);
      expect(studioReducer(state, { type: "submit", prompt: text, at: 1, target: null }).pending?.version.prompt).toBe(text);
    }
  });
  it.each(["samtalet", "panelen"])("kräver en mänsklig byggorder i %s och bygger det diskuterade förslaget", async (surface) => {
    const fetcher = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(answer("Jo tack!"))
      .mockResolvedValueOnce(answer("Vi kan lägga till bokning.", "Lägg till en bokningssektion."));
    render(<Scenario />);
    send("Hur är läget?");
    await waitFor(() => expect(screen.getByTestId("video").textContent).toBe("Jo tack!"));
    expect(screen.getByTestId("build").textContent).toBe("");
    send("Hur skulle en bokningssektion kunna se ut?");
    await screen.findByRole("button", { name: "Bygg förslaget" });
    expect(screen.getByTestId("build").textContent).toBe("");
    expect(screen.getByTestId("log").textContent).toContain("Vi kan lägga till bokning.");
    const second = JSON.parse(String(fetcher.mock.calls[1][1]?.body));
    expect(second.workspace.project).toBe("Kaffekoppen");
    expect(second.workspace.content.offers).toContainEqual({ name: "Cortado", price: "42 kr" });
    expect(second.workspace.content.booking).toBe(false);
    expect(second.messages).toContainEqual({ role: "assistant", content: "Jo tack!" });
    if (surface === "samtalet") send("Bygg den");
    else fireEvent.click(screen.getByRole("button", { name: "Bekräfta i panelen" }));
    expect(screen.getByTestId("build").textContent).toContain("Lägg till en bokningssektion.");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/demo/alina/chat", "/api/demo/alina/chat"]);
  });
  it("bygger och köar uttryckliga ändringar i simulatorn", () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    render(<Scenario />);
    send("Lägg till en bokningssektion");
    expect(screen.getByTestId("build").textContent).toContain("bokningssektion");
    send("Byt rubriken till Välkommen");
    expect(screen.getByTestId("queue").textContent).toBe("1");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("respekterar Fråga när transkriptet anländer efter ett lägesbyte", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(answer("Det kan vi diskutera."));
    render(<Scenario />);
    fireEvent.click(screen.getByRole("button", { name: "Spela in" }));
    fireEvent.click(screen.getByRole("button", { name: "Fråga" }));
    await act(async () => transcribe?.("Byt rubriken till Välkommen"));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("build").textContent).toBe("");
  });
  it("ber om förtydligande när förslaget hör till en annan version", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(answer("Vi kan ändra färgen.", "Byt färg till grönt."));
    render(<Scenario />);
    send("Vad tycker du om färgen?");
    await screen.findByRole("button", { name: "Bygg förslaget" });
    fireEvent.click(screen.getByRole("button", { name: "Byt version" }));
    expect(screen.queryByRole("button", { name: "Bygg förslaget" })).toBeNull();
    send("Bygg den");
    expect(screen.getByTestId("video").textContent).toMatch(/Vilken ändring/);
    expect(screen.getByTestId("build").textContent).toBe("");
  });
  it("reserverar väntrepliken för granskning och läser en kort talversion medan hela svaret sparas", async () => {
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<Scenario />);
    send("Vad är 2+2?");
    expect(screen.getByTestId("video").getAttribute("data-wait")).toBe("false");
    await act(async () => finish(answer("Det blir 4.")));
    send("Granska hela projektet.");
    expect(screen.getByTestId("video").getAttribute("data-wait")).toBe("true");
    const full = "Vi har en meny. Priserna syns. Tiderna saknas. Öppna på fredag.";
    await act(async () => finish(Response.json({answer: full, spoken: "Visa öppettiderna inför fredagen.", proposal: null})));
    expect(screen.getByTestId("log").textContent).toContain(full);
    expect(screen.getByTestId("video").textContent).toBe("Jag sammanfattar. Visa öppettiderna inför fredagen. Hela svaret finns i chatten.");
    fireEvent.click(screen.getByRole("button", {name: "Läs hela svaret"}));
    expect(within(screen.getByRole("region", {name: "Samtal med Alina"})).getByRole("status").textContent).toBe(full);
  });
  it("bevarar ett sent transkript i utkastet när en skriven fråga väntar och användaren har börjat skriva igen", async () => {
    let finish!: (response: Response) => void;
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<Scenario />);
    fireEvent.click(screen.getByRole("button", { name: "Spela in" }));
    send("Hur är läget?");
    const input = screen.getByLabelText("Skriv till Alina") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Min idé." } });
    await act(async () => transcribe?.("Lägg till bokning."));
    await act(async () => finish(answer("Det är fint.")));
    expect(input.value).toBe("Min idé. Lägg till bokning.");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("build").textContent).toBe("");
  });
  it("tystar ett sent svar efter stängning och bevarar ett nytt utkast vid fel", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Tillfälligt"));
    render(<Scenario />);
    send("Hur är läget?");
    await screen.findByText(/Samtalet kunde inte slutföras/);
    expect((screen.getByLabelText("Skriv till Alina") as HTMLInputElement).value).toBe("Hur är läget?");
    let finish!: (response: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    send("Hur är läget?");
    const signal = fetcher.mock.calls[1][1]?.signal;
    fireEvent.click(screen.getByRole("button", { name: "Avsluta samtalet" }));
    expect(signal?.aborted).toBe(true);
    await act(async () => finish(answer("Ett sent svar.", "Byt rubrik.")));
    expect(screen.getByTestId("log").textContent).not.toContain("Ett sent svar.");
  });
});
