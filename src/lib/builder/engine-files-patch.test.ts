import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeQuickEditHardError,
  patchEngineChatFile,
  QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE,
  quickEditChatFiles,
} from "./engine-files-patch";

type FetchCall = { url: string; method: string; body: Record<string, unknown> | null };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("engine-files-patch · Fast Edit Lane", () => {
  let calls: FetchCall[];

  beforeEach(() => {
    calls = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Records every fetch and routes the response via `handler` (may throw to simulate a network error). */
  function stubFetch(handler: (call: FetchCall) => Response): void {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: FetchCall = {
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      };
      calls.push(call);
      return handler(call);
    });
    vi.stubGlobal("fetch", fetchMock);
  }

  const calledQuickEdit = () => calls.some((c) => c.url.endsWith("/quick-edit"));
  const calledFilesPatch = () =>
    calls.some((c) => c.method === "PATCH" && c.url.endsWith("/files"));

  it("keeps a saved edit successful when preview fails, without an in-place retry", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
    stubFetch(() => jsonResponse({
      ok: true, versionId: "saved_1", changedFiles: ["app/page.tsx"],
      previewUrl: null, previewError: "host boot failed",
    }));

    const result = await patchEngineChatFile({
      chatId: "chat_1", versionId: "ver_3", fileName: "app/page.tsx", content: "next",
    });

    expect(result).toMatchObject({ ok: true, versionId: "saved_1", previewError: "host boot failed" });
    expect(calls).toHaveLength(1);
    expect(calledQuickEdit()).toBe(true);
    expect(calledFilesPatch()).toBe(false);
  });

  it("gives an integration build a Swedish next step", () => {
    expect(describeQuickEditHardError({ reason: "integrations_base", error: "internal English" }))
      .toBe("Den här versionen har integrationer. Be om ändringen i byggchatten så att den verifieras före publicering.");
  });

  describe("FINDING #1 — stale-base signal threading", () => {
    it("forwards engineLatestKnownVersionId into the quick-edit request body", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
      stubFetch((call) => {
        if (call.url.endsWith("/quick-edit")) {
          return jsonResponse({ ok: true, versionId: "ver_3_1", changedFiles: ["app/page.tsx"] });
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
        engineLatestKnownVersionId: "ver_3",
      });

      expect(result.ok).toBe(true);
      const quickEditCall = calls.find((c) => c.url.endsWith("/quick-edit"));
      expect(quickEditCall?.body).toMatchObject({
        baseVersionId: "ver_3",
        engineLatestKnownVersionId: "ver_3",
        ops: [{ kind: "replace_content", path: "app/page.tsx", content: "next" }],
      });
    });

    it("omits engineLatestKnownVersionId from the body when no caller provides one", async () => {
      stubFetch(() => jsonResponse({ ok: true, versionId: "v", changedFiles: [] }));

      const result = await quickEditChatFiles({
        chatId: "chat_1",
        baseVersionId: "ver_3",
        ops: [{ kind: "replace_content", path: "a.tsx", content: "x" }],
      });

      expect(result.ok).toBe(true);
      expect(calls[0]?.body).not.toHaveProperty("engineLatestKnownVersionId");
    });
  });

  describe("FINDING #5 — no silent in-place fallback on hard failures", () => {
    it("surfaces the 409 stale_base_version as a hard error without falling back to in-place PATCH", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
      stubFetch((call) => {
        if (call.url.endsWith("/quick-edit")) {
          return jsonResponse(
            { ok: false, error: "stale_base_version", serverPreferredVersionId: "ver_4" },
            409,
          );
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
        engineLatestKnownVersionId: "ver_3",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain("nyare version");
      expect(calledFilesPatch()).toBe(false);
    });

    it("surfaces a quick-edit decline (no_match) as a hard error without falling back", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
      stubFetch((call) => {
        if (call.url.endsWith("/quick-edit")) {
          return jsonResponse({ ok: false, reason: "no_match", error: "No match found." }, 422);
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe("No match found.");
      expect(calledFilesPatch()).toBe(false);
    });

    it("surfaces a network error as a hard error without falling back", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
      stubFetch((call) => {
        if (call.url.endsWith("/quick-edit")) {
          throw new TypeError("Failed to fetch");
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
      });

      expect(result.ok).toBe(false);
      expect(calls.filter((c) => c.url.endsWith("/quick-edit")).length).toBe(1);
      expect(calledFilesPatch()).toBe(false);
    });

    it("falls back to in-place PATCH ONLY when the base is an F3 integrations version", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
      stubFetch((call) => {
        if (call.url.endsWith("/quick-edit")) {
          return jsonResponse(
            {
              ok: false,
              reason: "integrations_base",
              error: "Quick edit is not supported on an F3/integrations version.",
            },
            422,
          );
        }
        if (call.url.endsWith("/files") && call.method === "PATCH") {
          return jsonResponse({ ok: true });
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_f3",
        fileName: "app/page.tsx",
        content: "next",
      });

      expect(result.ok).toBe(true);
      const patchCall = calls.find((c) => c.method === "PATCH" && c.url.endsWith("/files"));
      expect(patchCall?.body).toMatchObject({
        versionId: "ver_f3",
        fileName: "app/page.tsx",
        content: "next",
      });
    });
  });

  describe("syntax guard opt-out is caller-controlled, not hardcoded", () => {
    it("keeps the syntax guard ON by default (no guardSyntax in the request body)", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
      stubFetch((call) => {
        if (call.url.endsWith("/quick-edit")) {
          return jsonResponse({ ok: true, versionId: "ver_3_1", changedFiles: ["app/page.tsx"] });
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
      });

      expect(result.ok).toBe(true);
      const quickEditCall = calls.find((c) => c.url.endsWith("/quick-edit"));
      expect(quickEditCall?.body).not.toHaveProperty("guardSyntax");
    });

    it("forwards guardSyntax: false only when the caller opts out (human-authored save)", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
      stubFetch((call) => {
        if (call.url.endsWith("/quick-edit")) {
          return jsonResponse({ ok: true, versionId: "ver_3_1", changedFiles: ["app/page.tsx"] });
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
        guardSyntax: false,
      });

      expect(result.ok).toBe(true);
      const quickEditCall = calls.find((c) => c.url.endsWith("/quick-edit"));
      expect(quickEditCall?.body).toMatchObject({ guardSyntax: false });
    });
  });

  describe("flag off / success", () => {
    it("goes straight to in-place PATCH and never calls /quick-edit when the lane is disabled", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "");
      stubFetch((call) => {
        if (call.url.endsWith("/files") && call.method === "PATCH") {
          return jsonResponse({ ok: true });
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
        engineLatestKnownVersionId: "ver_3",
      });

      expect(result.ok).toBe(true);
      expect(calledQuickEdit()).toBe(false);
      expect(calledFilesPatch()).toBe(true);
    });

    it("shows the calm build-in-progress text, never the bare token, when the in-place save meets a running build", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "");
      stubFetch((call) => {
        if (call.url.endsWith("/files") && call.method === "PATCH") {
          // The chat lock's own 409 body (`chatGenerationLockFailureResponse("held")`).
          return jsonResponse({
            error: "generation_in_progress", reason: "generation_in_progress",
            message: "En generation pågår redan för den här sajten. Vänta tills den är klar.", chatId: "chat_1",
          }, 409);
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
      });

      expect(result).toEqual({ ok: false, error: QUICK_EDIT_BUILD_IN_PROGRESS_MESSAGE });
    });

    it("returns the new minor versionId and preview metadata on quick-edit success", async () => {
      vi.stubEnv("NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT", "1");
      stubFetch((call) => {
        if (call.url.endsWith("/quick-edit")) {
          return jsonResponse({
            ok: true,
            versionId: "ver_3_1",
            changedFiles: ["app/page.tsx"],
            previewUrl: "https://preview.example/ver_3_1",
            previewSessionId: "sess_1",
            lifecycleToken: "life_1",
            previewMode: "patched",
          });
        }
        throw new Error(`Unexpected fetch: ${call.method} ${call.url}`);
      });

      const result = await patchEngineChatFile({
        chatId: "chat_1",
        versionId: "ver_3",
        fileName: "app/page.tsx",
        content: "next",
        engineLatestKnownVersionId: "ver_3",
      });

      expect(result).toMatchObject({
        ok: true,
        versionId: "ver_3_1",
        previewUrl: "https://preview.example/ver_3_1",
        previewSessionId: "sess_1",
        lifecycleToken: "life_1",
        previewMode: "patched",
      });
      expect(calledFilesPatch()).toBe(false);
    });
  });
});
