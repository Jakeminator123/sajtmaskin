// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth/auth-store", () => ({
  useAuthStore: { getState: () => store },
}));

import {
  readCampaignClaimPending,
  writeCampaignClaimPending,
  type CampaignRegisterResume,
} from "./campaign-account";
import {
  queueCampaignRegisterResume,
  requireCampaignRegistration,
  useCampaignRegisterGate,
  useCampaignRegisterResume,
} from "./campaign-register-gate";

const download: CampaignRegisterResume = { intent: "download", chatId: "chat_1", versionId: "ver_1" };
const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

/** Åtgärderna som byggaren rapporterade som återupptagna (trattmätningen 2026-12-08). */
function reportedResumes(): string[] {
  return fetchMock.mock.calls.map((call) => {
    const [url, init] = call as unknown as [string, RequestInit];
    expect(url).toBe("/api/kostnadsfri/claim");
    const body = JSON.parse(String(init.body)) as { action: string; intent: string };
    expect(body.action).toBe("resumed");
    return body.intent;
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockClear();
  cleanup();
  useCampaignRegisterGate.setState({ request: null, resume: null });
  window.localStorage.clear();
  store.user = null;
});

// Ägarbeslut 2026-12-08: «Ladda hem eller publicera – så ska man få regga sig som kund».
describe("requireCampaignRegistration", () => {
  it("öppnar registreringen för ett osparat kampanjkonto i stället för åtgärden", () => {
    store.user = { id: "user_campaign", provider: "kostnadsfri" };

    expect(requireCampaignRegistration(download)).toBe(true);
    expect(useCampaignRegisterGate.getState().request).toEqual(download);
  });

  it.each([
    ["eget e-postkonto", { id: "u", provider: "email" }],
    ["Google-konto", { id: "u", provider: "google" }],
    ["admin", { id: "admin", provider: "email", isAdmin: true }],
    ["sparat kampanjkonto", { id: "u", provider: "kostnadsfri_claimed" }],
    ["gäst", null],
  ])("låter %s fortsätta som förut", (_label, user) => {
    store.user = user;

    expect(requireCampaignRegistration(download)).toBe(false);
    expect(useCampaignRegisterGate.getState().request).toBeNull();
  });
});

describe("sparbegäran bär åtgärden över en omdirigering", () => {
  it("läser tillbaka åtgärden och tappar en ogiltig", () => {
    writeCampaignClaimPending({ slug: "inbjudan-a", campaignUserId: "user_campaign", resume: download });
    expect(readCampaignClaimPending()).toEqual({
      slug: "inbjudan-a",
      campaignUserId: "user_campaign",
      resume: download,
    });

    window.localStorage.setItem(
      "sajtmaskin:kampanjkonto-spara",
      JSON.stringify({ slug: "inbjudan-a", campaignUserId: "user_campaign", resume: { intent: "pay" } }),
    );
    expect(readCampaignClaimPending()).toEqual({ slug: "inbjudan-a", campaignUserId: "user_campaign" });
  });
});

describe("useCampaignRegisterResume", () => {
  type Props = { chatId: string | null; activeVersionId?: string | null; known?: string[] };
  function setup(
    chatId: string | null,
    activeVersionId: string | null = "ver_active",
    known: string[] = ["ver_active", "ver_old", "ver_1"],
  ) {
    const onGithub = vi.fn();
    const onPublish = vi.fn();
    const view = renderHook(
      (props: Props) =>
        useCampaignRegisterResume({
          chatId: props.chatId,
          activeVersionId: props.activeVersionId === undefined ? activeVersionId : props.activeVersionId,
          knownVersionIds: new Set(props.known ?? known),
          onGithub,
          onPublish,
        }),
      { initialProps: { chatId } as Props },
    );
    return { onGithub, onPublish, view };
  }

  it("startar nedladdningen av den version kunden valde, en gång", () => {
    const clicks: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicks.push(this.getAttribute("href") ?? "");
      });
    try {
      const { view } = setup("chat_1");
      act(() => queueCampaignRegisterResume(download));
      view.rerender({ chatId: "chat_1" });

      expect(clicks).toHaveLength(1);
      expect(clicks[0]).toContain("/chat_1/versions/ver_1/download?format=zip");
      expect(useCampaignRegisterGate.getState().resume).toBeNull();
      expect(reportedResumes()).toEqual(["download"]);
    } finally {
      click.mockRestore();
    }
  });

  it("öppnar publiceringen först när byggaren har en chatt", () => {
    const { onPublish, onGithub, view } = setup(null);
    act(() => queueCampaignRegisterResume({ intent: "publish", chatId: "chat_1", versionId: null }));
    expect(onPublish).not.toHaveBeenCalled();

    expect(reportedResumes()).toEqual([]);

    view.rerender({ chatId: "chat_1" });
    expect(onPublish).toHaveBeenCalledTimes(1);
    expect(onPublish).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_active" });
    expect(onGithub).not.toHaveBeenCalled();
    view.rerender({ chatId: "chat_1" });
    expect(onPublish).toHaveBeenCalledTimes(1);
    expect(reportedResumes()).toEqual(["publish"]);
  });

  it("publicerar versionen kunden valde, inte den som är aktiv efter omladdningen", () => {
    const { onPublish } = setup("chat_1");
    act(() => queueCampaignRegisterResume({ intent: "publish", chatId: "chat_1", versionId: "ver_old" }));

    expect(onPublish).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_old" });
  });

  it("väntar med publiceringen tills byggaren har läst in versionerna", () => {
    const { onPublish, view } = setup("chat_1", null, []);
    act(() => queueCampaignRegisterResume({ intent: "publish", chatId: "chat_1", versionId: "ver_old" }));
    expect(onPublish).not.toHaveBeenCalled();
    expect(useCampaignRegisterGate.getState().resume).not.toBeNull();

    // Bara chattens senaste version är känd: den valda versionen finns inte i
    // listan än, och byggaren skulle nolla valet.
    view.rerender({ chatId: "chat_1", activeVersionId: "ver_latest", known: [] });
    expect(onPublish).not.toHaveBeenCalled();
    expect(useCampaignRegisterGate.getState().resume).not.toBeNull();

    view.rerender({ chatId: "chat_1", activeVersionId: "ver_latest", known: ["ver_latest", "ver_old"] });
    expect(onPublish).toHaveBeenCalledTimes(1);
    expect(onPublish).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_old" });
  });

  it("öppnar publiceringen av den aktiva versionen utan att vänta på listan", () => {
    const { onPublish } = setup("chat_1", "ver_latest", []);
    act(() => queueCampaignRegisterResume({ intent: "publish", chatId: "chat_1", versionId: "ver_latest" }));

    expect(onPublish).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_latest" });
  });

  it("startar inte publiceringen när en annan chatt är öppen", () => {
    const { onPublish, onGithub } = setup("chat_2");
    act(() => queueCampaignRegisterResume({ intent: "publish", chatId: "chat_1", versionId: "ver_1" }));

    expect(onPublish).not.toHaveBeenCalled();
    expect(onGithub).not.toHaveBeenCalled();
    expect(useCampaignRegisterGate.getState().resume).toBeNull();
    expect(reportedResumes()).toEqual([]);
  });

  it("öppnar GitHub-exporten för exakt den version kunden valde", () => {
    const { onGithub, onPublish } = setup("chat_1");
    act(() => queueCampaignRegisterResume({ intent: "github", chatId: "chat_1", versionId: "ver_old" }));

    expect(onGithub).toHaveBeenCalledTimes(1);
    expect(onGithub).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_old" });
    expect(onPublish).not.toHaveBeenCalled();
    expect(reportedResumes()).toEqual(["github"]);
  });

  it("öppnar GitHub-exporten av den aktiva versionen när ingen version sparades", () => {
    const { onGithub } = setup("chat_1");
    act(() => queueCampaignRegisterResume({ intent: "github", chatId: "chat_1", versionId: null }));

    expect(onGithub).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_active" });
  });

  it("öppnar efter Google eller e-postverifiering exporten ur sparbegäran med samma version", () => {
    writeCampaignClaimPending({
      slug: "inbjudan-a",
      campaignUserId: "user_campaign",
      resume: { intent: "github", chatId: "chat_1", versionId: "ver_old" },
    });
    const { onGithub } = setup("chat_1");
    const pending = readCampaignClaimPending();
    act(() => queueCampaignRegisterResume(pending!.resume!));

    expect(onGithub).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_old" });
  });
});
