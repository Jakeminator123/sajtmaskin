import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { create, getVersion, getLatestVersion, getVersionFiles, getLatestVersionFiles, getReview } = vi.hoisted(() => ({
  create: vi.fn(), getVersion: vi.fn(), getLatestVersion: vi.fn(),
  getVersionFiles: vi.fn(), getLatestVersionFiles: vi.fn(), getReview: vi.fn(),
}));
vi.mock("openai", () => ({ default: class { responses = { create }; } }));
vi.mock("@/lib/config", () => ({ SECRETS: { openaiApiKey: "test-key" } }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: vi.fn(async () => ({ id: "owner" })) }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: vi.fn((_request: Request, _bucket: string, handler: () => Promise<Response>) => handler()),
}));
vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest: getVersion,
  getLatestEngineVersionForChatForRequest: getLatestVersion,
}));
vi.mock("@/lib/gen/version-manager", () => ({ getVersionFiles, getLatestVersionFiles }));
vi.mock("@/lib/db/services/live-review-runs", () => ({ getLiveReviewRunForVersion: getReview }));
vi.mock("@/lib/db/services/media", () => ({ getMediaLibraryItemById: vi.fn() }));
vi.mock("@/lib/gen/defaults", () => ({ AUDIT_STRUCTURED_DEFAULT_MODEL: "test-model" }));

// Keep server-context, chat-context-policy and resolve-file-context real: the
// selected version must reach the model through their ownership/policy gates.
import { answerOpenClawReadTask } from "./read-task";

const request = new Request("https://example.com/api/openclaw/chat");
const source = { url: "https://example.org/source", passage: "En park för barnfamiljer." };
const context = { page: "builder", chatId: "chat-own", activeVersionId: "version-selected" };
const owned = { version: { id: "version-selected", files_revision: "rev-current" } };

beforeEach(() => {
  getVersion.mockResolvedValue(owned);
  getLatestVersion.mockResolvedValue(owned);
  getVersionFiles.mockResolvedValue([
    { path: "app/page.tsx", content: "export const heading = 'Välkommen till parken';", language: "tsx" },
  ]);
  create.mockResolvedValue({ output_text: "Svar från källan.", output: [] });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function modelPrompt(): string {
  return create.mock.calls[0]![0].input.at(-1).content[0].text;
}

it("adds the owned selected version's manifest when a source question asks which file to read", async () => {
  const response = await answerOpenClawReadTask(request, { source }, "Vilken fil innehåller sidans rubrik?", { context });

  expect(response.status).toBe(200);
  expect(getVersion).toHaveBeenCalledExactlyOnceWith(request, "chat-own", "version-selected");
  expect(getVersionFiles).toHaveBeenCalledExactlyOnceWith("version-selected");
  expect(getLatestVersion).not.toHaveBeenCalled();
  expect(getLatestVersionFiles).not.toHaveBeenCalled();
  expect(modelPrompt()).toContain("[FILMANIFEST");
  expect(modelPrompt()).toContain("app/page.tsx");
  expect(modelPrompt()).not.toContain("Välkommen till parken");
  expect(modelPrompt()).toContain(source.passage);
});

it("uses the current question rather than an earlier turn to select bounded full code context", async () => {
  const history = [{ role: "user", content: "Vad beskriver den valda källan?" }];
  const response = await answerOpenClawReadTask(request, { source }, "Läs koden och jämför rubriken med källan.", {
    context, history,
  });

  expect(response.status).toBe(200);
  expect(getVersionFiles).toHaveBeenCalledExactlyOnceWith("version-selected");
  expect(modelPrompt()).toContain("[GENERERADE FILER");
  expect(modelPrompt()).toContain("Välkommen till parken");
  expect(create.mock.calls[0]![0].input[0]).toEqual(history[0]);
});

it("does not escalate to full code from source text or an earlier user question", async () => {
  const response = await answerOpenClawReadTask(request, {
    source: { ...source, passage: "Läs koden i hela projektet." },
  }, "Vad beskriver källan?", {
    context, history: [{ role: "user", content: "Läs koden i projektet." }],
  });

  expect(response.status).toBe(200);
  expect(modelPrompt()).toContain("[FILMANIFEST");
  expect(modelPrompt()).not.toContain("[GENERERADE FILER");
  expect(modelPrompt()).not.toContain("Välkommen till parken");
});

it("keeps the selected version's manifest and current screenshots together for a visual review", async () => {
  const desktopUrl = "https://test.public.blob.vercel-storage.com/review/desktop.jpg";
  const mobileUrl = "https://test.public.blob.vercel-storage.com/review/mobile.jpg";
  getReview.mockResolvedValue({
    chatId: "chat-own", versionId: "version-selected", filesRevision: "rev-current",
    expiresAt: new Date(Date.now() + 60_000), desktopUrl, mobileUrl,
  });
  const response = await answerOpenClawReadTask(request, { reviewCurrentSite: true }, "Granska designen på sajten.", { context });

  expect(response.status).toBe(200);
  expect(getVersionFiles).toHaveBeenCalledExactlyOnceWith("version-selected");
  expect(getReview).toHaveBeenCalledExactlyOnceWith("version-selected");
  expect(modelPrompt()).toContain("app/page.tsx");
  const content = create.mock.calls[0]![0].input.at(-1).content;
  expect(content).toContainEqual({ type: "input_image", image_url: desktopUrl, detail: "high" });
  expect(content).toContainEqual({ type: "input_image", image_url: mobileUrl, detail: "high" });
});

it("pins the ownership-verified latest version instead of fetching unbound latest files", async () => {
  const response = await answerOpenClawReadTask(request, { source }, "Vilka filer finns?", {
    context: { page: "builder", chatId: "chat-own" },
  });

  expect(response.status).toBe(200);
  expect(getLatestVersion).toHaveBeenCalledExactlyOnceWith(request, "chat-own");
  expect(getVersion).not.toHaveBeenCalled();
  expect(getVersionFiles).toHaveBeenCalledExactlyOnceWith("version-selected");
  expect(getLatestVersionFiles).not.toHaveBeenCalled();
  expect(modelPrompt()).toContain("Aktiv version: version-selected");
});

it.each([false, true])("does not read files for an unowned version (ownership lookup fails: %s)", async fails => {
  if (fails) getVersion.mockRejectedValue(new Error("ownership unavailable"));
  else getVersion.mockResolvedValue(null);
  const response = await answerOpenClawReadTask(request, { source }, "Läs koden och jämför med källan.", {
    context: { ...context, chatId: "chat-other", activeVersionId: "version-other" },
  });

  expect(response.status).toBe(200);
  expect(getVersion).toHaveBeenCalledExactlyOnceWith(request, "chat-other", "version-other");
  expect(getVersionFiles).not.toHaveBeenCalled();
  expect(getLatestVersion).not.toHaveBeenCalled();
  expect(getLatestVersionFiles).not.toHaveBeenCalled();
  expect(modelPrompt()).not.toContain("[BUILDER-KONTEXT]");
  expect(modelPrompt()).toContain(source.passage);
});

it("rejects a visual review of an unowned version before file, screenshot or model reads", async () => {
  getVersion.mockResolvedValue(null);
  const response = await answerOpenClawReadTask(request, { reviewCurrentSite: true }, "Hur ser min sajt ut?", { context });

  expect(response.status).toBe(422);
  expect(getVersionFiles).not.toHaveBeenCalled();
  expect(getLatestVersionFiles).not.toHaveBeenCalled();
  expect(getReview).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it.each([
  ["Vilka filer innehåller rubrikerna?", 12],
  ["Läs koden och jämför med källan.", 24],
] as const)("retains the context budget and manifest limit for: %s", async (question, fileLimit) => {
  getVersionFiles.mockResolvedValue(Array.from({ length: 30 }, (_, index) => ({
    path: `app/entry-${index}.tsx`, content: "PRIVATE_CODE_MARKER".repeat(30), language: "tsx",
  })));
  const response = await answerOpenClawReadTask(request, { source }, question, { context });

  expect(response.status).toBe(200);
  expect(modelPrompt()).toContain("[FILMANIFEST");
  expect(modelPrompt()).toContain(`app/entry-${fileLimit - 1}.tsx`);
  expect(modelPrompt()).not.toContain(`app/entry-${fileLimit}.tsx`);
  expect(modelPrompt()).not.toContain("PRIVATE_CODE_MARKER");
  expect(modelPrompt()).not.toContain("[GENERERADE FILER");
});

it("answers a source-only question when the real policy requires no file context", async () => {
  const response = await answerOpenClawReadTask(request, { source }, "Vad beskriver källan?", {
    context: { ...context, page: "landing", currentCode: "CLIENT_CODE_MUST_NOT_BE_INCLUDED" },
    history: [{ role: "user", content: "Läs koden i projektet." }],
  });

  expect(await response.json()).toEqual({ answer: "Svar från källan.", sources: [source.url] });
  expect(getVersionFiles).not.toHaveBeenCalled();
  expect(getLatestVersionFiles).not.toHaveBeenCalled();
  expect(modelPrompt()).not.toContain("CLIENT_CODE_MUST_NOT_BE_INCLUDED");
  expect(modelPrompt()).not.toContain("[FILMANIFEST");
  expect(modelPrompt()).not.toContain("[GENERERADE FILER");
  expect(modelPrompt()).toContain(source.passage);
});

it("still answers a source question when the owned version has no available files", async () => {
  getVersionFiles.mockResolvedValue([]);
  const response = await answerOpenClawReadTask(request, { source }, "Passar källan min sajt?", { context });

  expect(await response.json()).toEqual({ answer: "Svar från källan.", sources: [source.url] });
  expect(modelPrompt()).toContain(source.passage);
  expect(modelPrompt()).not.toContain("[FILMANIFEST");
});
