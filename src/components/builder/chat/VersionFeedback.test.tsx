import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VersionFeedback } from "./VersionFeedback";

describe("VersionFeedback (F-27)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("säger på svenska när feedbacken inte kunde sparas och behåller formuläret", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    render(<VersionFeedback chatId="chat_1" versionId="ver_1" />);

    fireEvent.click(screen.getByRole("button", { name: "Bra resultat" }));
    fireEvent.click(screen.getByRole("button", { name: "Skicka feedback" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Feedbacken kunde inte skickas. Försök igen.",
    );
    expect(screen.queryByText("Tack för din feedback!")).toBeNull();
    expect(screen.getByRole("button", { name: "Skicka feedback" })).toBeTruthy();
  });

  it("tackar när feedbacken sparades", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true })));
    render(<VersionFeedback chatId="chat_1" versionId="ver_1" />);

    fireEvent.click(screen.getByRole("button", { name: "Bra resultat" }));
    fireEvent.click(screen.getByRole("button", { name: "Skicka feedback" }));

    expect(await screen.findByText("Tack för din feedback!")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
