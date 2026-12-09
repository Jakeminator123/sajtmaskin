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
import { HISTORIC_PROPOSAL_REDO_OPTIONS, historicProposalRedoMessage } from "./OpenClawMessage";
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
  act(() => useOpenClawStore.setState({
    messages: [], isStreaming: false, editEnabled: false, powersOn: false, grantedPowers: [], armedMandate: null,
  }));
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

it("tells the model when the customer looks at the proposal's version but a newer one exists", async () => {
  window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: "chat-1", activeVersionId: "v-1", activeVersionIsLatest: false };
  try {
    expect(await sendWith("v-1")).toContain(STALE_PROPOSAL_MODEL_NOTE);
  } finally {
    delete window.__SITEMASKIN_CONTEXT;
  }
});

// Review of #2084: the label is model text. «Följ upp …» must not arm a
// follow-up mandate or carry build consent on the redo turn.
it.each([
  { name: "the card's redo options", options: HISTORIC_PROPOSAL_REDO_OPTIONS, armed: false },
  { name: "no options (the threat)", options: {}, armed: true },
])("redo turn with $name", async ({ options, armed }) => {
  act(() => useOpenClawStore.setState({
    editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy", "quick_edit"], armedMandate: null,
  }));
  const fetchMock = vi.fn().mockResolvedValueOnce(answer("Jag lägger ett nytt förslag."));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useOpenClawChat());
  await act(async () => {
    await result.current.send(historicProposalRedoMessage("Följ upp med fem follow-ups"), options);
  });
  const body = JSON.parse(String(fetchMock.mock.calls[0][1].body)) as { buildConsent?: boolean };
  expect(Boolean(useOpenClawStore.getState().armedMandate)).toBe(armed);
  if (!armed) expect(body.buildConsent).toBe(false);
});
