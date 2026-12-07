import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AlinaStage } from "./alina-stage";

function ready() {
  const frame = screen.getByTitle("Alina i studion") as HTMLIFrameElement;
  const target = frame.contentWindow!;
  const post = vi.spyOn(target, "postMessage");
  fireEvent(window, new MessageEvent("message", { origin: location.origin, source: target, data: { type: "alina:ready" } }));
  return { frame, post };
}

const opening = { id: "opening", text: "Hej Jakob, jag är Alina.", summary: false };

describe("AlinaStage", () => {
  it("keeps the builder's and chat panel's defaults: the scene greets itself and a reply at mount stays silent", () => {
    render(<AlinaStage reply={opening} draft="" userTurn="opening" />);
    const { frame, post } = ready();
    expect(frame.getAttribute("src")).toBe("/video/alina/presenter-v2/SCEN/index.html?embed=1");
    expect(post).not.toHaveBeenCalled();
  });

  it("lets the campaign page skip the scene's welcome and say the line it mounts with (H30 PR B)", () => {
    const { rerender } = render(
      <AlinaStage reply={opening} draft="" userTurn="opening" skipWelcome speakInitialReply />,
    );
    const { frame, post } = ready();
    expect(frame.getAttribute("src")).toBe("/video/alina/presenter-v2/SCEN/index.html?embed=1&greet=0");
    expect(post.mock.calls.map(([message]) => message)).toEqual([
      { type: "alina:question", turn: "opening", expression: undefined },
      { type: "alina:reply", text: opening.text, summary: false, turn: "opening", readyAt: expect.any(Number) },
    ]);
    post.mockClear();
    const next = { id: "question:action", text: "Vad ska besökarna helst göra på sajten?", summary: false };
    rerender(<AlinaStage reply={next} draft="" userTurn="question:action" skipWelcome speakInitialReply />);
    expect(post.mock.calls.map(([message]) => message.type)).toEqual(["alina:cancel", "alina:question", "alina:reply"]);
    expect(post.mock.calls[2][0]).toMatchObject({ text: next.text, turn: "question:action" });
  });

  it("keeps the line it mounts with silent without speakInitialReply, and says the next one", () => {
    const { rerender } = render(<AlinaStage reply={opening} draft="" userTurn="opening" skipWelcome />);
    const { post } = ready();
    expect(post).not.toHaveBeenCalled();
    const next = { id: "closing", text: "Tack.", summary: false };
    rerender(<AlinaStage reply={next} draft="" userTurn="closing" skipWelcome />);
    expect(post.mock.calls.map(([message]) => message.type)).toEqual(["alina:cancel", "alina:question", "alina:reply"]);
  });
});
