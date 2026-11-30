import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyFollowUp, createInitialVersion } from "../_lib/mock-data";
import { deliveryDraftKey, studioDraftKey, studioLoginDraftKey } from "../_lib/studio-order";
import { useAuthStore } from "@/lib/auth/auth-store";
import { readSketch, saveSketch } from "../_lib/studio-storage";
import { takeGuidedStart } from "@/lib/builder/guided-build-handoff";
import { DemoStart } from "./demo-start";
import { DemoWorkspace } from "./demo-workspace";
import { DemoSession, useDemoWorkspace } from "./demo-session";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// JSDOM verifierar vyernas montering och beteende, utan överlappande exit-animationer.
vi.mock("framer-motion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("framer-motion")>()),
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@/lib/hooks/use-media-query", () => ({
  LG_UP_MEDIA_QUERY: "(min-width: 1024px)",
  useMediaQuery: () => true,
}));

function SeedVersions() {
  const studio = useDemoWorkspace();
  return (
    <button
      onClick={() => {
        const first = createInitialVersion("Ett kafé som heter Kaffekoppen", "auto");
        const second = applyFollowUp(first, "Ny rubrik", null, 2);
        studio.set({
          versions: [first, second],
          activeVersionId: second.id,
          messages: [{ id: "seed", role: "user", text: "Ett kafé", target: null }],
        });
      }}
    >
      Starta testprojekt
    </button>
  );
}

afterEach(() => { sessionStorage.clear(); useAuthStore.setState({ user: null, isInitialized: false }); vi.restoreAllMocks(); });

function start() {
  const view = render(<DemoSession><SeedVersions /><DemoWorkspace /></DemoSession>);
  fireEvent.click(screen.getByRole("button", { name: "Starta testprojekt" }));
  return view;
}

describe("demons start och arbetsyta", () => {
  it("överlämnar det klickade kontovalet en gång och visar samma skiss för kvittots projekt", async () => {
    const idea = "En sajt som heter Bankkollen där besökare kan betygsätta banker.";
    saveSketch(studioDraftKey("owner"), createInitialVersion(idea, "auto"), "site");
    const requests: Array<{ prompt: string; guidedBuild: { choices: { dossierIds: string[] } } }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/auth/me") return Response.json({ success: true, authenticated: true, user: { id: "owner" } });
      if (url === "/api/prompts") {
        requests.push(JSON.parse(String(init?.body)));
        return Response.json({ success: true, projectId: "bank", promptId: "bestallning" });
      }
      return Response.json({ designs: [], dossierLabels: [], deferred: [], routes: ["/"] });
    });
    render(<DemoSession ownerId="owner"><DemoWorkspace /></DemoSession>);
    fireEvent.click(await screen.findByRole("button", { name: "Den som loggar in" }));
    const submit = screen.getByRole("button", { name: "Bygg sajten" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/demo\/builder\?/)));
    expect(requests).toHaveLength(1);
    expect(requests[0].prompt).toContain(idea);
    expect(requests[0].guidedBuild.choices.dossierIds).toContain("supabase-auth");
    expect(readSketch(deliveryDraftKey("bank", "owner"))?.version.sketchChoices?.access).toBe("account");
    expect(takeGuidedStart("bank", "bestallning")).toBe(true);
    expect(takeGuidedStart("bank", "bestallning")).toBe(false);
  });
  it("byter även den öppna arbetsytan när kontot ändras i samma flik", async () => {
    saveSketch(studioDraftKey("first"), createInitialVersion("En sajt som heter Bankkollen", "auto"), "site");
    const tab = render(<DemoSession ownerId="first"><DemoWorkspace /></DemoSession>);
    await screen.findByRole("heading", { name: "Bankkollen" });
    tab.rerender(<DemoSession ownerId="other"><DemoWorkspace /></DemoSession>);
    expect(screen.queryByRole("heading", { name: "Bankkollen" })).toBeNull();
    expect(readSketch(studioDraftKey("other"))).toBeNull();
    tab.rerender(<DemoSession><DemoWorkspace /></DemoSession>);
    expect(screen.queryByRole("heading", { name: "Bankkollen" })).toBeNull();
    expect(readSketch(studioDraftKey("first"))?.version.content.brand).toBe("Bankkollen");
  });
  it("återupptar den anonyma skissen efter en begärd inloggning", async () => {
    const draft = createInitialVersion("En sajt som heter Bankkollen", "auto");
    saveSketch(studioDraftKey(null), draft, "site");
    saveSketch(studioLoginDraftKey, draft, "site");
    render(<DemoSession ownerId="owner"><DemoWorkspace /></DemoSession>);
    await screen.findByRole("heading", { name: "Bankkollen" });
    expect(readSketch(studioDraftKey("owner"))?.version.content.brand).toBe("Bankkollen");
    expect(readSketch(studioDraftKey(null))).toBeNull();
    expect(readSketch(studioLoginDraftKey)).toBeNull();
  });
  it("beställer aldrig en tidigare ägares skiss när inloggningen har ändrats före byggklicket", async () => {
    saveSketch(studioDraftKey("first"), createInitialVersion("En sajt som heter Bankkollen", "auto"), "site");
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => url === "/api/auth/me"
      ? Response.json({ success: true, authenticated: true, user: { id: "other" } })
      : Response.json({ designs: [], routes: [], dossierLabels: [], deferred: [] }));
    render(<DemoSession ownerId="first"><DemoWorkspace /></DemoSession>);
    await screen.findByRole("heading", { name: "Bankkollen" });
    fireEvent.click(screen.getByRole("button", { name: "Bygg sajten" }));
    await waitFor(() => expect(useAuthStore.getState().user?.id).toBe("other"));
    expect(calls.mock.calls.some(([url]) => url === "/api/prompts")).toBe(false);
    expect(readSketch(studioDraftKey("other"))).toBeNull();
  });
  it("tar emot kundens egen idé när en tom arbetsyta öppnas direkt", () => {
    render(<DemoSession><DemoWorkspace /></DemoSession>);
    expect(screen.getByRole("region", { name: "Förhandsvisning" })).toBeTruthy();
    expect(screen.getByText("Din skiss börjar här")).toBeTruthy();
    expect(screen.getByText("Vad vill du att besökaren ska kunna göra på din sajt?")).toBeTruthy();
    expect(screen.queryByText("Vad ska vi bygga idag?")).toBeNull();
    fireEvent.click(screen.getByTitle("Till demostarten"));
    expect(router.push).toHaveBeenCalledWith("/demo");
  });

  it("tar med förstaprompten till den egna arbetsytan och börjar på version 1", async () => {
    const view = render(<DemoSession><DemoStart /></DemoSession>);
    expect(screen.getByRole("link", { name: "Öppna byggaren" }).getAttribute("href")).toBe("/demo/builder");
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Kommandon" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Frisör/ }));
    const input = view.container.querySelector<HTMLTextAreaElement>("#lab-launch-prompt")!;
    expect(input.value).toContain("Studio Lugn");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(router.push).toHaveBeenCalledWith("/demo/builder");
    view.rerender(<DemoSession><DemoWorkspace /></DemoSession>);
    expect(screen.getByTitle("Byt namn").textContent).toBe("Studio Lugn");
    expect(screen.queryByText(/Här är exempelsajten Kaffekoppen/)).toBeNull();
    expect(screen.getByRole("button", { name: "Avbryt bygget" })).toBeTruthy();
  });
  it("behåller samma chattutkast mellan panel, kub och fokus och tömmer det efter skickat", async () => {
    start();
    fireEvent.change(screen.getByRole("textbox", { name: "Beskriv en ändring" }), {
      target: { value: "Lägg till dagens meny" },
    });

    for (const mode of ["Kub", "Fokus", "Panel"]) {
      fireEvent.click(screen.getByRole("radio", { name: mode }));
      await waitFor(() => {
        const inputs = screen.getAllByRole<HTMLTextAreaElement>("textbox", {
          name: "Beskriv en ändring",
        });
        expect(inputs).toHaveLength(1);
        expect(inputs[0].value).toBe("Lägg till dagens meny");
      });
    }

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Beskriv en ändring" }), {
      key: "Enter",
    });
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Beskriv en ändring" }).value,
    ).toBe("");
    expect(screen.getByText("Lägg till dagens meny")).toBeTruthy();
  });

  it("återför fokus till sektionen när Esc stänger redigeraren och avslutar inspektion först vid nästa Esc", async () => {
    start();
    fireEvent.keyDown(window, { key: "e" });
    const section = screen.getByRole("button", { name: "Ändra startbild" });
    act(() => section.focus());
    fireEvent.keyDown(section, { key: "Enter" });
    const input = await screen.findByRole("textbox", { name: "Ändring för Startbild" });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Ändring för Startbild" })).toBeNull();
    expect(document.activeElement).toBe(section);
    expect(screen.getByRole("button", { name: "Ändra startbild" })).toBe(section);
    fireEvent.keyDown(section, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Ändra startbild" })).toBeNull();
  });

  it("förankrar jämförelselinjen i enhetsramen och använder bildytans bredd", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(370);
    start();
    fireEvent.keyDown(window, { key: "3" });
    fireEvent.click(screen.getByRole("button", { name: "Jämför" }));
    const slider = screen.getByRole("slider", { name: "Jämför versioner" });
    const track = slider.parentElement!;
    const deviceFrame = track.parentElement!;
    expect(track.style.width).toBe("370px");
    expect(deviceFrame.contains(document.querySelector("[data-theme-key]"))).toBe(true);
    expect(deviceFrame.className).toContain("border-[10px]");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider.getAttribute("aria-valuenow")).toBe("54");
    expect(deviceFrame.style.getPropertyValue("--lab-split")).toBe("54%");
    expect(document.documentElement.style.getPropertyValue("--lab-split")).toBe("");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(deviceFrame.style.getPropertyValue("--lab-split")).toBe(""));
  });
});
