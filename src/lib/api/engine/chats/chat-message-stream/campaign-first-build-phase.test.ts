import { beforeEach, describe, expect, it, vi } from "vitest";

import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { parseChatRequestMeta } from "../parse-chat-request-meta";
import { runCampaignFirstBuildPhase } from "./campaign-first-build-phase";

// The brief's model pass and the invitation's stored draft are the phase's two
// outside dependencies; everything else (scaffold pre-match, design
// candidates, the context text) runs for real.
vi.mock("@/lib/builder/site-brief-generation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/builder/site-brief-generation")>(),
  tryGenerateServerAutoBrief: vi.fn(),
}));
vi.mock("@/lib/db/services/kostnadsfri-quick-start", () => ({
  readCampaignFirstBuildInput: vi.fn(),
}));

import { tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { readCampaignFirstBuildInput } from "@/lib/db/services/kostnadsfri-quick-start";

const briefMock = vi.mocked(tryGenerateServerAutoBrief);
const inputMock = vi.mocked(readCampaignFirstBuildInput);

const MESSAGE = "Gör en färdig första version av sajten för Norrtälje Snickeri & Bygg AB (Bygg · Snickeri i Norrtälje). Utgå från utkastet och behåll våra uppgifter därifrån.";
const site = prepareQuickSite({
  companyName: "Norrtälje Snickeri & Bygg AB",
  industry: "Bygg – Snickeri",
  businessDescription: "Bolaget ska bedriva byggnadsverksamhet, snickeriarbeten och renovering.",
  city: "Norrtälje",
})!;
const stored = {
  site,
  facts: { companyName: site.companyName, industryLabel: "Bygg · Snickeri", place: "Norrtälje" },
  activity: "Bolaget ska bedriva byggnadsverksamhet, snickeriarbeten och renovering.",
  answers: [{ questionId: "action" as const, position: 2 as const, kind: "choice" as const, choiceId: "offert", label: "Be om en offert" }],
  sections: ["start", "tjanster", "offert", "kontakt"],
};

function run(parsedMeta = parseChatRequestMeta({ buildIntent: "website" })) {
  return runCampaignFirstBuildPhase({
    chatId: "chat_1",
    projectId: "project_1",
    message: MESSAGE,
    metaPromptAssistModel: null,
    resolvedModelTier: "premium" as never,
    resolvedImageGenerations: true,
    req: new Request("https://sajtmaskin.test/api/engine/chats/chat_1/stream", { method: "POST" }),
    parsedMeta,
  }).then((result) => ({ result, parsedMeta }));
}

describe("runCampaignFirstBuildPhase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inputMock.mockResolvedValue(stored);
    briefMock.mockResolvedValue({ brief: { projectTitle: "Norrtälje Snickeri & Bygg" }, modelUsed: "fixture-model", trace: {} as never });
  });

  it("writes the brief from the customer's message plus the server's context and routes it into orchestration", async () => {
    const { result, parsedMeta } = await run();

    expect(inputMock).toHaveBeenCalledWith({ projectId: "project_1", chatId: "chat_1" });
    const call = briefMock.mock.calls[0][0];
    expect(call.originalCustomerPrompt).toBe(MESSAGE);
    expect(call.prompt.startsWith(MESSAGE)).toBe(true);
    expect(call.prompt).toContain("## First build for an invited company");
    expect(call.prompt).toContain("- Besökaren ska kunna: «Be om en offert»");
    expect(call.modelTier).toBe("premium");
    expect(result?.brief).toEqual({ projectTitle: "Norrtälje Snickeri & Bygg" });
    expect(parsedMeta.brief).toEqual({ projectTitle: "Norrtälje Snickeri & Bygg" });
    expect(result?.context).toContain("design reference, not code");
  });

  it("offers the brief a scaffold's design directions, as the ordinary first generation does", async () => {
    const { parsedMeta } = await run();

    expect(briefMock.mock.calls[0][0].variantHints).toBeTruthy();
    expect(parsedMeta.variantBriefCandidateIds?.length).toBeGreaterThan(0);
    for (const id of parsedMeta.variantBriefCandidateIds ?? []) expect(briefMock.mock.calls[0][0].variantHints).toContain(id);
  });

  it("keeps the context for the code generation when the brief pass fails", async () => {
    briefMock.mockResolvedValue(null);

    const { result, parsedMeta } = await run();

    expect(result?.brief).toBeNull();
    expect(result?.context).toContain("- Name: «Norrtälje Snickeri & Bygg AB»");
    expect(parsedMeta.brief).toBeFalsy();
  });

  it("steps aside for a chat no invitation points at, or when the draft cannot be read", async () => {
    inputMock.mockResolvedValue(null);
    expect((await run()).result).toBeNull();
    inputMock.mockRejectedValue(new Error("database unavailable"));
    expect((await run()).result).toBeNull();
    expect(briefMock).not.toHaveBeenCalled();
  });
});
