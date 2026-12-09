// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import {
  dismissFinishedAlinaBuildGuide,
  finishAlinaBuildGuide,
  showAlinaBuildGuide,
  useAlinaBuildGuideStore,
} from "@/lib/kostnadsfri/alina-build-guide-store";
import {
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
  useAlinaBuildGuideStore.setState({ current: null });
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
    expect(within(card).getByText("Medan jag bygger er sajt")).toBeTruthy();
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

  it("står still för den som valt minskad rörelse", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.useFakeTimers();
    renderCard();
    show();
    act(() => vi.advanceTimersByTime(ALINA_BUILD_TIP_MS * 2));
    expect(screen.getByText(guide.tips[0].title)).toBeTruthy();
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

  it("står uppe under sidhuvudet när chattens skrivfält svävar längs nederkanten", () => {
    const { rerender, onRequest } = renderCard();
    show();
    const bottom = screen.getByTestId("alina-build-guide");
    expect(bottom.dataset.place).toBe("bottom");
    expect(bottom.className).toContain("lg:bottom-4");
    rerender(<AlinaBuildGuideCard chatId="chat_1" latestVersionId="version_1" locked avoidBottom onRequest={onRequest} />);
    const top = screen.getByTestId("alina-build-guide");
    expect(top.dataset.place).toBe("top");
    expect(top.className).toContain("lg:top-20");
    expect(top.className).not.toContain("lg:bottom-");
    // Kortets kropp slutar ovanför skrivfältets plats också i ett lågt fönster.
    const body = document.getElementById(within(top).getByRole("button", { name: "Fäll ihop Alinas råd" }).getAttribute("aria-controls")!)!;
    expect(body.className).toContain("lg:max-h-[min(32rem,calc(100dvh-24rem))]");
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
});
