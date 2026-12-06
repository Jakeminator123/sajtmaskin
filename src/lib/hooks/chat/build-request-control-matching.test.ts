import { beforeEach, describe, expect, it, vi } from "vitest";

const message = "Bygg kaffebaren";
beforeEach(() => { sessionStorage.clear(); vi.resetModules(); });

async function fixture(legacy = false) {
  const first = await import("./build-request");
  const projectId = crypto.randomUUID();
  const chatId = "own-chat";
  const submitted: Record<string, unknown> = {
    selectedModelTier: "max", enableImageGenerations: true, enableThinking: true,
    enableImageMaterialization: true, ...(legacy ? {} : { blobMediaPreference: true }),
    systemPrompt: "Keep the customer's wording", designThemePreset: "off", themeColors: null,
    scaffoldMode: "manual", scaffoldId: "landing-page", buildMethod: "freeform",
    promptHandoffId: "original-handoff", promptAssistModel: "openai/gpt-5.4",
  };
  const order = first.pendingBuildRequest(`${projectId}:new`, first.buildRequestIntent(message, {
    options: {}, ...submitted, buildIntent: "website",
  }), "/api/engine/chats/stream", { message, meta: { appProjectId: projectId, promptOriginal: message } });
  first.bindPendingBuildChat(order.scope, order.id, chatId);
  const key = `sajtmaskin:pending-build:${order.scope}`;
  vi.resetModules();
  const reloaded = await import("./build-request");
  const current = { ...submitted, scaffoldMode: "auto", scaffoldId: null, promptHandoffId: null,
    enableImageMaterialization: false, blobMediaPreference: true };
  const context = { projectId, chatId };
  const recover = (controls: Record<string, unknown> = current, text = message, options: unknown = {}, extra = {}) =>
    reloaded.restorePendingBuildChoices(`${projectId}:${chatId}`, text, options, controls,
      { scope: order.scope, chatId }, { ...context, ...extra });
  return { order, key, current, recover, reloaded, projectId, chatId };
}

describe("one scoped receipt owns recoverable control defaults", () => {
  it.each([false, true])("reconstructs the exact submitted intent, preserving older receipts: legacy=%s", async legacy => {
    const f = await fixture(legacy);
    const recovered = f.recover();
    expect(recovered?.order.id).toBe(f.order.id);
    expect(f.reloaded.buildRequestIntent(message, { options: {}, ...recovered!.controls, buildIntent: "website" })).toBe(f.order.intent);
    // Repeated offline attempts on the same fresh page keep the same identity.
    expect(f.recover()?.order.id).toBe(f.order.id);
  });
  it.each([
    ["selectedModelTier", "pro"], ["enableImageGenerations", false], ["enableThinking", false],
    ["systemPrompt", "New customer instructions"], ["designThemePreset", "green"],
    ["themeColors", { primary: "new-primary" }], ["buildMethod", "kostnadsfri"],
    ["promptAssistModel", "off"], ["promptHandoffId", "explicit-new-handoff"],
    ["scaffoldMode", "off"], ["scaffoldId", "portfolio"], ["blobMediaPreference", false],
  ])("retains the meaningful change to %s", async (field, value) => {
    const f = await fixture();
    expect(f.recover({ ...f.current, [field as string]: value })).toBeUndefined();
  });
  it("retains explicit Auto and an explicitly selected base version", async () => {
    const f = await fixture();
    expect(f.recover(f.current, message, {}, { scaffoldSelectionChanged: true })).toBeUndefined();
    expect(f.recover(f.current, message, {}, { versionSelection: { id: "selection", versionId: "chosen-version" } })).toBeUndefined();
  });
  it.each(["message", "options", "project", "chat", "closed", "id", "url", "body-message", "body-project", "scope", "intent"])("does not borrow a handoff from an incompatible receipt: %s", async change => {
    const f = await fixture();
    const saved = JSON.parse(sessionStorage.getItem(f.key)!);
    if (change === "id") saved.id = "not-a-build-request-id";
    if (change === "url") saved.url = "/api/engine/chats/other-chat/stream";
    if (change === "body-message") saved.body.meta.promptOriginal = "Another request";
    if (change === "body-project") saved.body.meta.appProjectId = "another-project";
    if (change === "scope") saved.scope = "another-project:new";
    if (change === "intent") saved.intent = "not-json";
    sessionStorage.setItem(f.key, JSON.stringify(saved));
    if (change === "closed") f.reloaded.finishBuildRequest(f.order.scope, f.order.id);
    expect(f.recover(f.current, change === "message" ? "A new message" : message,
      change === "options" ? { attachmentPrompt: "New material" } : {},
      change === "project" ? { projectId: "another-project" } : change === "chat" ? { chatId: "other-chat" } : {})).toBeUndefined();
  });
  it("does not infer a legacy materializer's raw customer preference from false", async () => {
    const f = await fixture(true);
    const saved = JSON.parse(sessionStorage.getItem(f.key)!);
    const intent = JSON.parse(saved.intent);
    intent[1].enableImageMaterialization = false;
    saved.intent = JSON.stringify(intent);
    sessionStorage.setItem(f.key, JSON.stringify(saved));
    expect(f.recover({ ...f.current, enableImageMaterialization: true })).toBeUndefined();
  });
  it("recovers a legacy enabled image flag only while the customer's preference is unchanged", async () => {
    const f = await fixture(true);
    const current = { ...f.current, enableImageGenerations: false, imageGenerationPreference: true };
    const recovered = f.recover(current);
    expect(recovered?.order.id).toBe(f.order.id);
    expect(f.reloaded.buildRequestIntent(message, { options: {}, ...recovered!.controls, buildIntent: "website" })).toBe(f.order.intent);
    expect(f.recover({ ...current, imageGenerationPreference: false })).toBeUndefined();
  });
  it("keeps an older raw instruction intent when the request and persisted instruction are trim-equivalent", async () => {
    const f = await fixture();
    const saved = JSON.parse(sessionStorage.getItem(f.key)!);
    const intent = JSON.parse(saved.intent);
    intent[1].systemPrompt = `  ${intent[1].systemPrompt} \n`;
    saved.intent = JSON.stringify(intent);
    sessionStorage.setItem(f.key, JSON.stringify(saved));
    const recovered = f.recover();
    expect(recovered?.order.id).toBe(f.order.id);
    expect(f.reloaded.buildRequestIntent(message, { options: {}, ...recovered!.controls, buildIntent: "website" })).toBe(saved.intent);
  });
  it("does not overwrite explicit new Byggval while recovering another lost control", async () => {
    const f = await fixture();
    const choices = await import("@/lib/builder/init-build-choices");
    choices.setCurrentInitBuildChoices({ ...choices.getCurrentInitBuildChoices(), pageCount: 7 });
    expect(f.recover()).toBeUndefined();
    expect(choices.getCurrentInitBuildChoices().pageCount).toBe(7);
  });
});
