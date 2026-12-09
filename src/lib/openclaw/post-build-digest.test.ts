import { describe, expect, it } from "vitest";
import { decideOpenClawCodeContextMode, decideOpenClawRoutingIntent } from "./chat-context-policy";
import { decideOpenClawTurnNeed } from "./chat-model-route";
import { parseArmingDirective, parseStopDirective } from "./debug/armed-mandate";
import {
  buildPostBuildDigestPrompt,
  customerFacingBuildOutcome,
  decidePostBuildDigest,
  describePostBuildOutcome,
  describeRejectedPostBuildAction,
  type PostBuildDigestSnapshot,
} from "./post-build-digest";

/** Bygge 1:s orsak, som `describeRevertedChange` skriver den. */
const REVERTED_REASON =
  "Ändringsskyddet stoppade den eftersom den tog bort ett formulär, och jag kunde inte bekräfta att du bad om det.";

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

  // H29 G: efter en lyckad version ger Alina konkret beröm och frågar om en
  // eller två saker att rätta, kort och utan att göra något själv.
  it.each(["ready", "promoted", "degraded"])("ber om beröm och en eller två frågor efter %s, utan åtgärd", (versionStatus) => {
    const prompt = buildPostBuildDigestPrompt({ versionStatus, versionId: "ver_2" });
    expect(prompt).toContain("konkret beröm");
    expect(prompt).toContain("en eller två korta frågor");
    expect(prompt).toContain("«Ska vi inte också rätta …?»");
    expect(prompt).toContain("högst fyra meningar");
    expect(prompt).toContain("Gör ingenting själv");
    expect(prompt).toContain("Starta inget bygge och fyll inget fält nu");
    expect(prompt).toContain("Svara utan action-block");
    expect(prompt.includes("anmärkningen från kontrollerna")).toBe(versionStatus === "degraded");
  });

  it.each(["failed", "blocked"])("beskriver %s utan diagnos som förut: utfallet och ett nästa steg, inget beröm", (versionStatus) => {
    const prompt = buildPostBuildDigestPrompt({ versionStatus });
    expect(prompt).toContain("Beskriv utfallet och erbjud vid behov ett nästa steg");
    expect(prompt).not.toContain("beröm");
    expect(prompt).not.toContain("Ska vi inte också rätta");
  });

  // Beröm och frågor får inte göra beskedet dyrare: samma routning och ingen
  // kodkontext i redigeringsläget, som det korta beskedet före H29.
  it.each(["ready", "promoted", "degraded"])("behåller den billiga routningen och kodkontexten efter %s", (versionStatus) => {
    const messages = [{ role: "user" as const, content: buildPostBuildDigestPrompt({ versionStatus, versionId: "ver_2" }) }];
    expect(decideOpenClawRoutingIntent({ messages })).toBe("general");
    expect(decideOpenClawCodeContextMode({ messages, page: "builder", chatId: "chat_1", edit: true })).toBe("none");
  });

  // Spår O: en följdändring som vakten backade helt får varken beröm eller
  // «klar». Alina säger att ändringen inte gjordes och varför.
  it.each(["ready", "promoted", "degraded"])("berömmer inte en backad ändring efter %s och säger varför", (versionStatus) => {
    const prompt = buildPostBuildDigestPrompt({
      versionStatus, versionId: "7c8627fd", baseVersionId: "8ff1ee01", changeNotApplied: { reason: REVERTED_REASON },
    });
    expect(prompt.startsWith("[Byggresultat]")).toBe(true);
    expect(prompt).toContain("Builderturen är densamma som förut eftersom ändringen inte kunde genomföras");
    expect(prompt).toContain(`«${REVERTED_REASON}»`);
    expect(prompt).toContain("Beröm inget");
    expect(prompt).not.toContain("konkret beröm");
    expect(prompt).not.toContain("klar men med anmärkningar");
    expect(prompt).not.toContain("Ska vi inte också rätta");
    expect(prompt).toContain("Starta inget bygge och fyll inget fält nu");
    expect(prompt).toContain("Svara utan action-block");
    expect(parseArmingDirective(prompt)).toBeNull();
    expect(parseStopDirective(prompt)).toBe(false);
    const messages = [{ role: "user" as const, content: prompt }];
    expect(decideOpenClawRoutingIntent({ messages })).toBe("general");
    expect(decideOpenClawCodeContextMode({ messages, page: "builder", chatId: "chat_1", edit: true })).toBe("none");
    expect(decideOpenClawTurnNeed({ messages })).toBe(
      decideOpenClawTurnNeed({ messages: [{ role: "user", content: buildPostBuildDigestPrompt({ versionStatus, versionId: "7c8627fd" }) }] }),
    );
  });

  it.each(["failed", "blocked"])("låter %s gå den vanliga vägen även för en backad ändring", (versionStatus) => {
    const reverted = buildPostBuildDigestPrompt({ versionStatus, changeNotApplied: { reason: REVERTED_REASON } });
    expect(reverted).toBe(buildPostBuildDigestPrompt({ versionStatus }));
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

  // Spår O, bygge 1 och 27: vakten backade hela ändringen och versionen är en
  // kopia av basen. Raden sa «klar men med anmärkningar».
  it.each(["ready", "promoted", "degraded"] as const)("kallar inte en backad ändring klar när statusen är %s", (status) => {
    const line = describePostBuildOutcome("7c8627fd", status, "8ff1ee01", { reason: REVERTED_REASON });
    expect(line).toBe(
      "Byggresultat för version 7c8627fd. Versionen är densamma som förut eftersom ändringen inte kunde genomföras. Bygget utgick från 8ff1ee01.",
    );
    expect(customerFacingBuildOutcome(line)).toBe("Versionen är densamma som förut eftersom ändringen inte kunde genomföras.");
  });

  it.each([["failed", "misslyckad"], ["blocked", "stoppad av kontrollerna"], ["superseded", "ersatt av en nyare version"]] as const)(
    "behåller beskedet %s även för en backad ändring",
    (status, label) => {
      expect(customerFacingBuildOutcome(describePostBuildOutcome("v3", status, "v2", { reason: REVERTED_REASON })))
        .toBe(`Versionen är ${label}.`);
    },
  );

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
