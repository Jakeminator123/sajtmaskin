import { describe, expect, it } from "vitest";
import { decideOpenClawRoutingIntent } from "./chat-context-policy";
import { parseArmingDirective, parseStopDirective } from "./debug/armed-mandate";
import {
  buildPostBuildDigestPrompt,
  customerFacingBuildOutcome,
  decidePostBuildDigest,
  describePostBuildOutcome,
  describeRejectedPostBuildAction,
  type PostBuildDigestSnapshot,
} from "./post-build-digest";

function snap(overrides: Partial<PostBuildDigestSnapshot> = {}): PostBuildDigestSnapshot {
  return {
    chatId: "chat_1",
    activeVersionId: "v2",
    versionStatus: "ready",
    versionIsLatest: true,
    isStreaming: false,
    ...overrides,
  };
}

/** En ström sågs från v1 och v2 landade terminal. */
const afterBuild = {
  enabled: true,
  agentStreaming: false,
  continuationActive: false,
  lastDigestVersionId: null,
  savedVersionId: "v2",
};

describe("decidePostBuildDigest", () => {
  it("väcker en gång när en ström gav en ny terminal version", () => {
    expect(decidePostBuildDigest({ ...afterBuild, next: snap() })).toEqual({
      kind: "digest",
      versionId: "v2",
      versionStatus: "ready",
    });
    expect(
      decidePostBuildDigest({ ...afterBuild, next: snap({ versionStatus: "degraded" }) }),
    ).toEqual({ kind: "digest", versionId: "v2", versionStatus: "degraded" });
  });

  it("väcker inte på sidladdning, navigering eller en ström som inte byggde något", () => {
    // Ingen ström sedd i chatten (sidladdning, chattöppning, versionsbyte).
    expect(
      decidePostBuildDigest({ ...afterBuild, savedVersionId: null, next: snap() }),
    ).toEqual({ kind: "idle" });
    // Strömmen (plan, motfråga, 409/412, avbryt) lämnade versionen orörd.
    expect(
      decidePostBuildDigest({ ...afterBuild, savedVersionId: "v1", next: snap() }),
    ).toEqual({ kind: "idle" });
  });

  it("väcker inte samma version två gånger", () => {
    expect(
      decidePostBuildDigest({ ...afterBuild, lastDigestVersionId: "v2", next: snap() }),
    ).toEqual({ kind: "idle" });
  });

  it("väntar medan turen strömmar, versionen inte är senast eller statusen inte är terminal", () => {
    expect(decidePostBuildDigest({ ...afterBuild, next: snap({ isStreaming: true }) })).toEqual({
      kind: "idle",
    });
    expect(
      decidePostBuildDigest({ ...afterBuild, next: snap({ versionIsLatest: false }) }),
    ).toEqual({ kind: "idle" });
    expect(
      decidePostBuildDigest({ ...afterBuild, next: snap({ versionStatus: "verifying" }) }),
    ).toEqual({ kind: "idle" });
  });

  it("låter inställning, agentström och armerad continuation stoppa väckningen", () => {
    expect(decidePostBuildDigest({ ...afterBuild, enabled: false, next: snap() })).toEqual({
      kind: "idle",
    });
    expect(decidePostBuildDigest({ ...afterBuild, agentStreaming: true, next: snap() })).toEqual({
      kind: "idle",
    });
    expect(
      decidePostBuildDigest({ ...afterBuild, continuationActive: true, next: snap() }),
    ).toEqual({ kind: "idle" });
  });

  it("kräver en chatt och en version", () => {
    expect(decidePostBuildDigest({ ...afterBuild, next: snap({ chatId: null }) })).toEqual({
      kind: "idle",
    });
    expect(
      decidePostBuildDigest({ ...afterBuild, next: snap({ activeVersionId: null }) }),
    ).toEqual({ kind: "idle" });
  });
});

describe("buildPostBuildDigestPrompt", () => {
  it("är en intern tur som varken armerar eller stoppar", () => {
    const prompt = buildPostBuildDigestPrompt({ versionStatus: "ready" });
    expect(prompt.startsWith("[Byggresultat]")).toBe(true);
    expect(prompt).toContain("status: ready");
    expect(parseArmingDirective(prompt)).toBeNull();
    expect(parseStopDirective(prompt)).toBe(false);
  });

  it("ger ett rent besked utan uppdrag: sammanfattningen får aldrig starta nästa bygge", () => {
    for (const repairDiagnosis of [undefined, null]) {
      const prompt = buildPostBuildDigestPrompt({ versionStatus: "failed", repairDiagnosis });
      expect(prompt).toContain("Starta inget bygge och fyll inget fält nu");
      expect(prompt).not.toContain("automatisk");
    }
  });

  it("tillåter en verifierad reparation av det senaste misslyckade bygget", () => {
    const prompt = buildPostBuildDigestPrompt({ versionStatus: "failed", repairDiagnosis: "Typecheck saknar SignalPanel." });
    expect(prompt).toContain("request_repair");
    expect(prompt).not.toContain("start_build");
    expect(parseArmingDirective(prompt)).toBeNull();
    expect(parseStopDirective(prompt)).toBe(false);
  });

  it.each(["ready", "promoted", "degraded"])("avslutar resultatet %s även om en reparation skulle begäras", (versionStatus) => {
    const prompt = buildPostBuildDigestPrompt({ versionStatus, repairDiagnosis: "Typecheck saknar SignalPanel." });
    expect(prompt).toContain("Svara utan action-block");
    expect(prompt).not.toContain("request_repair");
  });

  // En reparation ska grundas i faktiska fynd. Servern bifogar [BUGGFYND] och
  // tidslinjen vid granskningsintention, så den fortsatta turen måste ha den —
  // medan det vanliga beskedet förblir en billig tur utan diagnostik.
  it("ger den fortsatta turen granskningsintention så fynden följer med", () => {
    const user = (content: string) => [{ role: "user" as const, content }];
    expect(
      decideOpenClawRoutingIntent({
        messages: user(
          buildPostBuildDigestPrompt({ versionStatus: "failed", repairDiagnosis: "Typecheck saknar SignalPanel." }),
        ),
      }),
    ).toBe("review");
    for (const versionStatus of ["ready", "failed", "blocked", "degraded"]) {
      expect(
        decideOpenClawRoutingIntent({ messages: user(buildPostBuildDigestPrompt({ versionStatus })) }),
      ).toBe("general");
    }
  });
});

describe("customerFacingBuildOutcome", () => {
  it("ger kunden beskedet utan de versions-id:n som modellen behöver", () => {
    expect(customerFacingBuildOutcome(describePostBuildOutcome("ver_9f2c", "promoted", "ver_1a7b")))
      .toBe("Versionen är klar och godkänd.");
    expect(customerFacingBuildOutcome(describePostBuildOutcome("ver_9f2c", "failed")))
      .toBe("Versionen är misslyckad.");
    expect(customerFacingBuildOutcome(describeRejectedPostBuildAction("ver_9f2c")))
      .toBe("Alina avvisade den föreslagna åtgärden.");
    expect(customerFacingBuildOutcome(describeRejectedPostBuildAction(null)))
      .toBe("Alina avvisade den föreslagna åtgärden.");
    // Historik som sparades före namnbytet till Alina känns fortfarande igen.
    expect(customerFacingBuildOutcome("Byggresultat för version ver_9f2c. Sajtagenten avvisade den föreslagna åtgärden."))
      .toBe("Sajtagenten avvisade den föreslagna åtgärden.");
  });

  it("rör inte ett vanligt svar från agenten", () => {
    expect(customerFacingBuildOutcome("Rubriken är bytt och bygget gick igenom.")).toBeNull();
    expect(customerFacingBuildOutcome("Byggresultat för version ver_1.")).toBeNull();
  });

  // Modellen ser resultatraderna som egna tidigare svar och kan härma
  // öppningen. Ett sådant svar får inte tappa sin bubbla och sitt åtgärdskort.
  it.each([
    "Byggresultat för version ver_1. Rubriken är bytt, men menyn pekar fel. Vill du att jag lagar den?",
    'Byggresultat för version ver_1. Versionen är misslyckad.\n<openclaw-action>{"type":"request_repair"}</openclaw-action>',
    "Byggresultat för version ver_1. Versionen är klar. Nästa steg kan vara öppettider.",
    "Byggresultat för kundturen. Jag tittar på det.",
  ])("klassar inte modellens eget svar «%s» som en resultatrad", (reply) => {
    expect(customerFacingBuildOutcome(reply)).toBeNull();
  });
});
