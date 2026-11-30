import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_BUILD_STEPS, applyFollowUp, createInitialVersion } from "../_lib/mock-data";
import { DemoStart } from "./demo-start";
import { DemoWorkspace } from "./demo-workspace";
import { DemoSession, useDemoWorkspace } from "./demo-session";
import * as mediaQuery from "@/lib/hooks/use-media-query";
import * as handoff from "@/lib/builder/guided-build-handoff";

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

afterEach(() => vi.restoreAllMocks());

function start() {
  const view = render(<DemoSession><SeedVersions /><DemoWorkspace /></DemoSession>);
  fireEvent.click(screen.getByRole("button", { name: "Starta testprojekt" }));
  return view;
}

const uploadedUrl = "https://demo.public.blob.vercel-storage.com/kundfilm.mp4";
function openAppearance() {
  const steps = within(screen.getByRole("navigation", { name: "Val i skissen" }));
  fireEvent.click(steps.getByRole("button", { name: "Utseende" }));
}
function pickVideo(file = new File(["film"], "min-film.mp4", { type: "video/mp4" })) {
  fireEvent.change(screen.getByLabelText(/Ladda upp till ditt mediebibliotek/), { target: { files: [file] } });
}
function deferredUpload() {
  let finish!: (response: Response) => void;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementationOnce(
    () => new Promise<Response>((resolve) => { finish = resolve; }),
  );
  return { fetch, complete: () => act(async () => finish(Response.json({ media: { url: uploadedUrl } }))) };
}
function buildButton() {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Bygg kundsajten" });
}

describe("egen video i den guidade arbetsytan", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  function renderGuide(children?: ReactNode) {
    window.history.replaceState(null, "", "/demo/builder?guide=rosa");
    const build = vi.spyOn(handoff, "startGuidedBuild").mockResolvedValue("/builder?promptId=test");
    render(<DemoSession>{children}<DemoWorkspace guided /></DemoSession>);
    openAppearance();
    return build;
  }

  it("väntar även efter stegbyte och stängd mobilchatt och beställer filmen på kundens senaste plats", async () => {
    vi.spyOn(mediaQuery, "useMediaQuery").mockReturnValue(false);
    const build = renderGuide();
    const upload = deferredUpload();
    pickVideo();
    expect(upload.fetch).toHaveBeenCalledWith("/api/media/upload", expect.objectContaining({ method: "POST", body: expect.any(FormData) }));
    expect(buildButton().disabled).toBe(true);
    fireEvent.click(buildButton());
    expect(build).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Tillbaka" }));
    openAppearance();
    const sheet = screen.getByRole("button", { name: /visa eller dölj valen/ });
    fireEvent.click(sheet);
    expect(screen.queryByRole("region", { name: "Rosa guidning" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Flytta bild/ }));
    fireEvent.click(sheet);
    expect(buildButton().disabled).toBe(true);
    await upload.complete();
    expect(screen.getByLabelText("Startsidans video").getAttribute("src")).toBe(uploadedUrl);
    fireEvent.click(buildButton());
    expect(build).toHaveBeenCalledWith(expect.objectContaining({
      choices: expect.objectContaining({ hero: { kind: "video", placement: "after-title", url: uploadedUrl } }),
    }));
  });

  it("låter kunden försöka igen eller behålla föregående video och placering efter ett fel", async () => {
    const build = renderGuide();
    fireEvent.change(screen.getByLabelText("Videolänk"), { target: { value: uploadedUrl } });
    fireEvent.click(screen.getByRole("button", { name: "Visa min video" }));
    fireEvent.click(screen.getByRole("button", { name: /Flytta video/ }));
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(Response.json({ error: "Försök igen" }, { status: 503 })));
    const file = new File(["film"], "ersattning.mp4", { type: "video/mp4" });
    pickVideo(file);
    await screen.findByText("Försök igen");
    expect(buildButton().disabled).toBe(true);
    pickVideo(file);
    await screen.findByText("Försök igen");
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Behåll videon som visas" }));
    fireEvent.click(buildButton());
    expect(build).toHaveBeenCalledWith(expect.objectContaining({
      choices: expect.objectContaining({ hero: { kind: "video", placement: "after-title", url: uploadedUrl } }),
    }));
  });

  it("avbryter uppladdningen vid ny skiss och ignorerar ett sent svar från föregående skiss", async () => {
    function NextSketch() {
      const { sketchProject } = useDemoWorkspace();
      return <button onClick={() => sketchProject("En ny frisörsalong")}>Byt kundskiss</button>;
    }
    const build = renderGuide(<NextSketch />);
    const upload = deferredUpload();
    pickVideo();
    const signal = upload.fetch.mock.calls[0][1]?.signal;
    fireEvent.click(screen.getByRole("button", { name: "Byt kundskiss" }));
    expect(signal?.aborted).toBe(true);
    openAppearance();
    await upload.complete();
    expect(screen.queryByLabelText("Startsidans video")).toBeNull();
    fireEvent.click(buildButton());
    expect(build).toHaveBeenCalledWith(expect.objectContaining({
      prompt: "En ny frisörsalong", choices: expect.objectContaining({ hero: expect.objectContaining({ kind: "image" }) }),
    }));
  });
});

describe("demons start och arbetsyta", () => {
  it("visar ett färdigt exempel när arbetsytan öppnas direkt", () => {
    render(<DemoSession><DemoWorkspace /></DemoSession>);
    expect(screen.getByRole("region", { name: "Förhandsvisning" })).toBeTruthy();
    expect(screen.getByText(/Här är exempelsajten Kaffekoppen/)).toBeTruthy();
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
  it("kan gå från en paus via de rosa valen och tillbaka till samma exempelbygge", () => {
    vi.useFakeTimers();
    try {
      const view = render(<DemoSession><DemoStart /></DemoSession>);
      fireEvent.click(screen.getByRole("button", { name: /^Frisör/ }));
      const input = screen.getByRole<HTMLTextAreaElement>("textbox");
      const prompt = input.value;
      fireEvent.keyDown(input, { key: "Enter" });
      view.rerender(<DemoSession><DemoWorkspace key="demo" /></DemoSession>);
      act(() => vi.advanceTimersByTime(FIRST_BUILD_STEPS[0].ms));
      expect(screen.getByRole("link", { name: "Bygg steg för steg" }).getAttribute("href")).toBe("/demo/builder?guide=rosa");
      expect(screen.getByRole("button", { name: "Fortsätt till design" })).toBeTruthy();

      view.rerender(<DemoSession><DemoWorkspace key="guide" guided /></DemoSession>);
      expect(screen.getByRole("heading", { name: "Hur ska besökaren hitta runt?" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Fortsätt till design" })).toBeNull();
      expect(screen.getByText(prompt)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Tillbaka till demon" }).getAttribute("href")).toBe("/demo/builder");

      view.rerender(<DemoSession><DemoWorkspace key="demo" /></DemoSession>);
      expect(screen.getByRole("button", { name: "Fortsätt till design" })).toBeTruthy();
      expect(screen.getByTitle("Byt namn").textContent).toBe("Studio Lugn");
    } finally {
      vi.useRealTimers();
    }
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
