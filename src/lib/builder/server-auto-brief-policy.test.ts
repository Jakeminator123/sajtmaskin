import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS,
  createServerAutoBriefSignal,
  SERVER_AUTO_BRIEF_TIMEOUT_MS,
  serverAutoBriefMissing,
  shouldRunServerAutoBrief,
} from "./server-auto-brief-policy";

describe("shouldRunServerAutoBrief", () => {
  it("returns false when client already sent a brief", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: true,
        promptSourceTechnical: false,
        promptSourcePreservePayload: false,
        promptType: "freeform",
        orchestrationReason: "within_budget",
        prompt: "Bygg en hemsida",
        buildIntent: "website",
      }),
    ).toBe(false);
  });

  it("skips when meta marks prompt as technical", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: false,
        promptSourceTechnical: true,
        promptSourcePreservePayload: false,
        promptType: "freeform",
        orchestrationReason: "within_budget",
        prompt: "Bygg en hemsida",
        buildIntent: "website",
      }),
    ).toBe(false);
  });

  it("skips when meta requests payload preservation", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: false,
        promptSourceTechnical: false,
        promptSourcePreservePayload: true,
        promptType: "freeform",
        orchestrationReason: "within_budget",
        prompt: "Bygg en hemsida",
        buildIntent: "website",
      }),
    ).toBe(false);
  });

  it("runs auto-brief for audit prompts when the client did not send a brief", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: false,
        promptSourceTechnical: false,
        promptSourcePreservePayload: false,
        promptType: "audit",
        orchestrationReason: "within_budget",
        prompt: "Bygg en förbättrad sajt för example.se",
        buildIntent: "website",
      }),
    ).toBe(true);
  });

  it("skips follow-up prompts", () => {
    for (const promptType of ["followup_general", "followup_technical"] as const) {
      expect(
        shouldRunServerAutoBrief({
          hasClientBrief: false,
          promptSourceTechnical: false,
          promptSourcePreservePayload: false,
          promptType,
          orchestrationReason: "within_budget",
          prompt: "Bygg en hemsida",
          buildIntent: "website",
        }),
      ).toBe(false);
    }
  });

  it("skips technical / registry preserve paths", () => {
    for (const orchestrationReason of [
      "technical_content_preserved",
      "preserve_registry_payload",
    ] as const) {
      expect(
        shouldRunServerAutoBrief({
          hasClientBrief: false,
          promptSourceTechnical: false,
          promptSourcePreservePayload: false,
          promptType: "freeform",
          orchestrationReason,
          prompt: "Bygg en hemsida",
          buildIntent: "website",
        }),
      ).toBe(false);
    }
  });

  it("runs for underspecified generic init when env flag is off", () => {
    const prev = process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF;
    delete process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF;
    try {
      expect(
        shouldRunServerAutoBrief({
          hasClientBrief: false,
          promptSourceTechnical: false,
          promptSourcePreservePayload: false,
          promptType: "freeform",
          orchestrationReason: "within_budget",
          prompt: "Bygg något modernt för mitt företag.",
          buildIntent: "website",
        }),
      ).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF;
      else process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF = prev;
    }
  });

  it("respects SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF=1", () => {
    const prev = process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF;
    process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF = "1";
    try {
      expect(
        shouldRunServerAutoBrief({
          hasClientBrief: false,
          promptSourceTechnical: false,
          promptSourcePreservePayload: false,
          promptType: "freeform",
          orchestrationReason: "within_budget",
          prompt: "Bygg en hemsida",
          buildIntent: "website",
        }),
      ).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF;
      else process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF = prev;
    }
  });

  it("runs auto-brief for structured website prompts (no longer blocked)", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: false,
        promptSourceTechnical: false,
        promptSourcePreservePayload: false,
        promptType: "freeform",
        orchestrationReason: "within_budget",
        prompt:
          "Skapa en professionell hemsida med hero-sektion, om oss, kontakt, CTA och en varm grön färgpalett för en veterinärklinik i Malmö.",
        buildIntent: "website",
      }),
    ).toBe(true);
  });

  it("runs auto-brief for short underspecified website prompts", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: false,
        promptSourceTechnical: false,
        promptSourcePreservePayload: false,
        promptType: "freeform",
        orchestrationReason: "within_budget",
        prompt: "Bygg en enkel hemsida för en lokal frisörsalong i Malmö.",
        buildIntent: "website",
      }),
    ).toBe(true);
  });

  it("runs auto-brief for app init prompts without client brief", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: false,
        promptSourceTechnical: false,
        promptSourcePreservePayload: false,
        promptType: "freeform",
        orchestrationReason: "within_budget",
        prompt: "Bygg en dashboard med grafer för aktiehandel",
        buildIntent: "app",
      }),
    ).toBe(true);
  });

  it("runs auto-brief for wizard init prompts without client brief", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: false,
        promptSourceTechnical: false,
        promptSourcePreservePayload: false,
        promptType: "wizard",
        orchestrationReason: "within_budget",
        prompt: "Jag vill ha en sajt",
        buildIntent: "website",
      }),
    ).toBe(true);
  });

  it("keeps Auto Brief's own budget well above the 8-15s suggestion", () => {
    expect(SERVER_AUTO_BRIEF_TIMEOUT_MS).toBe(70_000);
    expect(SERVER_AUTO_BRIEF_TIMEOUT_MS).toBeGreaterThan(15_000);
  });

  describe("deadlines (KAMPANJBRIEF)", () => {
    // `AbortSignal.timeout` runs on Node's own timer; the stand-in uses the faked one.
    let timeoutSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), ms);
        return controller.signal;
      });
    });
    afterEach(() => {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    });

    it("keeps 70 s for every caller that names no deadline of its own (init Auto Brief, eval)", () => {
      const parent = new AbortController();
      const signal = createServerAutoBriefSignal(parent.signal);
      const bare = createServerAutoBriefSignal();
      vi.advanceTimersByTime(69_999);
      expect(signal.aborted).toBe(false);
      expect(bare.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(signal.aborted).toBe(true);
      expect(bare.aborted).toBe(true);
      expect(serverAutoBriefMissing(parent.signal, signal)).toBe("timeout");
    });

    it("gives the campaign's first build 150 s, and the customer's abort still wins at once", () => {
      expect(CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS).toBe(150_000);
      const signal = createServerAutoBriefSignal(undefined, CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS);
      vi.advanceTimersByTime(149_999);
      expect(signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(signal.aborted).toBe(true);

      const parent = new AbortController();
      const campaign = createServerAutoBriefSignal(parent.signal, CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS);
      expect(serverAutoBriefMissing(parent.signal, campaign)).toBe("error");
      parent.abort();
      expect(campaign.aborted).toBe(true);
      expect(serverAutoBriefMissing(parent.signal, campaign)).toBe("aborted");
    });
  });

  it("aborts the combined signal when the parent request aborts", () => {
    const parent = new AbortController();
    const combined = createServerAutoBriefSignal(parent.signal);
    expect(combined.aborted).toBe(false);
    parent.abort();
    expect(combined.aborted).toBe(true);
  });

  it("runs auto-brief for very short vague website prompts", () => {
    expect(
      shouldRunServerAutoBrief({
        hasClientBrief: false,
        promptSourceTechnical: false,
        promptSourcePreservePayload: false,
        promptType: "freeform",
        orchestrationReason: "within_budget",
        prompt: "Bygg en sajt",
        buildIntent: "website",
      }),
    ).toBe(true);
  });
});
