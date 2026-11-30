import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuidedAlinaProjectProvider, GuidedAlinaReadButton } from "./GuidedAlinaRead";

const route = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(route.query) }));
const target = { projectId: "mine", chatId: "chat", versionId: "v1" };
function entry(versionId: string | null) {
  return (
    <GuidedAlinaProjectProvider projectId="mine">
      <GuidedAlinaReadButton chatId="chat" versionId={versionId} />
    </GuidedAlinaProjectProvider>
  );
}
function ask(question: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Fråga om versionen" }), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole("button", { name: "Skicka fråga" }));
}
const button = () => screen.queryByRole("button", { name: "Fråga Alina" });

describe("Alina's read view in the guided builder", () => {
  beforeEach(() => {
    route.query = "project=mine&chatId=chat&source=guided-init";
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("requires a server-verified project, a generated version and the current route", () => {
    const view = render(<GuidedAlinaReadButton chatId="chat" versionId="v1" />);
    expect(button()).toBeNull();
    view.rerender(entry(null));
    expect(button()).toBeNull();
    for (const query of [
      "project=other&chatId=chat&source=guided-init",
      "project=mine&chatId=other&source=guided-init",
      "project=mine&chatId=chat",
    ]) {
      route.query = query;
      view.rerender(entry("v1"));
      expect(button()).toBeNull();
    }
  });

  it("sends the selected IDs to rosa text chat and keeps one follow-up in the same run", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () =>
        Response.json(
          { answer: "Tabellen heter events." },
          { headers: { "X-Alina-Demo-Run": "ticket" } },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    render(entry("v1"));
    fireEvent.click(button()!);
    ask("Vilka tabeller finns?");
    expect(await screen.findByText("Tabellen heter events.")).toBeTruthy();
    const first = { role: "user", content: "Vilka tabeller finns?" };
    expect(fetch.mock.calls[0][0]).toBe("/api/demo/alina/chat");
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      surface: "rosa",
      project: target,
      messages: [first],
    });
    ask("I vilken fil?");
    expect(await screen.findByText("Tabellen heter events.")).toBeTruthy();
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
      surface: "rosa",
      project: target,
      run: "ticket",
      messages: [
        first,
        { role: "assistant", content: "Tabellen heter events." },
        { role: "user", content: "I vilken fil?" },
      ],
    });
  });

  it("aborts a pending question on version change and opens with a fresh target", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(
        Response.json({ error: "Versionen kunde inte läsas." }, { status: 403 }),
      );
    vi.stubGlobal("fetch", fetch);
    const view = render(entry("v1"));
    fireEvent.click(button()!);
    ask("Gammal fråga");
    const signal = fetch.mock.calls[0][1]?.signal;
    view.rerender(entry("v2"));
    expect(signal?.aborted).toBe(true);
    fireEvent.click(button()!);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    ask("Ny fråga");
    expect((await screen.findByRole("alert")).textContent).toBe("Versionen kunde inte läsas.");
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
      surface: "rosa",
      project: { ...target, versionId: "v2" },
      messages: [{ role: "user", content: "Ny fråga" }],
    });
  });
});
