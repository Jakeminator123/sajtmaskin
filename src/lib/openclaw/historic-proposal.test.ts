import { describe, expect, it } from "vitest";
import {
  historicProposalState,
  STALE_PROPOSAL_MODEL_NOTE,
  staleProposalModelNote,
  type LiveBuilderView,
} from "./historic-proposal";

const target = { chatId: "chat-1", versionId: "v-1" };
const live = (over: Partial<LiveBuilderView> = {}): LiveBuilderView => ({
  chatId: "chat-1",
  activeVersionId: "v-1",
  versionIsLatest: true,
  isStreaming: false,
  ...over,
});

describe("historicProposalState", () => {
  it("gäller när förslagets version är den senaste och inget bygge pågår", () => {
    expect(historicProposalState(target, live())).toBe("valid");
  });

  it.each([
    { name: "nyare version", view: live({ activeVersionId: "v-2" }) },
    { name: "kunden ser en äldre version", view: live({ versionIsLatest: false }) },
    { name: "annan chatt", view: live({ chatId: "chat-2" }) },
  ])("är inaktuellt vid $name", ({ view }) => {
    expect(historicProposalState(target, view)).toBe("stale");
  });

  it("är inaktuellt utan versionsbindning", () => {
    expect(historicProposalState(null, live())).toBe("stale");
  });

  it("väntar medan ett bygge pågår", () => {
    expect(historicProposalState(target, live({ isStreaming: true }))).toBe("busy");
  });

  it("är okänt innan buildern visat en version", () => {
    expect(historicProposalState(target, null)).toBe("unknown");
    expect(historicProposalState(target, live({ activeVersionId: null }))).toBe("unknown");
  });
});

describe("staleProposalModelNote", () => {
  const proposal = (extra: Record<string, unknown> = {}) => ({
    id: "a-1",
    role: "assistant" as const,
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
    builderTarget: target,
    ...extra,
  });

  it("säger till modellen när förslaget gjordes mot en äldre version", () => {
    expect(staleProposalModelNote(proposal(), { activeVersionId: "v-2" })).toBe(`\n\n${STALE_PROPOSAL_MODEL_NOTE}`);
  });

  it("säger inget när förslaget gäller dagens version", () => {
    expect(staleProposalModelNote(proposal({ hydrated: true }), { activeVersionId: "v-1" })).toBe("");
  });

  it("säger till modellen när kunden tittar på förslagets version men en nyare finns", () => {
    expect(staleProposalModelNote(proposal(), { activeVersionId: "v-1", versionIsLatest: false })).toBe(
      `

${STALE_PROPOSAL_MODEL_NOTE}`,
    );
    expect(staleProposalModelNote(proposal(), { activeVersionId: "v-1", versionIsLatest: true })).toBe("");
  });

  it("säger inget när ändringen redan har ett kvitto", () => {
    const quickEditReceipt = {
      actionId: "a-1",
      baseVersionId: "v-1",
      outcome: { status: "saved", versionId: "v-2" },
    } as never;
    expect(staleProposalModelNote(proposal({ quickEditReceipt }), { activeVersionId: "v-2" })).toBe("");
  });

  it("märker ett förslag ur historiken utan versionsbindning", () => {
    expect(staleProposalModelNote(proposal({ builderTarget: null, hydrated: true }), { activeVersionId: "v-1" })).toContain(
      "[Förslagets läge]",
    );
  });

  it("rör inte svar utan förslag eller utan känd version", () => {
    expect(staleProposalModelNote({ ...proposal(), content: "Bara text." }, { activeVersionId: "v-2" })).toBe("");
    expect(staleProposalModelNote(proposal(), { activeVersionId: undefined })).toBe("");
    expect(staleProposalModelNote({ ...proposal(), role: "user" }, { activeVersionId: "v-2" })).toBe("");
  });
});
