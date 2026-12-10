// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALINA_BUILD_WAIT_NOTE,
  buildAlinaBuildGuide,
  composeAlinaBuildRequest,
} from "@/lib/kostnadsfri/alina-build-guide";
import {
  ALINA_BUILD_GUIDE_SESSION_KEY,
  ALINA_BUILD_GUIDE_SESSION_MAX_AGE_MS,
  dismissFinishedAlinaBuildGuide,
  finishAlinaBuildGuide,
  restoreAlinaBuildGuideFromSession,
  showAlinaBuildGuide,
  useAlinaBuildGuideStore,
} from "@/lib/kostnadsfri/alina-build-guide-store";
import { ALINA_BUILD_DONE_LINE, alinaBuildQuestionLine } from "@/lib/kostnadsfri/alina-build-voice";
import {
  ALINA_BUILD_POINTER_REST_MS,
  ALINA_BUILD_QUESTIONS_NOTE,
  ALINA_BUILD_RESULT_GRACE_MS,
  ALINA_BUILD_TIP_MS,
  AlinaBuildGuideCard,
} from "./alina-build-guide-card";

vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element -- a plain stand-in for the test
  default: (props: { src: string; alt: string }) => <img src={props.src} alt={props.alt} />,
}));

const guide = buildAlinaBuildGuide({
  site: { template: "bygg" },
  answers: [{ questionId: "action", choiceId: "offert" }],
});

function show() {
  act(() => showAlinaBuildGuide({ chatId: "chat_1", baseVersionId: "version_1", guide }));
}

function renderCard(props: Partial<Parameters<typeof AlinaBuildGuideCard>[0]> = {}) {
  const onRequest = vi.fn();
  const view = render(
    <AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_1" locked onRequest={onRequest} {...props} />,
  );
  return { onRequest, ...view };
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useAlinaBuildGuideStore.setState({ current: null, voiceLine: null, scenes: 0 });
  window.sessionStorage.clear();
});

describe("AlinaBuildGuideCard", () => {
  it("visar ingenting utan ett första kampanjbygge, eller i en annan chatt", () => {
    renderCard();
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    show();
    expect(screen.getByTestId("alina-build-guide")).toBeTruthy();
    cleanup();
    renderCard({ chatId: "chat_2" });
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
  });

  it("visar ett råd i taget medan bygget pågår och byter av sig självt tills kunden bläddrar", () => {
    vi.useFakeTimers();
    renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    expect(card.dataset.phase).toBe("building");
    expect(within(card).getByText(ALINA_BUILD_WAIT_NOTE)).toBeTruthy();
    expect(within(card).getByText(guide.tips[0].title)).toBeTruthy();
    expect(within(card).getByText(`Råd 1 av ${guide.tips.length}`)).toBeTruthy();

    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS));
    expect(within(card).getByText(guide.tips[1].title)).toBeTruthy();

    // Ett eget val stoppar bytet: rådet står kvar tills kunden bläddrar igen.
    fireEvent.click(within(card).getByRole("button", { name: "Förra rådet" }));
    expect(within(card).getByText(guide.tips[0].title)).toBeTruthy();
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS * 3));
    expect(within(card).getByText(guide.tips[0].title)).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Förra rådet" }));
    expect(within(card).getByText(guide.tips.at(-1)!.title)).toBeTruthy();
  });

  it("bläddrar i lugn takt och stannar på sista rådet i stället för att börja om", () => {
    expect(ALINA_BUILD_TIP_MS).toBe(40_000);
    expect(guide.tips.length).toBeGreaterThanOrEqual(3);
    vi.useFakeTimers();
    renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS - 1));
    expect(within(card).getByText(guide.tips[0].title)).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(within(card).getByText(guide.tips[1].title)).toBeTruthy();
    // Ett steg per act: nästa väntan startar först när React har ritat om.
    for (let tick = 0; tick < guide.tips.length + 3; tick += 1) act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS));
    expect(within(card).getByText(guide.tips.at(-1)!.title)).toBeTruthy();
    expect(within(card).getByText(`Råd ${guide.tips.length} av ${guide.tips.length}`)).toBeTruthy();
  });

  it("byter råd också för den som valt minskad rörelse, och läser inte upp bytet", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.useFakeTimers();
    renderCard();
    show();
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS));
    const title = screen.getByText(guide.tips[1].title);
    // Toningen stängs av i globals.css under prefers-reduced-motion; inget runt rådet är aria-live.
    expect(title.closest("[aria-live]")).toBeNull();
  });

  it("står still medan pekaren rör sig i kortet och går vidare när den lämnar eller vilar", () => {
    vi.useFakeTimers();
    renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    fireEvent.pointerMove(card);
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS - 1));
    fireEvent.pointerMove(card);
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS - 1));
    expect(within(card).getByText(guide.tips[0].title)).toBeTruthy();
    fireEvent.pointerLeave(card);
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS));
    expect(within(card).getByText(guide.tips[1].title)).toBeTruthy();

    // En pekare som bara står kvar i kortet håller inte råden för alltid.
    fireEvent.pointerMove(card);
    act(() => vi.advanceTimersByTime(ALINA_BUILD_POINTER_REST_MS));
    expect(within(card).getByText(guide.tips[1].title)).toBeTruthy();
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS));
    expect(within(card).getByText(guide.tips[2].title)).toBeTruthy();
  });

  it("bläddrar vidare när kortet dök upp under en pekare som står still", () => {
    vi.useFakeTimers();
    renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    // Kortet dyker upp under en stilla pekare: ingen rörelse, inget stopp.
    fireEvent.pointerEnter(card);
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS));
    expect(within(card).getByText(guide.tips[1].title)).toBeTruthy();
  });

  it("står still medan fokus är i kortet och medan fliken är dold", () => {
    vi.useFakeTimers();
    renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    const next = within(card).getByRole("button", { name: "Nästa råd" });
    fireEvent.focus(next);
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS * 2));
    expect(within(card).getByText(guide.tips[0].title)).toBeTruthy();
    fireEvent.blur(next);
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS));
    expect(within(card).getByText(guide.tips[1].title)).toBeTruthy();

    let visibility: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    try {
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS * 2));
      expect(within(card).getByText(guide.tips[1].title)).toBeTruthy();
      visibility = "visible";
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS));
      expect(within(card).getByText(guide.tips[2].title)).toBeTruthy();
    } finally {
      // Tar bort egenskapen på instansen, så att jsdoms egen gäller igen.
      Reflect.deleteProperty(document, "visibilityState");
    }
  });

  it("slutar bläddra när kunden har svarat på frågan", () => {
    vi.useFakeTimers();
    renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    fireEvent.click(within(card).getByRole("button", { name: guide.goals[1].label }));
    // Klicket lämnar fokus på knappen; när fokus går därifrån står rådet ändå kvar.
    fireEvent.blur(within(card).getByRole("button", { name: guide.goals[1].label }));
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS * 3));
    expect(within(card).getByText(guide.tips[0].title)).toBeTruthy();
  });

  it("säger under bygget att förhandsvisningen är skissen, utan en tid som inte stämmer för nivån", () => {
    renderCard({ startCollapsed: true });
    show();
    const card = screen.getByTestId("alina-build-guide");
    // Också i den hopfällda listen på mobil.
    expect(within(card).getByText(ALINA_BUILD_WAIT_NOTE)).toBeTruthy();
    expect(ALINA_BUILD_WAIT_NOTE).toContain("skissen");
    // Mellan + Fast tog 3,4 minuter (2026-12-10); «6–8 minuter» stämde bara för
    // Hög. Kortet vet inte nivån, så huvudet lovar ingen tid alls.
    const header = card.querySelector("h2")?.parentElement?.textContent ?? "";
    expect(header).toContain(ALINA_BUILD_WAIT_NOTE);
    expect(header).not.toMatch(/\d/);
    expect(header).not.toMatch(/minut/i);
    // Högst två rader i huvudet, så att målfrågans val får plats under bygget.
    expect(ALINA_BUILD_WAIT_NOTE.length).toBeLessThanOrEqual(64);
  });

  it("tar målet under bygget och föreslår ändringen först när den nya versionen finns", () => {
    const { onRequest, rerender } = renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    const goal = guide.goals[0];
    fireEvent.click(within(card).getByRole("button", { name: goal.label }));
    expect(within(card).getByRole("button", { name: goal.label }).getAttribute("aria-pressed")).toBe("true");
    expect(within(card).getByText(goal.advice)).toBeTruthy();
    // Under bygget finns inget att skicka.
    expect(within(card).queryByRole("button", { name: "Skicka som nästa ändring" })).toBeNull();
    expect(within(card).queryByText(goal.request)).toBeNull();

    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_2" locked={false} onRequest={onRequest} />);
    const done = screen.getByTestId("alina-build-guide");
    expect(done.dataset.phase).toBe("done");
    expect(within(done).getByText("Första versionen är klar")).toBeTruthy();
    expect(within(done).getByText(goal.request)).toBeTruthy();
    expect(onRequest).not.toHaveBeenCalled();

    fireEvent.click(within(done).getByRole("button", { name: "Skicka som nästa ändring" }));
    expect(onRequest).toHaveBeenCalledExactlyOnceWith(goal.request);
    // Skickat: kortet har gjort sitt.
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
  });

  it("visar förslaget igen, med målet kvar, när turen nekas innan något skrivits", async () => {
    let answer: (ran: boolean) => void = () => {};
    const onRequest = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    const { rerender } = renderCard({ onRequest });
    show();
    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_2" locked={false} onRequest={onRequest} />);
    const goal = guide.goals[2];
    fireEvent.click(screen.getByRole("button", { name: goal.label }));
    fireEvent.click(screen.getByRole("button", { name: "Skicka som nästa ändring" }));
    // Medan svaret väntas är kortet borta, så samma förslag kan inte skickas två gånger.
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    await act(async () => answer(false));
    const back = screen.getByTestId("alina-build-guide");
    expect(within(back).getByText(goal.request)).toBeTruthy();
    expect(within(back).getByRole("button", { name: goal.label }).getAttribute("aria-pressed")).toBe("true");
    expect(onRequest).toHaveBeenCalledTimes(1);
  });

  it("stannar borta när turen gick iväg", async () => {
    const onRequest = vi.fn(() => Promise.resolve(true));
    const { rerender } = renderCard({ onRequest });
    show();
    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_2" locked={false} onRequest={onRequest} />);
    fireEvent.click(screen.getByRole("button", { name: guide.goals[0].label }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Skicka som nästa ändring" })); });
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    expect(useAlinaBuildGuideStore.getState().current).toBeNull();
  });

  it("tas bort av kundens egen tur efter bygget, men inte under bygget eller i en annan chatt", () => {
    show();
    act(() => dismissFinishedAlinaBuildGuide("chat_1"));
    expect(useAlinaBuildGuideStore.getState().current?.phase).toBe("building");
    act(() => finishAlinaBuildGuide("chat_1"));
    act(() => dismissFinishedAlinaBuildGuide("chat_2"));
    expect(useAlinaBuildGuideStore.getState().current?.phase).toBe("finished");
    act(() => dismissFinishedAlinaBuildGuide("chat_1"));
    expect(useAlinaBuildGuideStore.getState().current).toBeNull();
  });

  it("skickar ingenting medan byggaren är låst", () => {
    const { onRequest, rerender } = renderCard();
    show();
    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_2" locked onRequest={onRequest} />);
    const card = screen.getByTestId("alina-build-guide");
    fireEvent.click(within(card).getByRole("button", { name: guide.goals[1].label }));
    expect(within(card).getByRole("button", { name: "Skicka som nästa ändring" })).toHaveProperty("disabled", true);
  });

  it("tiger när turen är över utan en ny version: chatten har redan sagt vad som hände", () => {
    vi.useFakeTimers();
    const { onRequest, rerender } = renderCard();
    show();
    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_1" locked={false} onRequest={onRequest} />);
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    // Guiden ligger kvar en stund, ifall versionslistan bara är sen.
    expect(useAlinaBuildGuideStore.getState().current).not.toBeNull();
    act(() => vi.advanceTimersByTime(ALINA_BUILD_RESULT_GRACE_MS));
    expect(useAlinaBuildGuideStore.getState().current).toBeNull();
  });

  it("står under bygget uppe till höger och slutar ovanför förhandsvisningens startruta", () => {
    renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    expect(card.dataset.place).toBe("top");
    expect(card.className).toContain("lg:top-24");
    expect(card.className).not.toContain("lg:bottom-");
    const body = document.getElementById(within(card).getByRole("button", { name: "Fäll ihop Alinas råd" }).getAttribute("aria-controls")!)!;
    expect(body.className).toContain("lg:max-h-[max(8rem,min(32rem,calc(50dvh-7.75rem)))]");
  });

  it("står efter bygget nere till höger, eller uppe när chattens skrivfält svävar längs nederkanten", () => {
    const { rerender, onRequest } = renderCard();
    show();
    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_2" locked={false} onRequest={onRequest} />);
    const bottom = screen.getByTestId("alina-build-guide");
    expect(bottom.dataset.place).toBe("bottom");
    expect(bottom.className).toContain("lg:bottom-4");
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_2" locked={false} avoidBottom onRequest={onRequest} />);
    const top = screen.getByTestId("alina-build-guide");
    expect(top.dataset.place).toBe("top");
    expect(top.className).toContain("lg:top-20");
    expect(top.className).not.toContain("lg:bottom-");
    // Kortets kropp slutar ovanför skrivfältets plats också i ett lågt fönster.
    const body = document.getElementById(within(top).getByRole("button", { name: "Fäll ihop Alinas råd" }).getAttribute("aria-controls")!)!;
    expect(body.className).toContain("lg:max-h-[min(32rem,calc(100dvh-24rem))]");
  });

  it("ställer frågorna en i taget, låter varje fråga hoppas över och skickar ETT förslag först när den nya versionen finns", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const beacon = vi.fn();
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: beacon });
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    const { onRequest, rerender } = renderCard({ locked: false });
    show();
    const card = () => screen.getByTestId("alina-build-guide");
    const group = () => card().querySelector<HTMLElement>("[data-question]")!;
    expect(within(card()).getByText(ALINA_BUILD_QUESTIONS_NOTE)).toBeTruthy();

    // 1: målet.
    expect(card().querySelector("[data-question]")!.textContent).toContain(
      `Fråga 1 av ${1 + guide.questions.length}`,
    );
    fireEvent.click(within(card()).getByRole("button", { name: guide.goals[0].label }));
    fireEvent.click(within(card()).getByRole("button", { name: "Nästa fråga" }));
    // 2: det som säljer mest, med egna ord.
    expect(group().dataset.question).toBe("erbjudande");
    const offer = within(card()).getByLabelText(
      guide.questions[0].freeTextLabel,
    ) as HTMLInputElement;
    expect(offer.maxLength).toBe(200);
    fireEvent.change(offer, { target: { value: "Altaner och fönsterbyten" } });
    fireEvent.click(within(card()).getByRole("button", { name: "Nästa fråga" }));
    // 3: kunderna, hoppas över.
    expect(group().dataset.question).toBe("kunder");
    fireEvent.click(within(card()).getByRole("button", { name: "Hoppa över" }));
    // 4: kontakten; Enter går vidare.
    expect(group().dataset.question).toBe("kontakt");
    const contact = within(card()).getByLabelText(guide.questions.at(-1)!.freeTextLabel);
    fireEvent.change(contact, { target: { value: "Ring 070-111 22 33" } });
    fireEvent.keyDown(contact, { key: "Enter" });
    expect(group().dataset.question).toBe("klar");

    // Tillbaka går att ändra, och svaren står kvar.
    fireEvent.click(within(card()).getByRole("button", { name: "Ändra svaren" }));
    expect(
      within(card())
        .getByRole("button", { name: guide.goals[0].label })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    // Under bygget skickas ingenting, var kunden än står.
    expect(within(card()).queryByRole("button", { name: "Skicka som nästa ändring" })).toBeNull();
    expect(screen.queryByTestId("alina-build-request")).toBeNull();
    expect(onRequest).not.toHaveBeenCalled();

    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(
      <AlinaBuildGuideCard
        chatId="chat_1"
        latestVersionId="version_2"
        locked={false}
        onRequest={onRequest}
      />,
    );
    expect(within(card()).getByText("Det här blir er första ändring")).toBeTruthy();
    const expected = composeAlinaBuildRequest(
      guide,
      useAlinaBuildGuideStore.getState().current!.answers,
    )!;
    expect(expected).toContain("«Altaner och fönsterbyten»");
    expect(expected).toContain("«Ring 070-111 22 33»");
    expect(expected).not.toContain("Våra vanligaste kunder");
    expect(screen.getByTestId("alina-build-request").textContent).toBe(expected);
    fireEvent.click(within(card()).getByRole("button", { name: "Skicka som nästa ändring" }));
    expect(onRequest).toHaveBeenCalledExactlyOnceWith(expected);

    // Kundens ord gick bara till hennes eget meddelande: ingen begäran, inget spårningsanrop, ingen logg.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
    for (const spy of logs) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain("Altaner");
      spy.mockRestore();
    }
  });

  it("tappar varken guiden eller svaren vid en omladdning, och tar bort dem ur fliken när förslaget skickats", () => {
    const { onRequest } = renderCard({ locked: false });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Hoppa över" }));
    fireEvent.change(screen.getByLabelText(guide.questions[0].freeTextLabel), {
      target: { value: "Badrum" },
    });
    expect(window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY)).toContain("Badrum");

    // Omladdning: lagret är tomt, fliken har kvar kopian.
    cleanup();
    act(() => useAlinaBuildGuideStore.setState({ current: null }, false));
    window.sessionStorage.setItem(
      ALINA_BUILD_GUIDE_SESSION_KEY,
      JSON.stringify({
        chatId: "chat_1",
        baseVersionId: "version_1",
        guide,
        phase: "building",
        answers: { questions: { erbjudande: { text: "Badrum" } }, step: 1 },
        shownAt: Date.now(),
      }),
    );
    const { rerender } = renderCard({ locked: false, onRequest });
    const back = screen.getByTestId("alina-build-guide");
    expect(back.dataset.phase).toBe("building");
    expect(
      (within(back).getByLabelText(guide.questions[0].freeTextLabel) as HTMLInputElement).value,
    ).toBe("Badrum");

    // Ingen följer turen efter omladdningen: en nyare version är det färdiga bygget.
    rerender(
      <AlinaBuildGuideCard
        chatId="chat_1"
        latestVersionId="version_2"
        locked={false}
        onRequest={onRequest}
      />,
    );
    expect(screen.getByTestId("alina-build-guide").dataset.phase).toBe("done");
    fireEvent.click(screen.getByRole("button", { name: "Skicka som nästa ändring" }));
    expect(onRequest).toHaveBeenCalledOnce();
    expect(window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY)).toBeNull();
  });

  it("läser inte tillbaka en annan chatts guide, en gammal kopia eller något trasigt", () => {
    const saved = (extra: Record<string, unknown>) =>
      window.sessionStorage.setItem(
        ALINA_BUILD_GUIDE_SESSION_KEY,
        JSON.stringify({
          chatId: "chat_1",
          baseVersionId: "version_1",
          guide,
          phase: "building",
          answers: { questions: {}, step: 0 },
          shownAt: Date.now(),
          ...extra,
        }),
      );
    saved({ chatId: "chat_2" });
    renderCard();
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    // Den andra chattens kopia står kvar åt den chatten.
    expect(window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY)).not.toBeNull();
    cleanup();
    saved({ shownAt: Date.now() - ALINA_BUILD_GUIDE_SESSION_MAX_AGE_MS - 1 });
    renderCard();
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    expect(window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY)).toBeNull();
    cleanup();
    // En kopia utan visningstid läses inte heller, vilken annan tid den än bär.
    saved({ shownAt: undefined, savedAt: Date.now() });
    renderCard();
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    expect(window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY)).toBeNull();
    cleanup();
    saved({ guide: { tips: "nej" } });
    renderCard();
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    expect(window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY)).toBeNull();
  });

  it("räknar flikkopians två timmar från när kortet visades: svar och omladdningar förlänger dem inte", () => {
    const shownAt = Date.now() - ALINA_BUILD_GUIDE_SESSION_MAX_AGE_MS + 60_000;
    const stored = () => JSON.parse(window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY) ?? "null");
    const reload = () => {
      const raw = window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY)!;
      cleanup();
      act(() => useAlinaBuildGuideStore.setState({ current: null }, false));
      window.sessionStorage.setItem(ALINA_BUILD_GUIDE_SESSION_KEY, raw);
    };
    renderCard();
    act(() => showAlinaBuildGuide({ chatId: "chat_1", baseVersionId: "version_1", guide }, shownAt));
    fireEvent.click(screen.getByRole("button", { name: "Hoppa över" }));
    expect(stored().shownAt).toBe(shownAt);

    // Omladdning inom tiden: kortet kommer tillbaka, och varken återläsningen eller nästa svar flyttar tiden.
    reload();
    renderCard();
    fireEvent.change(screen.getByLabelText(guide.questions[0].freeTextLabel), { target: { value: "Badrum" } });
    expect(stored().answers.questions.erbjudande).toEqual({ text: "Badrum" });
    expect(stored().shownAt).toBe(shownAt);
    expect(stored()).not.toHaveProperty("savedAt");

    // Två timmar efter visningen läses kopian inte längre, hur nyss kunden än svarade.
    reload();
    act(() => restoreAlinaBuildGuideFromSession("chat_1", shownAt + ALINA_BUILD_GUIDE_SESSION_MAX_AGE_MS + 1));
    expect(useAlinaBuildGuideStore.getState().current).toBeNull();
    expect(window.sessionStorage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY)).toBeNull();
  });

  it("låter ett valt snabbval stå kvar när kunden bara skriver blanksteg i fritextfältet", () => {
    renderCard();
    show();
    const card = () => screen.getByTestId("alina-build-guide");
    fireEvent.click(within(card()).getByRole("button", { name: "Hoppa över" }));
    fireEvent.click(within(card()).getByRole("button", { name: "Hoppa över" }));
    expect(card().querySelector<HTMLElement>("[data-question]")!.dataset.question).toBe("kunder");
    const privat = () => within(card()).getByRole("button", { name: "Privatpersoner" });
    fireEvent.click(privat());
    expect(privat().getAttribute("aria-pressed")).toBe("true");

    const own = within(card()).getByLabelText(guide.questions[1].freeTextLabel);
    fireEvent.change(own, { target: { value: " " } });
    expect(privat().getAttribute("aria-pressed")).toBe("true");
    expect(useAlinaBuildGuideStore.getState().current!.answers.questions.kunder).toEqual({ choiceId: "privat" });

    // Egen text ersätter valet, och en text som töms till blanksteg tar bort svaret.
    fireEvent.change(own, { target: { value: "Bostadsrättsföreningar" } });
    expect(privat().getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(own, { target: { value: "  " } });
    expect(useAlinaBuildGuideStore.getState().current!.answers.questions.kunder).toBeUndefined();
  });

  it("går att fälla ihop och stänga, och börjar ihopfälld på mobil", () => {
    renderCard({ startCollapsed: true });
    show();
    const card = screen.getByTestId("alina-build-guide");
    const toggle = within(card).getByRole("button", { name: "Visa Alinas råd" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)!.className).toBe("hidden");
    fireEvent.click(toggle);
    expect(within(card).getByRole("button", { name: "Fäll ihop Alinas råd" }).getAttribute("aria-expanded")).toBe("true");
    expect(within(card).getByText(guide.goalPrompt)).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Stäng Alinas råd" }));
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    expect(useAlinaBuildGuideStore.getState().current).toBeNull();
  });

  it("ger rösten frågan kortet står på och att förslaget är klart, aldrig svaren eller råden (J2)", () => {
    const line = () => useAlinaBuildGuideStore.getState().voiceLine;
    const { onRequest, rerender } = renderCard({ locked: false });
    show();
    expect(line()).toEqual({ chatId: "chat_1", ...alinaBuildQuestionLine(guide, 0)! });

    // Ett råd som kunden bläddrar till läses inte upp.
    fireEvent.click(screen.getByRole("button", { name: "Nästa råd" }));
    expect(line()!.id).toBe("fraga:mal");

    fireEvent.click(screen.getByRole("button", { name: guide.goals[0].label }));
    expect(line()!.id).toBe("fraga:mal");
    fireEvent.click(screen.getByRole("button", { name: "Nästa fråga" }));
    expect(line()).toEqual({ chatId: "chat_1", ...alinaBuildQuestionLine(guide, 1)! });
    fireEvent.change(screen.getByLabelText(guide.questions[0].freeTextLabel), { target: { value: "Altaner och fönsterbyten" } });
    expect(JSON.stringify(line())).not.toContain("Altaner");

    // Hopfällt kort: frågan syns inte, så Alina har inget att säga om den.
    fireEvent.click(screen.getByRole("button", { name: "Fäll ihop Alinas råd" }));
    expect(line()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Visa Alinas råd" }));
    expect(line()!.id).toBe(`fraga:${guide.questions[0].id}`);

    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_2" locked={false} onRequest={onRequest} />);
    expect(line()).toEqual({ chatId: "chat_1", ...ALINA_BUILD_DONE_LINE });
    expect(JSON.stringify(line())).not.toContain("Altaner");

    // Skickat förslag: guiden är borta och rösten har inget kvar att säga.
    fireEvent.click(screen.getByRole("button", { name: "Skicka som nästa ändring" }));
    expect(line()).toBeNull();
  });

  it("säger inte att förslaget är klart när kunden inte svarat på något", () => {
    const { onRequest, rerender } = renderCard({ locked: false });
    show();
    act(() => finishAlinaBuildGuide("chat_1"));
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_2" locked={false} onRequest={onRequest} />);
    expect(screen.getByTestId("alina-build-guide").dataset.phase).toBe("done");
    expect(useAlinaBuildGuideStore.getState().voiceLine).toBeNull();
  });

  it("lämnar sitt porträtt när byggkubens scen står framme, så att det finns en Alina på skärmen", () => {
    renderCard();
    show();
    const card = screen.getByTestId("alina-build-guide");
    expect(card.querySelector("img")).toBeTruthy();
    act(() => useAlinaBuildGuideStore.setState({ scenes: 1 }));
    expect(card.querySelector("img")).toBeNull();
    expect(within(card).getByText(ALINA_BUILD_WAIT_NOTE)).toBeTruthy();
    act(() => useAlinaBuildGuideStore.setState({ scenes: 0 }));
    expect(card.querySelector("img")).toBeTruthy();
  });
});
