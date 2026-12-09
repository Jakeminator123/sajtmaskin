// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAMPAIGN_CLAIM_MARKER_COOKIE,
  KOSTNADSFRI_CAMPAIGN_PROVIDER,
  readCampaignClaimPending,
  writeCampaignClaimPending,
} from "@/lib/kostnadsfri/campaign-account";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const store = vi.hoisted(() => ({
  user: { id: "user_own", provider: "google" } as unknown,
  fetchUser: vi.fn(async () => undefined),
}));
const mutate = vi.hoisted(() => vi.fn());
const authModalProps = vi.hoisted(() => vi.fn());

vi.mock("sonner", () => ({ toast }));
vi.mock("swr", () => ({ useSWRConfig: () => ({ mutate }) }));
vi.mock("@/components/auth/auth-modal", () => ({
  AuthModal: (props: Record<string, unknown>) => {
    authModalProps(props);
    return null;
  },
}));
vi.mock("@/lib/auth/auth-store", () => {
  const useAuthStore = (selector: (state: typeof store) => unknown) => selector(store);
  useAuthStore.getState = () => store;
  return { useAuthStore };
});
vi.mock("@/lib/builder/pending-builder-draft", () => ({
  currentBuilderReturnTo: () => "/builder",
}));

import {
  requireCampaignRegistration,
  useCampaignRegisterGate,
} from "@/lib/kostnadsfri/campaign-register-gate";
import { CampaignAccountBanner } from "./campaign-account-banner";

function respond(status: number, body: unknown = {}) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function pendingStillSet(): boolean {
  return readCampaignClaimPending() !== null;
}

beforeEach(() => {
  writeCampaignClaimPending({ slug: "inbjudan-a", campaignUserId: "user_campaign" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.localStorage.clear();
  useCampaignRegisterGate.setState({ request: null, resume: null });
});

describe("CampaignAccountBanner — slutför sparandet", () => {
  it.each([
    ["nätverksfel", () => Promise.reject(new TypeError("Failed to fetch")), "Kontot kunde inte sparas just nu."],
    ["500", () => Promise.resolve(respond(500, { error: "Kontot kunde inte sparas just nu." })), "Kontot kunde inte sparas just nu."],
    [
      "pågående generering",
      () =>
        Promise.resolve(
          respond(503, {
            error: "En generering pågår fortfarande. Försök igen när den är klar.",
            code: "generation_in_progress",
          }),
        ),
      "En generering pågår fortfarande. Försök igen när den är klar.",
    ],
  ])("behåller sparandet och låter kunden försöka igen efter %s", async (_label, firstAttempt, message) => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(firstAttempt)
      .mockResolvedValueOnce(respond(200, { success: true, projects: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    render(<CampaignAccountBanner />);

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.error.mock.calls[0]?.[0]).toBe(message);
    expect(pendingStillSet()).toBe(true);
    const [, options] = toast.error.mock.calls[0] as [string, { action: { onClick: () => void } }];
    act(() => options.action.onClick());

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(pendingStillSet()).toBe(false);
    expect(store.fetchUser).toHaveBeenCalled();
  });

  it("släpper sparandet när servern nekar det", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(respond(409, { error: "Inbjudan är redan sparad till ett konto." })),
    );

    render(<CampaignAccountBanner />);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Inbjudan är redan sparad till ett konto."),
    );
    expect(pendingStillSet()).toBe(false);
  });

  it("behåller sparandet efter 401 så att inloggningen kan försöka igen", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(respond(401, { error: "Du måste vara inloggad." })));

    render(<CampaignAccountBanner />);

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(pendingStillSet()).toBe(true);
    expect(toast.error.mock.calls[0]?.[1]).toMatchObject({ action: { label: "Försök igen" } });
  });

  it("anropar complete från serverns markörcookie när localStorage saknas", async () => {
    window.localStorage.clear();
    document.cookie = `${CAMPAIGN_CLAIM_MARKER_COOKIE}=1; path=/`;
    const fetchMock = vi.fn().mockResolvedValue(respond(200, { success: true, projects: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    render(<CampaignAccountBanner />);

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(document.cookie).not.toContain(CAMPAIGN_CLAIM_MARKER_COOKIE);
  });
});

// Ägarbeslut 2026-12-08: «Ladda hem eller publicera – så ska man få regga sig som kund».
// Raden «Spara kontot» / «Dölj» är borta; registreringen öppnas av åtgärden.
describe("CampaignAccountBanner — registrering vid nedladdning och publicering", () => {
  const ownAccount = store.user;
  const campaignAccount = { id: "user_campaign", provider: KOSTNADSFRI_CAMPAIGN_PROVIDER };

  beforeEach(() => {
    window.localStorage.clear();
    store.user = campaignAccount;
  });

  afterEach(() => {
    store.user = ownAccount;
  });

  it("visar ingen spara-rad i byggaren", () => {
    const view = render(<CampaignAccountBanner />);

    expect(view.container.innerHTML).toBe("");
    expect(view.queryByRole("region", { name: "Spara kontot" })).toBeNull();
    expect(view.queryByRole("button", { name: "Spara kontot" })).toBeNull();
    expect(view.queryByRole("button", { name: "Dölj" })).toBeNull();
    expect(authModalProps).not.toHaveBeenCalled();
  });

  it.each([
    ["download", "Registrera dig för att ladda ner"],
    ["publish", "Registrera dig för att publicera"],
    ["github", "Registrera dig för att exportera"],
  ] as const)("öppnar «%s» som registrering och sparar åtgärden", async (intent, heading) => {
    const fetchMock = vi.fn().mockResolvedValue(respond(200, { success: true, slug: "inbjudan-a" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CampaignAccountBanner />);

    act(() => {
      expect(requireCampaignRegistration({ intent, chatId: "chat_1", versionId: "ver_1" })).toBe(true);
    });

    await waitFor(() => expect(authModalProps).toHaveBeenCalled());
    // The other call is the builder time sent before the box opens (trattloggen).
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/kostnadsfri/claim")).toHaveLength(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/kostnadsfri/claim");
    expect(JSON.parse(String(init.body))).toEqual({ action: "start", intent });
    expect(authModalProps.mock.lastCall?.[0]).toMatchObject({
      isOpen: true,
      defaultMode: "register",
      campaignProject: true,
      purpose: { register: heading },
    });
    expect(readCampaignClaimPending()).toEqual({
      slug: "inbjudan-a",
      campaignUserId: "user_campaign",
      resume: { intent, chatId: "chat_1", versionId: "ver_1" },
    });
  });

  it("visar serverns besked och ingen ruta när registreringen inte kan starta", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(respond(409, { error: "Öppna inbjudan igen." })),
    );
    render(<CampaignAccountBanner />);

    act(() => {
      requireCampaignRegistration({ intent: "download", chatId: "chat_1", versionId: "ver_1" });
    });

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Öppna inbjudan igen."));
    expect(authModalProps).not.toHaveBeenCalled();
    expect(useCampaignRegisterGate.getState().request).toBeNull();
  });

  it("fortsätter med åtgärden när projekten har flyttats till kundens konto", async () => {
    const resume = { intent: "publish" as const, chatId: "chat_1", versionId: "ver_1" };
    writeCampaignClaimPending({ slug: "inbjudan-a", campaignUserId: "user_campaign", resume });
    store.user = ownAccount;
    const fetchMock = vi.fn().mockResolvedValue(respond(200, { success: true, projects: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    render(<CampaignAccountBanner />);

    await waitFor(() => expect(useCampaignRegisterGate.getState().resume).toEqual(resume));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ action: "complete", intent: "publish" });
    expect(toast.success).toHaveBeenCalledWith(
      "Du är registrerad och sajten finns på ditt konto. Nu kan du publicera.",
    );
    expect(pendingStillSet()).toBe(false);
  });

  it("fortsätter inte med åtgärden när servern nekar flytten", async () => {
    writeCampaignClaimPending({
      slug: "inbjudan-a",
      campaignUserId: "user_campaign",
      resume: { intent: "download", chatId: "chat_1", versionId: "ver_1" },
    });
    store.user = ownAccount;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(respond(409, { error: "Inbjudan är redan sparad till ett konto." })),
    );

    render(<CampaignAccountBanner />);

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(useCampaignRegisterGate.getState().resume).toBeNull();
  });
});

// Trattloggen (2026-12-08): byggaren rapporterar att den visades och tiden i den.
// Registreringens steg skriver servern (`/api/kostnadsfri/claim`), inte banderollen.
describe("CampaignAccountBanner — trattloggen", () => {
  it("rapporterar att byggaren visades när sidan lämnas", () => {
    const ownAccount = store.user;
    store.user = { id: "user_campaign", provider: KOSTNADSFRI_CAMPAIGN_PROVIDER };
    window.localStorage.clear();
    const fetchMock = vi.fn().mockResolvedValue(respond(204));
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(<CampaignAccountBanner />);
      act(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("/api/kostnadsfri/steg");
      expect(init.keepalive).toBe(true);
      const body = JSON.parse(String(init.body));
      expect(body.visitId).toMatch(/^[a-f0-9]{32}$/);
      expect(body.events[0]).toEqual({ event: "byggare-visad" });
      for (const { event } of body.events) expect(["byggare-visad", "byggare-tid"]).toContain(event);
    } finally {
      store.user = ownAccount;
    }
  });

  // Granskningsfynd på #2021: den som loggar in i rutan byter session, och då
  // nekar servern byggarens händelser. Tiden måste gå innan rutan öppnas.
  it("skickar tiden i byggaren när registreringsrutan öppnas, före ett byte av inloggning", async () => {
    const ownAccount = store.user;
    store.user = { id: "user_campaign", provider: KOSTNADSFRI_CAMPAIGN_PROVIDER };
    window.localStorage.clear();
    let clock = 1_000;
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/kostnadsfri/claim" ? respond(200, { success: true, slug: "inbjudan-a" }) : respond(204),
    );
    vi.stubGlobal("fetch", fetchMock);
    const builderTimes = () =>
      fetchMock.mock.calls
        .filter(([url]) => url === "/api/kostnadsfri/steg")
        .flatMap((call) => JSON.parse(String((call as unknown as [string, RequestInit])[1].body)).events)
        .filter((item: { event: string }) => item.event === "byggare-tid") as Array<{ value: number }>;
    try {
      render(<CampaignAccountBanner />);
      clock = 61_000;
      act(() => {
        requireCampaignRegistration({ intent: "download", chatId: "chat_1", versionId: "ver_1" });
      });

      await waitFor(() => expect(authModalProps).toHaveBeenCalled());
      expect(builderTimes()).toEqual([{ event: "byggare-tid", value: 60_000 }]);
      const stegCall = fetchMock.mock.calls.find(([url]) => url === "/api/kostnadsfri/steg");
      expect((stegCall as unknown as [string, RequestInit])[1].keepalive).toBe(true);
    } finally {
      now.mockRestore();
      store.user = ownAccount;
    }
  });

  it("rapporterar ingenting för ett eget konto", () => {
    window.localStorage.clear();
    const fetchMock = vi.fn().mockResolvedValue(respond(200));
    vi.stubGlobal("fetch", fetchMock);
    render(<CampaignAccountBanner />);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/kostnadsfri/steg")).toBe(false);
  });
});
