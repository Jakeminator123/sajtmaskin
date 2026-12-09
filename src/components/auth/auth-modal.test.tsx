import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setUser = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/auth-store", () => ({
  useAuthStore: () => ({ setUser }),
}));
vi.mock("@/lib/builder/pending-builder-draft", () => ({
  currentBuilderReturnTo: () => "/",
  googleOAuthStartHref: (returnTo: string) => `/api/auth/google?redirect=${returnTo}`,
  touchPendingBuilderDraftReturnTo: vi.fn(),
}));
const noteOpenAiRegistrationCompleted = vi.hoisted(() => vi.fn());
const noteGoogleAdsConversion = vi.hoisted(() => vi.fn());

vi.mock("@/lib/ads/fire-google-ads-conversion", () => ({
  noteGoogleAdsConversion,
}));
vi.mock("@/lib/ads/fire-openai-ads", () => ({
  noteOpenAiRegistrationCompleted,
}));

import { AuthModal } from "./auth-modal";

const user = {
  id: "user_1",
  email: "test@example.se",
  name: "Test",
  image: null,
  diamonds: 0,
  provider: "email" as const,
  github_username: null,
  github_connected: false,
};

function fillAndSubmit() {
  fireEvent.change(screen.getByLabelText("E-post"), { target: { value: "test@example.se" } });
  fireEvent.change(screen.getByLabelText("Lösenord"), { target: { value: "secret123" } });
  fireEvent.click(screen.getByRole("button", { name: "Logga in" }));
}

describe("AuthModal onSuccess", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setUser.mockReset();
    noteOpenAiRegistrationCompleted.mockReset();
    noteGoogleAdsConversion.mockReset();
  });

  it("fires exactly once after a successful login and store update", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ success: true, user }), {
        headers: { "content-type": "application/json" },
      }),
    );
    const onSuccess = vi.fn();
    const onClose = vi.fn();
    render(
      <AuthModal isOpen onClose={onClose} defaultMode="login" onSuccess={onSuccess} />,
    );

    fillAndSubmit();

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess).toHaveBeenCalledWith(user);
    expect(setUser).toHaveBeenCalledWith(user);
    expect(setUser.mock.invocationCallOrder[0]).toBeLessThan(
      onSuccess.mock.invocationCallOrder[0],
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(noteGoogleAdsConversion).not.toHaveBeenCalled();
  });

  it("does not fire for failed login or registration awaiting verification", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const onSuccess = vi.fn();
    const view = render(
      <AuthModal isOpen onClose={vi.fn()} defaultMode="login" onSuccess={onSuccess} />,
    );

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: "Fel lösenord" })),
    );
    fillAndSubmit();
    await screen.findByRole("alert");
    expect(onSuccess).not.toHaveBeenCalled();
    expect(noteGoogleAdsConversion).not.toHaveBeenCalled();

    view.rerender(
      <AuthModal isOpen onClose={vi.fn()} defaultMode="register" onSuccess={onSuccess} />,
    );
    fireEvent.change(screen.getByLabelText("E-post"), { target: { value: "new@example.se" } });
    fireEvent.change(screen.getByLabelText("Lösenord"), { target: { value: "secret123" } });
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          requiresEmailVerification: true,
          emailVerificationSent: true,
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Skapa konto" }));
    await screen.findByRole("status");
    expect(onSuccess).not.toHaveBeenCalled();
    expect(noteGoogleAdsConversion).toHaveBeenCalledTimes(1);
    expect(noteGoogleAdsConversion).toHaveBeenCalledWith("account_created");
  });

  it("notes OpenAI registration after account create even when verification is pending", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          requiresEmailVerification: true,
          emailVerificationSent: true,
          user: null,
        }),
      ),
    );
    render(<AuthModal isOpen onClose={vi.fn()} defaultMode="register" />);
    fireEvent.change(screen.getByLabelText("E-post"), { target: { value: "new@example.se" } });
    fireEvent.change(screen.getByLabelText("Lösenord"), { target: { value: "secret123" } });
    fireEvent.click(screen.getByRole("button", { name: "Skapa konto" }));
    await screen.findByRole("status");
    expect(noteOpenAiRegistrationCompleted).toHaveBeenCalledTimes(1);
    expect(noteGoogleAdsConversion).toHaveBeenCalledTimes(1);
    expect(noteGoogleAdsConversion).toHaveBeenCalledWith("account_created");
  });

  it("does not turn an async continuation failure into an auth error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ success: true, user })),
    );
    render(
      <AuthModal
        isOpen
        onClose={vi.fn()}
        defaultMode="login"
        onSuccess={() => Promise.reject(new Error("continuation failed"))}
      />,
    );

    fillAndSubmit();
    await waitFor(() => expect(setUser).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.queryByText("Kunde inte ansluta till servern")).toBeNull();
  });

  it("invalidates a delayed successful login when the modal is dismissed", async () => {
    let resolveLogin!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveLogin = resolve;
      }),
    );
    const onSuccess = vi.fn();
    const onClose = vi.fn();
    render(<AuthModal isOpen onClose={onClose} defaultMode="login" onSuccess={onSuccess} />);

    fillAndSubmit();
    fireEvent.click(screen.getByRole("button", { name: "Stäng inloggning" }));

    await act(async () => {
      resolveLogin(new Response(JSON.stringify({ success: true, user })));
      await Promise.resolve();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(setUser).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText("Kunde inte ansluta till servern")).toBeNull();
  });

  it("resets loading when the parent closes and later reopens during a delayed login", async () => {
    let resolveLogin!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveLogin = resolve;
      }),
    );
    const onSuccess = vi.fn();
    const onClose = vi.fn();
    const view = render(
      <AuthModal isOpen onClose={onClose} defaultMode="login" onSuccess={onSuccess} />,
    );

    fillAndSubmit();
    view.rerender(
      <AuthModal isOpen={false} onClose={onClose} defaultMode="login" onSuccess={onSuccess} />,
    );

    await act(async () => {
      resolveLogin(new Response(JSON.stringify({ success: true, user })));
      await Promise.resolve();
    });

    view.rerender(
      <AuthModal isOpen onClose={onClose} defaultMode="login" onSuccess={onSuccess} />,
    );
    expect((screen.getByRole("button", { name: "Logga in" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(setUser).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText("Kunde inte ansluta till servern")).toBeNull();
  });
});

// H25: kontots tre gratisversioner gäller inte i ett kampanjprojekt, där
// inbjudans egna steg gäller. När rutan öppnas från inbjudan visar den därför
// raden och märket från före H25, ordagrant: mejlkampanjen är jämförelsegrupp
// i en mätning och ska se samma ruta som då, och första bygget är fortfarande
// kostnadsfritt i ett kampanjprojekt. Öppnar en åtgärd i byggaren rutan har
// kunden redan byggt, och märket döljs (ägarbeslut 2026-12-08).
describe("AuthModal registreringslöftet", () => {
  it("promises the account's three free versions on an ordinary registration", () => {
    const view = render(<AuthModal isOpen onClose={vi.fn()} defaultMode="register" />);

    expect(
      view.getByText(
        "Få dina tre första versioner gratis, till exempel ett bygge och två ändringar",
      ),
    ).toBeTruthy();
    expect(view.getByText("Tre gratis versioner upp till nivån Hög")).toBeTruthy();
    expect(view.queryAllByText(/första generering/i).map((node) => node.textContent)).toEqual([]);
    view.unmount();
  });

  it("keeps the line and badge from before H25 when the registration belongs to a campaign project", () => {
    const view = render(
      <AuthModal isOpen onClose={vi.fn()} defaultMode="register" campaignProject />,
    );

    expect(view.getByRole("heading", { name: "Skapa konto" })).toBeTruthy();
    expect(view.getByText("Få din första generering gratis")).toBeTruthy();
    expect(view.getByText("En kostnadsfri första generering")).toBeTruthy();
    expect(view.queryAllByText(/tre/i).map((node) => node.textContent)).toEqual([]);
    view.unmount();
  });

  // Ägarbeslut 2026-12-08: rutan säger vilken åtgärd registreringen låser upp.
  it("visar åtgärdens rubrik och text när rutan öppnas av Ladda ner", () => {
    const purpose = {
      register: "Registrera dig för att ladda ner",
      login: "Logga in för att ladda ner",
      text: "Sedan startar nedladdningen av sig själv.",
    };
    const view = render(
      <AuthModal isOpen onClose={vi.fn()} defaultMode="register" campaignProject purpose={purpose} />,
    );

    expect(view.getByRole("heading", { name: purpose.register })).toBeTruthy();
    expect(view.getByText(purpose.text)).toBeTruthy();
    view.unmount();

    const login = render(
      <AuthModal isOpen onClose={vi.fn()} defaultMode="login" campaignProject purpose={purpose} />,
    );
    expect(login.getByRole("heading", { name: purpose.login })).toBeTruthy();
    login.unmount();
  });

  // Ägarbeslut 2026-12-08: kunden har redan byggt när Ladda ner, Exportera
  // eller Publicera öppnar rutan, så märket om första genereringen döljs.
  it.each([
    ["Ladda ner", "Registrera dig för att ladda ner"],
    ["Exportera", "Registrera dig för att exportera"],
    ["Publicera", "Registrera dig för att publicera"],
  ])("döljer gratismärket när %s öppnar rutan i ett kampanjprojekt", (_action, register) => {
    const purpose = { register, login: "Logga in för att fortsätta", text: "Sedan fortsätter åtgärden." };
    const view = render(
      <AuthModal isOpen onClose={vi.fn()} defaultMode="register" campaignProject purpose={purpose} />,
    );

    expect(view.getByRole("heading", { name: register })).toBeTruthy();
    expect(view.queryByText("En kostnadsfri första generering")).toBeNull();
    expect(view.queryByText("Tre gratis versioner upp till nivån Hög")).toBeNull();
    expect(view.queryByText("Få din första generering gratis")).toBeNull();

    // Byter kunden till inloggning och tillbaka visas märket fortfarande inte.
    fireEvent.click(view.getByRole("button", { name: "Logga in" }));
    fireEvent.click(view.getByRole("button", { name: "Skapa konto" }));
    expect(view.getByRole("heading", { name: register })).toBeTruthy();
    expect(view.queryByText("En kostnadsfri första generering")).toBeNull();
    view.unmount();
  });
});
