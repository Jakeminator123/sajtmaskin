// @vitest-environment jsdom
/**
 * Bygge 11 i nattens 30 byggen: Alina bad kunden godkänna ett förslag ur en
 * tidigare session. Har sajten en nyare version än förslaget gjordes mot får
 * hon veta det i samma tur, så hon lägger ett nytt förslag i stället.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STALE_PROPOSAL_MODEL_NOTE } from "@/lib/openclaw/historic-proposal";
import { useOpenClawStore, type OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import { useOpenClawChat } from "./useOpenClawChat";

function answer(content: string): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
}

const proposal: OpenClawMessage = {
  id: "a-old",
  role: "assistant",
  timestamp: 1,
  hydrated: true,
  builderTarget: { chatId: "chat-1", versionId: "v-1" },
  content: [
    "Godkänn förslaget om du vill använda texten.",
    "<openclaw-action>",
    JSON.stringify({
      type: "apply_quick_edit",
      label: "Korta introt",
      ops: [{ kind: "replace_text", path: "app/page.tsx", find: "Lång", replace: "Kort" }],
    }),
    "</openclaw-action>",
  ].join("\n"),
};

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  act(() => useOpenClawStore.setState({
    messages: [{ id: "u-old", role: "user", content: "Kan texten vara kortare?", timestamp: 0, hydrated: true }, proposal],
    isStreaming: false,
    carriedSourceImages: [],
    campaignScript: null,
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => useOpenClawStore.setState({ messages: [], isStreaming: false }));
});

async function sendWith(activeVersionId: string) {
  const fetchMock = vi.fn().mockResolvedValueOnce(answer("Jag lägger ett nytt förslag."));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useOpenClawChat());
  await act(async () => {
    await result.current.send("Kan texten på startsidan vara kortare?", {
      builderTarget: { chatId: "chat-1", versionId: activeVersionId },
    });
  });
  const body = JSON.parse(String(fetchMock.mock.calls[0][1].body)) as {
    messages: Array<{ role: string; content: string }>;
  };
  return body.messages.find((message) => message.role === "assistant")?.content ?? "";
}

it("tells the model that a proposal from an older version cannot be approved", async () => {
  expect(await sendWith("v-2")).toContain(STALE_PROPOSAL_MODEL_NOTE);
});

it("leaves a proposal that still applies to the current version as it was", async () => {
  expect(await sendWith("v-1")).not.toContain("[Förslagets läge]");
});
