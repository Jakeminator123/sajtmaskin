import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_BUILD_STEPS, FOLLOW_UP_STEPS } from "../_lib/mock-data";
import { useStudio } from "../_lib/use-studio";
import { ChatDock } from "./chat-dock";
import { StudioPlanning } from "./studio-planning";

function ChatExample({ variant }: { variant: "side" | "sheet" }) {
  const studio = useStudio();
  return <>
    <button onClick={() => studio.startProject("En sajt om bankbetyg", { siteType: "auto", preferredTheme: "auto" })}>Starta</button>
    <StudioPlanning studio={studio} live={false}>
      <ChatDock studio={studio} variant={variant} onFocusSection={() => {}} onStartCall={() => {}} />
    </StudioPlanning>
    <output aria-label="Skissrubriken">{studio.activeVersion?.content.hero.title}</output>
  </>;
}

afterEach(() => vi.useRealTimers());
describe("demochattens första fråga", () => {
  it.each(["side", "sheet"] as const)("använder ett enda skrivfält i %s och visar svaret i v2", (variant) => {
    vi.useFakeTimers();
    render(<ChatExample variant={variant} />);
    fireEvent.click(screen.getByRole("button", { name: "Starta" }));
    for (const step of FIRST_BUILD_STEPS) act(() => vi.advanceTimersByTime(step.ms));
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    if (variant === "sheet") fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByText("Vem får lämna omdömen?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Den som loggar in" }));
    fireEvent.click(screen.getByText("Vad följer med i bygget?"));
    fireEvent.click(screen.getByRole("button", { name: "Skriv startsidans rubrik" }));
    const reply = screen.getByRole("textbox", { name: "Din rubrik" });
    fireEvent.change(reply, { target: { value: "Vad tycker du om din bank?" } });
    fireEvent.keyDown(reply, { key: "Enter" });
    for (const step of FOLLOW_UP_STEPS) act(() => vi.advanceTimersByTime(step.ms));
    expect(screen.getByLabelText("Skissrubriken").textContent).toBe("Vad tycker du om din bank?");
  });
});
