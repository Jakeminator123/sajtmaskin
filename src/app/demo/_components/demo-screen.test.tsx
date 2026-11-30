import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_BUILD_STEPS, applyFollowUp, createInitialVersion } from "../_lib/mock-data";
import { DemoStart } from "./demo-start";
import { DemoWorkspace } from "./demo-workspace";
import { DemoSession, useDemoWorkspace } from "./demo-session";
import * as mediaQuery from "@/lib/hooks/use-media-query";
import * as handoff from "@/lib/builder/guided-build-handoff";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({
  default: ({ href, children, onNavigate, prefetch: _prefetch, scroll: _scroll, ...props }: ComponentProps<"a"> & {
    onNavigate?: () => void; prefetch?: boolean; scroll?: boolean;
  }) => <a {...props} href={href} onClick={(event) => { event.preventDefault(); onNavigate?.(); }}>{children}</a>,
}));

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

const textBooking = "En textsida utan bilder eller galleri. Besökaren ska boka en tid.";
describe("startvalet följer den rosa beställningen", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it.each(["direkt", "paus"])("tar med App, bokning och enbart text via %s och efter omladdning", async (path) => {
    window.history.replaceState(null, "", "/demo");
    const build = vi.spyOn(handoff, "startGuidedBuild").mockResolvedValue("/builder?promptId=test");
    const view = render(<DemoSession><DemoStart /></DemoSession>);
    fireEvent.click(screen.getByRole("radio", { name: "App" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: textBooking } });
    if (path === "direkt") fireEvent.click(screen.getByRole("link", { name: "Bygg steg för steg" }));
    else {
      vi.useFakeTimers();
      try {
        fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
        view.rerender(<DemoSession><DemoWorkspace /></DemoSession>);
        act(() => { vi.advanceTimersByTime(FIRST_BUILD_STEPS[0].ms); });
        fireEvent.click(screen.getByRole("link", { name: "Bygg steg för steg" }));
      } finally { vi.useRealTimers(); }
    }
    view.rerender(<DemoSession><DemoWorkspace guided /></DemoSession>);
    expect(screen.getByRole("button", { name: /En appvy med en arbetsyta/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: /Tre sidor med meny/ })).toBeNull();
    view.unmount();
    render(<DemoSession><DemoWorkspace guided /></DemoSession>);
    const preview = within(screen.getByRole("region", { name: "Förhandsvisning" }));
    expect(preview.getByRole("button", { name: "Boka en tid" })).toBeTruthy();
    expect(preview.queryByRole("region", { name: "Bläddra bland bilder" })).toBeNull();
    expect(preview.queryByRole("img")).toBeNull();
    expect(preview.queryByLabelText("Startsidans video")).toBeNull();
    openAppearance();
    const summary = within(screen.getByRole("region", { name: "Din beställning" }));
    expect(summary.getByText("Enbart text")).toBeTruthy();
    expect(summary.getByText("Låt byggaren välja stil")).toBeTruthy();
    fireEvent.click(buildButton());
    expect(build).toHaveBeenCalledOnce();
    const [order] = build.mock.calls[0];
    expect(order).toMatchObject({
      prompt: textBooking, dossierIds: ["calcom-booking"],
      choices: { buildTarget: "app", siteType: "appshell", hero: { kind: "none" }, primaryDossierId: "calcom-booking",
        excludedDossierIds: ["gallery-lightbox"], style: "auto", tone: "auto" },
    });
    expect(order.variantId).toBeUndefined();
  });

  it("bevarar uttrycklig hemsida, bildgalleri och kundens egna stilval", () => {
    const build = vi.spyOn(handoff, "startGuidedBuild").mockResolvedValue("/builder?promptId=test");
    const view = render(<DemoSession><DemoStart /></DemoSession>);
    fireEvent.click(screen.getByRole("radio", { name: "Hemsida" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "En hemsida med galleri och bilder, utan bokning." } });
    fireEvent.click(screen.getByRole("link", { name: "Bygg steg för steg" }));
    view.rerender(<DemoSession><DemoWorkspace guided /></DemoSession>);
    expect(screen.getByRole("img", { name: "Miljöbild för startsidan" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Boka en tid" })).toBeNull();
    const nav = within(screen.getByRole("navigation", { name: "Val i skissen" }));
    fireEvent.click(nav.getByRole("button", { name: "Besökarfunktion" }));
    fireEvent.click(screen.getByRole("button", { name: /Ingen av dessa funktioner/ }));
    expect(screen.queryByRole("region", { name: "Bläddra bland bilder" })).toBeNull();
    fireEvent.click(within(screen.getByRole("group", { name: "Besökarfunktion" })).getByRole("button", { name: /Bläddra bland bilder/ }));
    expect(screen.getByRole("region", { name: "Bläddra bland bilder" })).toBeTruthy();
    openAppearance();
    fireEvent.click(screen.getByRole("button", { name: "Enbart text" }));
    expect(screen.queryByRole("img", { name: "Miljöbild för startsidan" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bild" }));
    fireEvent.click(screen.getByRole("button", { name: /Ljus och avskalad/ }));
    fireEvent.click(buildButton());
    expect(build.mock.calls[0][0]).toMatchObject({
      dossierIds: ["gallery-lightbox"], variantId: "minimalist-mag",
      choices: { buildTarget: "website", siteType: "landing", hero: { kind: "image" }, style: "minimal",
        excludedDossierIds: expect.arrayContaining(["resend-contact-form", "calcom-booking"]) },
    });
    expect(build.mock.calls[0][0].choices).toHaveProperty("excludedDossierIds", expect.not.arrayContaining(["gallery-lightbox"]));
  });

  it("skickar kundens bortval även om den tidigare beställningen bad om galleri", () => {
    const build = vi.spyOn(handoff, "startGuidedBuild").mockResolvedValue("/builder?promptId=test");
    const view = render(<DemoSession><DemoStart /></DemoSession>);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "En hemsida med galleri." } });
    fireEvent.click(screen.getByRole("link", { name: "Bygg steg för steg" }));
    view.rerender(<DemoSession><DemoWorkspace guided /></DemoSession>);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Val i skissen" })).getByRole("button", { name: "Besökarfunktion" }));
    fireEvent.click(screen.getByRole("button", { name: /Ingen av dessa funktioner/ }));
    openAppearance();
    fireEvent.click(buildButton());
    expect(build.mock.calls[0][0]).toMatchObject({ dossierIds: [], choices: {
      excludedDossierIds: expect.arrayContaining(["gallery-lightbox"]),
    } });
  });

  it.each([
    { prompt: "En sida med kontaktformulär och bokning.", change: false },
    { prompt: "Kontaktformulär och bokning som huvudknapp, utan galleri.", change: true },
  ])("behåller båda beställda funktionerna och respekterar omval: $prompt", ({ prompt, change }) => {
    const build = vi.spyOn(handoff, "startGuidedBuild").mockResolvedValue("/builder?promptId=test");
    const view = render(<DemoSession><DemoStart /></DemoSession>);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: prompt } });
    fireEvent.click(screen.getByRole("link", { name: "Bygg steg för steg" }));
    view.rerender(<DemoSession><DemoWorkspace guided /></DemoSession>);
    const preview = within(screen.getByRole("region", { name: "Förhandsvisning" }));
    expect(preview.getByRole("region", { name: "Skicka en förfrågan" })).toBeTruthy();
    expect(preview.getByRole("region", { name: "Boka en tid" })).toBeTruthy();
    expect(preview.queryByRole("region", { name: "Bläddra bland bilder" })).toBeNull();
    const guide = within(screen.getByRole("region", { name: "Rosa guidning" }));
    fireEvent.click(within(guide.getByRole("navigation")).getByRole("button", { name: "Besökarfunktion" }));
    const choices = within(guide.getByRole("group", { name: "Besökarfunktion" }));
    const main = choices.getByRole("button", { name: change ? /Boka en tid/ : /Skicka en förfrågan/ });
    expect(main.getAttribute("aria-pressed")).toBe("true");
    if (change) {
      fireEvent.click(choices.getByRole("button", { name: /Skicka en förfrågan/ }));
      const booking = guide.getByRole<HTMLInputElement>("checkbox", { name: "Boka en tid" });
      expect(booking.checked).toBe(true);
      fireEvent.click(booking);
      expect(preview.queryByRole("region", { name: "Boka en tid" })).toBeNull();
    }
    openAppearance();
    fireEvent.click(buildButton());
    const [order] = build.mock.calls[0];
    expect(order.dossierIds).toEqual(change ? ["resend-contact-form"] : ["resend-contact-form", "calcom-booking"]);
    expect(order.choices.primaryDossierId).toBe("resend-contact-form");
    if (change) expect(order.choices).toHaveProperty("excludedDossierIds", expect.arrayContaining(["gallery-lightbox", "calcom-booking"]));
  });
});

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
      prompt: "En ny frisörsalong", choices: expect.not.objectContaining({ hero: expect.anything() }),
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
