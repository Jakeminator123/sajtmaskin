import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerBuilderBridge, resetBuilderBridgeForTests } from "@/lib/openclaw/builder-bridge";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { acceptedRegistryReferenceSchema, registryReferenceCustomerOrder } from "@/lib/openclaw/component-proposal";
import type { CarriedSourceImage } from "@/lib/openclaw/source-page";
import type { MessageOptions, SendMessageOutcome } from "@/lib/hooks/chat/types";
import { describeRejectedOutcome, sendViaBuilderBridge } from "./builder-send";
import { UNCONFIRMED_REGISTER_ADDRESS_MESSAGE } from "@/lib/kostnadsfri/register-address-guard";

const logo: CarriedSourceImage = {
  url: "https://store.public.blob.vercel-storage.com/kallbild.jpg",
  filename: "kallbild.jpg",
  mimeType: "image/jpeg",
  pageUrl: "https://www.dg97.se/",
  originalUrl: "https://www.dg97.se/logga.jpg",
  alt: "DG97 - Kontorshotell",
};

/** A builder that takes the turn (or not) and reports what it was handed. */
function builder(accepts: boolean) {
  const sendMessage = vi.fn(async (_message: string, options?: MessageOptions): Promise<SendMessageOutcome> => {
    if (accepts) options?.onTurnAccepted?.();
    return accepts
      ? { status: "started", via: "stream" }
      : { status: "rejected", reason: "stale_base_version", turnRecorded: false };
  });
  registerBuilderBridge({
    getChatId: () => "chat_1",
    getActiveVersionId: () => "v1",
    canSend: () => true,
    sendMessage,
    cancelGeneration: () => undefined,
  });
  return sendMessage;
}

beforeEach(() => useOpenClawStore.setState({ carriedSourceImages: [logo], preparedFill: null }));
afterEach(() => {
  resetBuilderBridgeForTests();
  useOpenClawStore.setState({ carriedSourceImages: [], preparedFill: null });
});

describe("sendViaBuilderBridge — a picture saved from a read page", () => {
  it("preserves a later fill with the same text while an earlier build finishes", async () => {
    const first = { target: "builder.chat.primary" as const, value: "Bygg om startsidan", sourceImageUrls: [logo.url] };
    useOpenClawStore.setState({ scopeKey: "builder::chat_1", preparedFill: first });
    let finish!: () => void;
    const sendMessage = vi.fn(() => new Promise<SendMessageOutcome>((resolve) => {
      finish = () => resolve({ status: "started", via: "stream" });
    }));
    registerBuilderBridge({ getChatId: () => "chat_1", getActiveVersionId: () => "v1", canSend: () => true,
      sendMessage, cancelGeneration: () => undefined });
    const request = sendViaBuilderBridge(first.value);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    const next = { ...first, sourceImageUrls: [] };
    useOpenClawStore.setState({ scopeKey: "builder::chat_2", preparedFill: next });
    finish();
    await request;
    expect(useOpenClawStore.getState().preparedFill).toBe(next);
  });
  it("attaches the saved picture to the agent's order and stops carrying it once the builder has the turn", async () => {
    const sendMessage = builder(true);
    const onAccepted = vi.fn();
    const result = await sendViaBuilderBridge("Byt logga i sidhuvudet till den sparade bilden.", {
      onAccepted, sourceImageUrls: [logo.url],
    });

    expect(result.ok).toBe(true);
    expect(sendMessage.mock.calls[0][1]?.attachments).toEqual([{
      type: "user_file", url: logo.url, filename: "kallbild.jpg", mimeType: "image/jpeg",
      purpose: "bild som kunden valde från https://www.dg97.se/",
    }]);
    // An order with an attachment never takes the prepared-prompt fast lane.
    expect(sendMessage.mock.calls[0][1]?.promptSource).toBeUndefined();
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(useOpenClawStore.getState().carriedSourceImages).toEqual([]);
  });

  it("keeps the picture for the next build when the builder does not take the turn", async () => {
    const sendMessage = builder(false);
    await sendViaBuilderBridge("Byt logga i sidhuvudet.", { sourceImageUrls: [logo.url] });

    expect(sendMessage.mock.calls[0][1]?.attachments).toHaveLength(1);
    expect(useOpenClawStore.getState().carriedSourceImages).toEqual([logo]);
  });

  it.each([
    "Byt färg på knappen till blå.",
    "Bygg ett kontaktkort med ring och mejl, utan formulär eller bilder.",
  ])("leaves the picture waiting when the agent orders «%s»", async (order) => {
    const sendMessage = builder(true);
    await sendViaBuilderBridge(order);

    expect(sendMessage.mock.calls[0][1]).toEqual({ agentAuthored: true });
    expect(useOpenClawStore.getState().carriedSourceImages).toEqual([logo]);
  });

  it("attaches a picture the customer ticked even when the agent's action names none (H10)", async () => {
    useOpenClawStore.setState({ carriedSourceImages: [{ ...logo, chosenForBuild: true }] });
    const sendMessage = builder(true);
    await sendViaBuilderBridge("Lägg in loggan i sidhuvudet.");

    expect(sendMessage.mock.calls[0][1]?.attachments?.map((attachment) => attachment.url)).toEqual([logo.url]);
    expect(useOpenClawStore.getState().carriedSourceImages).toEqual([]);
  });

  it("honours the customer's image ban even when the agent repeats a saved URL and selects it", async () => {
    const sendMessage = builder(true);
    await sendViaBuilderBridge(`Den tidigare loggan var ${logo.url}.`, {
      sourceImageUrls: [logo.url],
      buildOrder: {
        originalCustomerPrompt: `Gör om sidan utan bilder. Det gamla originalet var ${logo.originalUrl}.`,
        agentCustomerTurnId: "c1", agentActionId: "a1",
        references: { files: ["app/page.tsx", logo.url], packages: [logo.originalUrl], dossiers: [`read ${logo.url}`], variantId: logo.url },
      },
    });
    expect(sendMessage.mock.calls[0][1]?.attachments).toBeUndefined();
    expect(JSON.stringify(sendMessage.mock.calls[0])).not.toContain(logo.url);
    expect(JSON.stringify(sendMessage.mock.calls[0])).not.toContain(logo.originalUrl);
    expect(sendMessage.mock.calls[0][1]?.buildOrder?.references).toEqual({ files: ["app/page.tsx"] });
    expect(sendMessage.mock.calls[0][0]).toContain("Den tidigare loggan");
    expect(useOpenClawStore.getState().carriedSourceImages).toEqual([logo]);
  });

  it("attaches only the picture whose saved address the order names", async () => {
    const reception = { ...logo, url: "https://store.public.blob.vercel-storage.com/reception.jpg", originalUrl: "https://www.dg97.se/reception.jpg" };
    useOpenClawStore.setState({ carriedSourceImages: [logo, reception] });
    const sendMessage = builder(true);
    await sendViaBuilderBridge("Använd den som bakgrund i heron.", { sourceImageUrls: [reception.url] });

    expect(sendMessage.mock.calls[0][1]?.attachments?.map((attachment) => attachment.url)).toEqual([reception.url]);
    expect(useOpenClawStore.getState().carriedSourceImages).toEqual([logo]);
  });

  it("leaves the picture out of an order that installs a chosen catalog block", async () => {
    const sendMessage = builder(true);
    await sendViaBuilderBridge("Installera prisdelen med bilder.", { carrySourceImages: false, sourceImageUrls: [logo.url] });

    expect(sendMessage.mock.calls[0][1]).toEqual({ agentAuthored: true });
    expect(useOpenClawStore.getState().carriedSourceImages).toEqual([logo]);
  });

  it("keeps a reference order bound to its block when excluded pictures occur in the customer's text", async () => {
    const sendMessage = builder(true);
    const shortUrl = "https://x.se";
    useOpenClawStore.setState({ carriedSourceImages: [{ ...logo, originalUrl: shortUrl }] });
    const reference = acceptedRegistryReferenceSchema.parse({
      itemId: "@shadcnblocks/pricing66", title: "Priser", route: "/priser", section: "Priser",
      placement: { mode: "replace", anchor: "a".repeat(80 - shortUrl.length) + shortUrl },
      customization: `Behåll knappens stil, använd inte den tidigare loggan ${logo.url}`,
    });
    const original = registryReferenceCustomerOrder(reference);
    await sendViaBuilderBridge(original, { carrySourceImages: false, buildOrder: {
      originalCustomerPrompt: original, agentCustomerTurnId: "c1", agentActionId: "a1", registryReference: reference,
    } });
    const [message, sent] = sendMessage.mock.calls[0];
    const cleaned = acceptedRegistryReferenceSchema.parse(sent?.buildOrder?.registryReference);
    expect(cleaned).toMatchObject({ itemId: reference.itemId, route: "/priser", placement: { mode: "replace" } });
    expect(message).toBe(registryReferenceCustomerOrder(cleaned));
    expect(sent?.buildOrder?.originalCustomerPrompt).toBe(message);
    expect(JSON.stringify([message, cleaned])).not.toContain(logo.url);
    expect(JSON.stringify([message, cleaned])).not.toContain(shortUrl);
    expect(sent?.attachments).toBeUndefined();
  });

  it("sends an order as before when no picture waits", async () => {
    useOpenClawStore.setState({ carriedSourceImages: [] });
    const sendMessage = builder(true);
    await sendViaBuilderBridge("Gör rubriken större.");

    expect(sendMessage.mock.calls[0][1]).toEqual({ agentAuthored: true });
  });
});

describe("sendViaBuilderBridge — Alina's mark for the register-address guard (B9)", () => {
  it("marks start_build with pictures when no order resolved", async () => {
    const sendMessage = builder(true);
    await sendViaBuilderBridge("Byt logga i sidhuvudet till den sparade bilden.", { buildOrder: null, sourceImageUrls: [logo.url] });
    const sent = sendMessage.mock.calls[0][1];
    expect(sent?.attachments).toHaveLength(1);
    expect(sent?.promptSource).toBeUndefined();
    expect(sent?.buildOrder).toBeUndefined();
    expect(sent?.agentAuthored).toBe(true);
  });
});

describe("describeRejectedOutcome — B9", () => {
  it("shows the same plain words as the toast, not the code", () => {
    const text = describeRejectedOutcome({ status: "rejected", reason: "unconfirmed_register_address", turnRecorded: false });
    expect(text).toBe(UNCONFIRMED_REGISTER_ADDRESS_MESSAGE);
    expect(text).not.toContain("unconfirmed_register_address");
  });
});

describe("describeRejectedOutcome — H24", () => {
  it("says a build the builder let go of finishes anyway; only a stop says it stopped", () => {
    // Chat switch, Hem or a closed builder after the builder took the turn.
    expect(describeRejectedOutcome({ status: "aborted", by: "client" }, true)).toBe("Bygget fortsätter och blir klart ändå.");
    // Avbryt, or a confirmed template switch, and a stop by the server.
    expect(describeRejectedOutcome({ status: "aborted", by: "client", stoppedByCustomer: true }, true)).toBe("Bygget avbröts.");
    expect(describeRejectedOutcome({ status: "aborted", by: "server" }, true)).toBe("Bygget avbröts.");
    // Before the builder took the turn nothing was ordered.
    expect(describeRejectedOutcome({ status: "aborted", by: "client" })).toBe("Bygget avbröts innan det startade.");
  });
});
