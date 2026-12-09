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

  it.each(["off", "finish"] as const)(
    "never asks the scene to say a reply while speech is %s, and stays silent about it when turned on later",
    (speech) => {
      const { rerender } = render(<AlinaStage reply={opening} draft="" userTurn="opening" skipWelcome speech={speech} />);
      const { post } = ready();
      const next = { id: "closing", text: "Tack.", summary: false };
      rerender(<AlinaStage reply={null} draft="" userTurn="closing" waitingForModel skipWelcome speech={speech} />);
      rerender(<AlinaStage reply={next} draft="" userTurn="closing" skipWelcome speech={speech} />);
      const types = () => post.mock.calls.map(([message]) => message.type);
      // No question, no waiting line, no reply: the scene never orders a speech job.
      expect(types()).not.toContain("alina:question");
      expect(types()).not.toContain("alina:wait");
      expect(types()).not.toContain("alina:reply");
      post.mockClear();
      rerender(<AlinaStage reply={next} draft="" userTurn="closing" skipWelcome speech="on" />);
      expect(types()).toEqual([]);
      // The next reply after the customer's choice is said.
      const after = { id: "after", text: "Gärna.", summary: false };
      rerender(<AlinaStage reply={after} draft="" userTurn="after" skipWelcome speech="on" />);
      expect(types()).toEqual(["alina:cancel", "alina:question", "alina:reply"]);
    },
  );

  it("stops her at once when the voice goes off or the scene is hidden, but lets her finish when only out of sight", () => {
    const { rerender } = render(<AlinaStage reply={null} draft="" userTurn="u1" skipWelcome />);
    const { post } = ready();
    rerender(<AlinaStage reply={opening} draft="" userTurn="u1" skipWelcome />);
    expect(post.mock.calls.map(([message]) => message.type)).toEqual(["alina:question", "alina:reply"]);
    post.mockClear();
    rerender(<AlinaStage reply={opening} draft="" userTurn="u1" skipWelcome speech="finish" />);
    expect(post).not.toHaveBeenCalled();
    rerender(<AlinaStage reply={opening} draft="" userTurn="u1" skipWelcome speech="off" />);
    expect(post.mock.calls.map(([message]) => message)).toEqual([{ type: "alina:cancel", turn: "u1" }]);
  });

  it("reports when the scene speaks and is free again, also when it goes away mid-speech (Bugbot #2080)", () => {
    const onBusyChange = vi.fn();
    const { unmount } = render(<AlinaStage reply={null} draft="" skipWelcome onBusyChange={onBusyChange} />);
    const { frame } = ready();
    const send = (data: unknown, source: MessageEventSource | null = frame.contentWindow) =>
      fireEvent(window, new MessageEvent("message", { origin: location.origin, source, data }));
    send({ type: "alina:busy", busy: true });
    send({ type: "alina:busy", busy: false });
    // Only its own scene counts.
    send({ type: "alina:busy", busy: true }, window);
    expect(onBusyChange.mock.calls).toEqual([[true], [false]]);
    send({ type: "alina:busy", busy: true });
    unmount();
    expect(onBusyChange.mock.calls.at(-1)).toEqual([false]);
  });

  it("counts her busy the moment it hands her a reply to say, and not when speech is off", () => {
    const onBusyChange = vi.fn();
    const { rerender } = render(<AlinaStage reply={null} draft="" userTurn="u1" skipWelcome onBusyChange={onBusyChange} />);
    ready();
    rerender(<AlinaStage reply={opening} draft="" userTurn="u1" skipWelcome onBusyChange={onBusyChange} />);
    expect(onBusyChange.mock.calls).toEqual([[true]]);
    const next = { id: "next", text: "Tack.", summary: false };
    rerender(<AlinaStage reply={next} draft="" userTurn="u2" skipWelcome speech="off" onBusyChange={onBusyChange} />);
    expect(onBusyChange.mock.calls).toEqual([[true]]);
  });
});
