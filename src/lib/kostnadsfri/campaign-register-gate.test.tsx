// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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

afterEach(() => {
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
  function setup(chatId: string | null) {
    const onGithub = vi.fn();
    const onPublish = vi.fn();
    const view = renderHook(
      (props: { chatId: string | null }) =>
        useCampaignRegisterResume({ chatId: props.chatId, activeVersionId: "ver_active", onGithub, onPublish }),
      { initialProps: { chatId } },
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
    } finally {
      click.mockRestore();
    }
  });

  it("öppnar publiceringen först när byggaren har en chatt", () => {
    const { onPublish, onGithub, view } = setup(null);
    act(() => queueCampaignRegisterResume({ intent: "publish", chatId: "chat_1", versionId: null }));
    expect(onPublish).not.toHaveBeenCalled();

    view.rerender({ chatId: "chat_1" });
    expect(onPublish).toHaveBeenCalledTimes(1);
    expect(onGithub).not.toHaveBeenCalled();
    view.rerender({ chatId: "chat_1" });
    expect(onPublish).toHaveBeenCalledTimes(1);
  });

  it("öppnar GitHub-exporten", () => {
    const { onGithub, onPublish } = setup("chat_1");
    act(() => queueCampaignRegisterResume({ intent: "github", chatId: "chat_1", versionId: "ver_1" }));

    expect(onGithub).toHaveBeenCalledTimes(1);
    expect(onPublish).not.toHaveBeenCalled();
  });
});
