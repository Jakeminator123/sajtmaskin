import { describe, expect, it } from "vitest";
import {
  classifyComposerIntent,
  composerAllowsAgentBuild,
  hasScopedComposerChangeRestriction,
  isAgentProposalReference,
  describeComposerDecision,
  isReadOnlyComposerRequest,
  resolveComposerDecision,
  resolveComposerRoute,
  type ComposerMode,
} from "./composer-route";
import { createArmedMandate, parseArmingDirective } from "@/lib/openclaw/debug/armed-mandate";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "@/lib/openclaw/message-validation";

describe("registerråd i den ordinarie komposern", () => {
  const builder = {
    hasChat: true,
    hasAttachments: false,
    agentAvailable: true,
    agentCanBuild: true,
  } as const;

  it("routes a mixed cover edit according to the selected mode and keeps Fråga read-only", () => {
    const text = 'Rätta omslagstexten till "the Jakob". Vad gick snett?';
    expect(resolveComposerDecision({ ...builder, mode: "auto", text })).toEqual({ route: "agent" });
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(resolveComposerDecision({ ...builder, mode: "build", text })).toEqual({ route: "build" });
    expect(resolveComposerDecision({ ...builder, mode: "agent", text })).toEqual({ route: "agent" });
    expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
  });

  it.each([
    "Visa öppettiderna i en ny komponent på startsidan och spara ändringen.",
    "Visa två rätter i menyn på startsidan.",
    "Visa 2 komponenter i verktygsfältet på startsidan.",
    "Visa två menyblock på startsidan.",
    "Visa två menyblock, på startsidan.",
    "Föreslå en komponent och bygg den direkt på min startsida.",
    "Visa två menyblock och bygg det första på startsidan.",
    "Visa två menyblock från registret. Bygg det första på startsidan.",
    "Visa två menyblock från registret och använd det första på startsidan.",
    "Hitta två menyblock och använd det första på startsidan.",
    "Hitta två menyblock och använd det första i menysektionen.",
    "Hitta två menyblock och använd det första på /meny.",
  ])("behåller byggmedgivande och den valda byggvägen för %s", (text) => {
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(isReadOnlyComposerRequest(text)).toBe(false);
    expect(resolveComposerDecision({ ...builder, mode: "build", text })).toEqual({ route: "build" });
  });

  it.each([
    "Visa två sätt att presentera menyn.",
    "Visa två menyblock för en kvällskrog.",
    "Visa två menyblock, ändra inget på sajten.",
    "Visa två menyblock och använd tydlig svenska i ditt svar.",
    "Visa två menyblock och använd tydlig svenska i ditt svar och jämför hur de ser ut på startsidan.",
    "Visa hur man kan använda det första av två menyblock på startsidan.",
    "Visa två menyblock och använd det första på startsidan, om vi väljer det.",
    "Visa två menyblock. Om vi väljer det första, använd det på startsidan.",
    "Visa två menyblock från registret och använd inte det första på startsidan.",
    "Nej tack, jag vill inte ha något av förslagen.",
  ])("skickar rena råd och uttryckliga avslag utan byggmedgivande för %s", (text) => {
    expect(resolveComposerDecision({ ...builder, mode: "auto", text })).toEqual({ route: "agent" });
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(false);
  });

  it("låter ett kort nej besvara byggarens väntande fråga", () => {
    const decision = resolveComposerDecision({
      ...builder, mode: "auto", text: "Nej tack.", builderAwaitingReply: true,
    });
    expect(decision).toEqual({ route: "build", answersBuilder: true });
  });
});

describe("automatisk Studio-konversation", () => {
  const studio = { mode: "auto", hasChat: false, welcomeConversation: true, hasAttachments: false,
    agentAvailable: true, agentCanBuild: false } as const;

  it.each(["Hej!", "Hur är läget?", "Kan du bygga appar?", "Kan du göra en analys av min idé?"])(
    "svarar före första bygget på %s", (text) => {
      expect(resolveComposerDecision({ ...studio, text }).route).toBe("agent");
    },
  );
  it.each(["Kan du göra en sida för mitt kafé?", "Kan du bygga en hemsida för en florist?", "Bygg en app för bokningar"])(
    "startar det uttryckliga första bygget för %s", (text) => {
      expect(resolveComposerDecision({ ...studio, text }).route).toBe("build");
    },
  );
  it.each(["Kan du byta rubriken till Välkommen?", "Kan du lägga till en sektion för kundomdömen?"])(
    "skickar order till den mottagare som får utföra den för %s", (text) => {
      expect(resolveComposerDecision({ ...studio, hasChat: true, text }).route).toBe("build");
      expect(resolveComposerDecision({ ...studio, hasChat: true, text, agentCanBuild: true }).route).toBe("agent");
      expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
      expect(resolveComposerDecision({ ...studio, hasChat: true, mode: "agent", text }).route).toBe("agent");
      expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
    },
  );
  it("förklarar när en fråga före första bygget inte kan besvaras", () => {
    expect(resolveComposerDecision({ ...studio, agentConfigured: true, agentAvailable: false, text: "Hur är läget?" }))
      .toEqual({ route: "blocked", blockReason: "agent-unavailable" });
  });
  it.each(["Stockholm", "Ja tack", "Kafé Eken"])("fortsätter samtalet när användaren svarar %s", (text) => {
    expect(resolveComposerDecision({ ...studio, text, welcomeHasTurns: true }).route).toBe("agent");
    expect(resolveComposerDecision({ ...studio, text: "Bygg den", welcomeHasTurns: true }).route).toBe("build");
  });
  it.each([
    "Vi bör inte ta bort menyn.",
    "Jag funderar på om vi ska ta bort bokningen i förslaget.",
    "Ta bort bokningen från förslaget.",
    "Bygg inte någon hemsida ännu.",
    "Gör en lista över problemen i briefen.",
    "Kan du skapa en kort plan för webbutiken?",
    "Skapa en projektplan för hemsidan.",
    "Skapa en projektplan för hemsidan enligt vår diskussion.",
    "Kan du skapa ett utkast enligt vårt förslag?",
    "Skapa ett exempel på en rubrik till briefen.",
    "Gör det kortare",
    "Skapa en knapp för menyn.",
    "Could you create a website proposal for the gallery?",
  ])("håller diskussionen om projektidén i chatten för %s", (text) => {
    expect(resolveComposerDecision({ ...studio, welcomeHasTurns: true, text }).route).toBe("agent");
  });
  it.each(["Bygg den, tack!", "Kan du bygga den nu?", "Ja, bygg den!", "Bygg den enligt vår diskussion",
    "Skapa en portfolio för keramikateljén", "Skapa en bokningsportal för min salong", "Kan du bygga en webbutik åt mig?",
    "Gör en 3danimerad pizzasida som har två sidor", "Bygg en intuitiv app för bokning"])(
    "accepterar en tydlig första beställning i samtalet för %s", text => {
      expect(resolveComposerDecision({ ...studio, welcomeHasTurns: true, text }).route).toBe("build");
    },
  );
  it("respekterar en nekad byggorder även som första meddelande", () => {
    expect(resolveComposerDecision({ ...studio, text: "Bygg inte någon hemsida ännu." }).route).toBe("agent");
  });
});

describe("agentens längdgräns i kompositören", () => {
  const availability = { hasChat: true, hasAttachments: false, agentAvailable: true, agentCanBuild: true };
  const longOrder = "Ändra startsidans layout. " + "a".repeat(8_000) + " Behåll formuläret.";

  it("skickar hela långa ändringsordern till byggmotorn i Auto", () => {
    expect(resolveComposerDecision({ ...availability, mode: "auto", text: longOrder })).toEqual({ route: "build" });
  });

  it.each([
    ["agent", longOrder],
    ["auto", longOrder + " Ändra ingenting."],
    ["auto", longOrder + " Stopp!"],
    ["auto", "Vad tycker du om sajten? " + "a".repeat(8_000)],
    ["build", longOrder + " Ändra ingenting."],
  ] as const)("blockerar lång lästext i %s utan att göra den till bygge", (mode, text) => {
    const decision = resolveComposerDecision({ ...availability, mode, text });
    expect(decision).toEqual({ route: "blocked", blockReason: "agent-message-too-long" });
    expect(describeComposerDecision(decision, { mode, hasChat: true }).hint).toContain("8 000");
  });

  it("behåller agentens Auto-väg vid den accepterade gränsen", () => {
    const text = "Ändra " + "a".repeat(OPENCLAW_CHAT_MAX_CONTENT_CHARS - 6);
    expect(resolveComposerDecision({ ...availability, mode: "auto", text })).toEqual({ route: "agent" });
  });
});

describe("autonomy mandate routing", () => {
  const text = "gör 5 follow-ups och buggranska";

  it("routes the mandate to the agent so its existing power gates can arm it", () => {
    expect(classifyComposerIntent(text)).toBe("agent");
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true, builderAwaitingReply: true })).toBe("agent");
    expect(createArmedMandate(parseArmingDirective(text)!).remaining).toBe(5);
    expect(isReadOnlyComposerRequest(text)).toBe(false);
    // The turn carries the agent's action consent like any other Auto turn.
    // The follow-up mandate itself is still armed by the hook's
    // explicitFollowupOrder + armedAutonomy gates, not by this flag.
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
  });

  it.each([
    { hasChat: false, hasAttachments: false, agentAvailable: true },
    { hasChat: true, hasAttachments: true, agentAvailable: true },
    { hasChat: true, hasAttachments: false, agentAvailable: false },
  ])("does not turn a mandate into an ordinary build when unreachable: %j", availability => {
    expect(resolveComposerRoute({ mode: "auto", text, ...availability })).toBe("blocked");
  });
});

describe("isReadOnlyComposerRequest", () => {
  it.each([
    "Byt rubriken till Välkommen, ändra inget annat",
    "Byt rubriken till Välkommen, ändra ingenting annat",
    "Ändra inget annat men byt rubriken till Välkommen",
  ])("allows only the new bounded order and signals revocation of older work: %s", text => {
    expect(hasScopedComposerChangeRestriction(text)).toBe(true);
    expect(isReadOnlyComposerRequest(text)).toBe(false);
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("build");
    expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
  });

  it.each(["Ändra inget annat", "Granska sidan, ändra inget annat", "Byt rubriken till X, ändra inget annat, ändra ingenting"])(
    "does not remove an absolute prohibition without a permitted bounded order: %s", text => {
      expect(isReadOnlyComposerRequest(text)).toBe(true);
      expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(false);
    },
  );

  it.each([
    "Ändra ingenting, granska bara startsidan",
    "Ändra inget",
    "Gör inga ändringar",
    "Gör ingenting",
    "Gör inget",
    "Gor inga andringar",
    "andra ingenting",
    "Do nothing",
    "Don't do anything",
    "Don’t do anything",
    "Bygg inte",
    "Granska och bygg inte om sajten",
    "Only review the site",
    "Review only",
    "Do not change anything",
    "Don't change the site",
    "Don’t change anything, just review",
  ])("skyddar «%s» före byggverb", (text) => {
    expect(isReadOnlyComposerRequest(text)).toBe(true);
    expect(classifyComposerIntent(text)).toBe("agent");
  });

  it.each([
    "Ändra inte färgerna men byt rubriken till Välkommen",
    "Don't change the colors but replace the title with Welcome",
    "Byt rubriken till Välkommen",
    "Bygg en sajt om recensioner",
    "Gör knappen större",
    "",
  ])("förbjuder inte komplett ändringsorder «%s»", (text) => {
    expect(isReadOnlyComposerRequest(text)).toBe(false);
  });
});

describe("arming directives inside build orders", () => {
  it.each([
    "Bygg en bokningssida där kunden kan kolla nästa lediga tid",
    "Lägg till en kalender så besökaren kan kolla nästa lediga tid och boka",
  ])("a build order that merely mentions 'kolla … nästa' stays a build in Auto: %s", text => {
    expect(parseArmingDirective(text)).toBeNull();
    expect(classifyComposerIntent(text)).toBe("build");
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("build");
  });

  it.each(["Nej, stopp!", "Stopp, det räcker", "Stoppa nu, jag vill ändra rubriken", "Snälla, sluta!", "No, stop!"])(
    "an everyday stop phrasing still reaches the agent in Auto: %s",
    text => {
      expect(classifyComposerIntent(text)).toBe("agent");
      expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true, builderAwaitingReply: true })).toBe("agent");
    },
  );

  it.each([
    "Skapa en chatt där nästa meddelande visas överst",
    "Gör så att nästa meddelande laddas automatiskt",
    "Lägg till en knapp så användaren kan kolla nästa meddelande i inkorgen",
  ])("a build order mentioning 'nästa meddelande' stays a build in Auto: %s", text => {
    expect(parseArmingDirective(text)).toBeNull();
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("build");
  });

  it("a first prompt that only mentions 'nästa meddelande' becomes a build, not blocked", () => {
    const text = "Skapa en hemsida för vår sms-tjänst där kunden ser nästa meddelande i kön";
    expect(
      resolveComposerRoute({ mode: "auto", text, hasChat: false, hasAttachments: false, agentAvailable: false, agentConfigured: true }),
    ).toBe("build");
  });

  it.each([
    "Lägg till en sekundär knapp i modalen, t.ex. Avbryt.",
    "Byt texten på knappen till något kortare, t.ex. Stopp.",
    "Lägg till knapparna ”Avbryt”, ”Spara” och ”Skicka”.",
    "Skapa ett formulär med knapparna:\n”Skicka”.\n”Avbryt”.",
    "Skapa en hemsida för vår rökavvänjning. ”Sluta nu!” Vi hjälper dig.",
  ])("a build order that names a stop word later stays a build, also as a first prompt: %s", text => {
    expect(classifyComposerIntent(text)).toBe("build");
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("build");
    expect(
      resolveComposerRoute({ mode: "auto", text, hasChat: false, hasAttachments: false, agentAvailable: false, agentConfigured: true }),
    ).toBe("build");
  });

  it.each(["Ja, avsluta det", "Okej, avsluta det", "Ok, avsluta", "Okej. Avsluta det."])(
    "an affirmative answer belongs to the builder's pending question: %s",
    text => {
      expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true, builderAwaitingReply: true })).toBe("build");
    },
  );

  it.each([
    "Jag sa Stopp, inte Paus – byt texten på knappen.",
    "Jag sa Avbryt, inte Stäng. Byt knapptexten.",
    "I said Stop, not Pause – change the button label.",
  ])("a label correction after 'jag sa' stays a build, also while the builder waits: %s", text => {
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("build");
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true, builderAwaitingReply: true })).toBe("build");
  });
});

describe("isAgentProposalReference", () => {
  it.each(["byt ut", "gör om", "gor om"])("consumes the longest existing opener before checking its object: %s", opener => {
    for (const object of ["det", "den", "detta"]) {
      const text = `Gör punkt 2: ${opener} ${object}`;
      expect(isAgentProposalReference(text)).toBe(true);
      expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(false);
      expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
      expect(classifyComposerIntent(text)).toBe("agent");
      expect(resolveComposerRoute({ mode: "build", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("agent");
    }
  });

  it.each([
    "byt rubriken till Välkommen", "byt ut rubriken mot Välkommen",
    "gör knappen större", "gör om kontaktsektionen med telefon och e-post",
    "gor knappen större", "gor om kontaktsektionen med telefon och e-post",
  ])("preserves named objects for both members of each existing prefix pair: %s", instruction => {
    const text = `Gör punkt 2: ${instruction}`;
    expect(isAgentProposalReference(text)).toBe(false);
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("build");
  });

  it.each([
    "Gör punkt 2: gör det", "Gör punkt 2: byt enligt ditt förslag", "Gör punkt 2: gör så",
    "Gör punkt 2: implementera detta", "Gör punkt 2: ändra den", "Gör punkt 2: gör något åt det",
    "Gör punkt 2: gör på samma sätt", "Apply suggestion 2: fix it", "Apply suggestion 2: change that",
    "Gör punkt 2: byt rubriken enligt ditt förslag",
  ])("keeps an anaphoric colon suffix dependent on the actual advice: %s", text => {
    expect(isAgentProposalReference(text)).toBe(true);
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(false);
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("agent");
  });

  it.each([
    "Gör punkt två och tre", "Gör punkt 2 och punkt 3", "Gör punkt 2, 3", "Gör punkt 2–3",
    "Gör punkt 2 eller tre", "Gör punkt två och gör punkt tre", "Apply suggestion 2 and 3",
    "Gör punkt två men behåll något annat", "Gör enligt ditt förslag och något mer",
  ])("recognizes unresolved reference intent before build routing: %s", text => {
    expect(isAgentProposalReference(text)).toBe(true);
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(false);
    for (const mode of ["auto", "build", "agent"] as const) {
      expect(resolveComposerRoute({ mode, text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("agent");
      expect(resolveComposerRoute({ mode, text, hasChat: true, hasAttachments: false, agentAvailable: false, agentConfigured: true })).toBe("blocked");
    }
  });

  it.each([
    "Gör punkt två",
    "gör punkt 2 i ditt förslag",
    "Gör enligt ditt förslag",
    "Gör enligt ditt förslag och byt knapptexten till Boka",
    "Bygg enligt ditt förslag",
    "Snälla implementera förslag 2, tack",
    "Apply suggestion 2",
    "Please apply your suggestion!",
  ])("håller ofullständig referens «%s» hos agenten", (text) => {
    expect(isAgentProposalReference(text)).toBe(true);
    expect(classifyComposerIntent(text)).toBe("agent");
  });

  it.each([
    "Gör punkt två: byt rubriken till Välkommen",
    "Gör punkt 2: gör knappen större",
    "Gör punkt 2: lägg till en kontaktsektion med telefon och e-post",
    "Apply suggestion 2: add a contact section with phone and email",
    "Byt rubriken till Välkommen enligt ditt förslag",
    "Add suggestion 2 to the list of suggestions",
    "",
  ])("bevarar kompletta instruktionen «%s»", (text) => {
    expect(isAgentProposalReference(text)).toBe(false);
    if (text) expect(classifyComposerIntent(text)).toBe("build");
  });
});

describe("composerAllowsAgentBuild", () => {
  it.each([
    ["Beskriv rubriken och skriv om den till Välkommen.", true],
    ["Beskriv rubriken och korta ner den till tre ord.", true],
    ["Kan du beskriva rubriken och skriva om den till Välkommen?", true],
    ["Byt inte bilden men korta ner rubriken till tre ord.", true],
    ["Beskriv rubriken och skriv inte om den.", false],
    ["Korta inte ner rubriken.", false],
    ["Saknas kontrast i mobilvyn?", false],
    ["Ser du rubriken? Är den tydlig?", false],
    ["Kan du se vad som står på knappen?", false],
    ["Ändra inte färgerna men skriv om rubriken till Välkommen.", true],
    ["Ändra inte färgerna men korta ner rubriken till tre ord.", true],
    ["Ändra inte färgerna. Skriv om rubriken till Välkommen.", true],
    ["Ändra inte färgerna och skriv inte om rubriken.", false],
    ["Ändra inte färgerna men skriv vad du ser på bilden.", false],
    ["Ändra inte färgerna men skriv en kort analys av designen.", false],
    ["Ändra inte färgerna men korta absolut inte rubriken.", false],
    ["Ändra inte färgerna men gör absolut inte knappen större.", false],
    ["Skriv vad du ser på bilden.", false],
    ["Skriv en kort analys av designen.", false],
    ["Kan du skriva vad du ser på bilden?", false],
    ["Gör en kort analys av designen.", false],
    ["Gör din bedömning av designen.", false],
    ["Skriv om dina observationer.", false],
    ["Gör en lista över de tre största problemen.", false],
    ["Lägg till en sektion för kundomdömen.", true],
    ["Ta bort sektionen om våra priser.", true],
    ["Lägg till en bokning för nästa vecka.", true],
    ["Gör en punktuppställning över det du ser.", false],
    ["Gör den mörkare.", true],
    ["Gör den lite större.", true],
    ["Gör den blå.", true],
    ["Gör den grön.", true],
    ["Gör den mer modern.", true],
    ["Gör den större så att texten inte klipps.", true],
    ["Gör den sammanfattningen.", false],
    ["Gör den genomlysningen.", false],
    ["Gör den listan över problemen.", false],
    ["Gör en lite större lista över problemen.", false],
    ["Gör den större sammanfattningen av problemen.", false],
    ["Sätt ingen ny rubrik.", false],
    ["Sätt inga nya rubriker.", false],
    ["Sätt ingen bild till höger.", false],
    ["Set no new headline.", false],
    ["Sätt rubriken till Ingen stress.", true],
    ["Sätt rubriken till Välkommen.", true],
    ["Kan du sätta rubriken till Välkommen?", true],
    ["Ta bort bilden som inte laddas.", true],
    ["Byt bilden vilken aldrig laddas.", true],
    ["Sätt rubriken till Inte idag.", true],
    ["Ta inte bort bilden som inte laddas.", false],
    ["Ta absolut inte bort bilden.", false],
    ["Gör absolut inte rubriken större.", false],
    ["Skriv om dina synpunkter på startsidan.", false],
    ["Skriv om den utförliga redogörelsen.", false],
    ["Skriv om mina observationer kring sidans rubriker.", false],
    ["Skriv om vad du ser på bilden.", false],
    ["Skriv om texterna på startsidan.", true],
    ["Skriv om sidans rubrik till Välkommen.", true],
    ["Kan du skriva om startsidans rubriker?", true],
    ["Skriv om våra ingresser.", true],
    ["Skriv om alla styckena på startsidan.", true],
    ["Skriv om knapptexterna och länktexterna.", true],
    ["Skriv om brödtexten.", true],
    ["Skriv om bildtexterna.", true],
    ["Skriv om sidtiteln.", true],
    ["Skriv om titlarna.", true],
    ["Rewrite the headlines in English.", true],
    ["Skriv inte om sidans rubriker.", false],
    ["Skriv om texterna men ändra ingenting.", false],
    ["Något om kontrasten vore hjälpsamt.", false],
    ["Använd skärmbilderna som underlag för din bedömning.", false],
    ["Kan du använda skärmbilderna som underlag för din bedömning?", false],
    ["Use the screenshots as the basis for your assessment.", false],
    ["Skriv om rubriken till Välkommen men ändra ingenting.", false],
  ] as const)("bevarar medgivandekontraktet efter en bildgranskning: %s", (detail, expected) => {
    const text = `Granska designen på sajten. ${detail}`;
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(expected);
    expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
  });

  it("bevarar en explicit textändring efter en allmän granskning och ett avgränsat förbud", () => {
    const text = "Granska sajten. Ändra inte färgerna men skriv om rubriken till Välkommen.";
    expect(isReadOnlyComposerRequest(text)).toBe(false);
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
  });

  it.each(["auto", "build"] as const)("tillåter positiv komplett order i %s", (mode) => {
    expect(composerAllowsAgentBuild({ mode, text: "Byt rubriken till Välkommen" })).toBe(true);
    expect(
      composerAllowsAgentBuild({ mode, text: "Ändra inte färgerna men byt rubriken till Välkommen" }),
    ).toBe(true);
  });

  it.each(["auto", "build", "agent"] as const)(
    "nekar frågeord, negation, stopp och tom text i %s",
    (mode) => {
      for (const text of [
        "Vad tycker du?",
        "Hur ser kontaktsidan ut på mobil?",
        "Varför är rubriken så liten",
        "Kan du förklara vad hero-sektionen gör",
        "Tycker du att färgerna passar",
        "Borde jag ha en kontaktsida",
        "Ändra inget",
        "Bygg inte",
        "Stopp!",
        "",
        "   ",
      ]) {
        expect(composerAllowsAgentBuild({ mode, text })).toBe(false);
      }
    },
  );

  it.each([
    "kan du lägga till en karta på kontaktsidan",
    "Kan du lägga till en karta på kontaktsidan?",
    "Kan du göra hero-sektionen mörkare",
    "jag vill ha en rosa knapp i headern",
    "Kan vi få en mörkare header",
    "I'd like a bigger logo",
  ])("en artig beställning går till agenten med medgivande: %s", (text) => {
    expect(classifyComposerIntent(text)).not.toBe("build");
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("agent");
  });

  it.each([
    "Jag vill att rubriken blir större",
    "Blåare knappar",
    "Kan du göra punkt 2",
    "Kan du göra enligt ditt förslag",
    "Jag vill att du gör punkt 2",
    "Gör punkt två",
    "Apply suggestion 2",
  ])("en oklar ändring eller olöst referens går till agenten utan medgivande: %s", (text) => {
    expect(classifyComposerIntent(text)).not.toBe("build");
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(false);
    expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("agent");
  });

  it("kräver att den valda punkten är löst och beställer en sajtändring", () => {
    const text = "Gör punkt två";
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(false);
    expect(composerAllowsAgentBuild({ mode: "auto", text, proposalInstruction: "Byt CTA till Boka rum" })).toBe(true);
    expect(composerAllowsAgentBuild({ mode: "auto", text, proposalInstruction: "Gör en analys av designen" })).toBe(false);
  });

  // Dessa är inga beställningar, men det avgör inte längre en regel: de når
  // agenten, aldrig byggmotorn, och agenten svarar i text. Det som låses här
  // är routningen — att ingen av dem blir ett bygge på egen hand.
  it.each([
    "Kan du göra en granskning av sajten",
    "Jag vill att du granskar sajten",
    "Kan jag få veta vad det kostar",
    "I want to know how to publish",
    "Jag vill ha det som det är",
    "I'd like nothing changed",
    "Kan du lägga till en karta, men vänta lite",
    "Jag vill att du slutar",
    "Kan jag få en sammanfattning av ändringarna",
    "Kan jag få en offert",
    "Jag vill ha ett svar på min fråga",
    "I'd like a summary of the changes",
    "I want a refund",
    "I'd like an explanation of the layout",
    "Jag vill ha en genomgång av sajten",
    "I'd like a check of the contact form",
    "Kan du lägga till en karta sen",
    "Jag vill att du ska vara kort i dina svar",
    "Jag vill att sajten ska vara klar till fredag",
    "Kan du göra en sammanfattning för mina användare",
    "Kan du skapa en plan för sajten",
  ])("en oklar text som inte är en beställning går till agenten, aldrig direkt till byggmotorn: %s", (text) => {
    expect(classifyComposerIntent(text)).not.toBe("build");
    expect(composerAllowsAgentBuild({ mode: "agent", text })).toBe(false);
    expect(resolveComposerRoute({ mode: "auto", text, hasChat: true, hasAttachments: false, agentAvailable: true })).toBe("agent");
  });

  it("Fråga ger aldrig byggmandat", () => {
    expect(composerAllowsAgentBuild({ mode: "agent", text: "Byt rubriken till Välkommen" })).toBe(false);
  });

  it.each([
    "Gör ingenting", "Gör inget", "Gör inga ändringar", "Do nothing", "Don’t do anything", "andra ingenting",
  ])("nekar byggmandat för uttryckligt no-op «%s»", (text) => {
    for (const mode of ["auto", "build", "agent"] as const) {
      expect(composerAllowsAgentBuild({ mode, text })).toBe(false);
    }
  });
});

describe("classifyComposerIntent", () => {
  it.each([
    "Vad tycker du om startsidan?",
    "Är det tydligt vad mitt företag erbjuder?",
    "hur lång tid tar previewen",
    "Kan du förklara vad versionerna betyder?",
    "Granska sajten innan publicering",
    "Kolla igenom mobilversionen och säg vad som är fel",
    "Vilka sidor finns på sajten",
    "What can be improved on the hero?",
  ])("klassar «%s» som fråga/granskning", (text) => {
    expect(classifyComposerIntent(text)).toBe("agent");
  });

  it.each([
    "Byt knapptexten till Boka tid",
    "Lägg till en kontaktsida med karta",
    "Ändra färgen på knappen till blå",
    "Gör hero-rubriken tydligare",
    "ta bort nyhetsbrevet i sidfoten",
    "Add a testimonials section under the hero",
    "Uppdatera öppettiderna till 9–17",
  ])("klassar «%s» som byggorder", (text) => {
    expect(classifyComposerIntent(text)).toBe("build");
  });

  it("låter en inledande byggorder vinna över en avslutande fråga utan frågetecken", () => {
    expect(classifyComposerIntent("Byt rubriken och säg till när det är klart")).toBe("build");
  });

  it("låter ett avslutande frågetecken vinna över ett ändringsverb", () => {
    expect(classifyComposerIntent("Kan du göra knappen större?")).toBe("agent");
  });

  it("träffar inte «andra» som ändringsverb, inte heller i början av meningen", () => {
    expect(classifyComposerIntent("Den andra sidan känns tom")).toBe("unsure");
    expect(classifyComposerIntent("Andra sidan ser konstig ut")).toBe("unsure");
  });

  it("lämnar rena beskrivningar som oklara", () => {
    expect(classifyComposerIntent("Blåare knappar och mer luft")).toBe("unsure");
    expect(classifyComposerIntent("")).toBe("unsure");
  });
});

describe("resolveComposerRoute", () => {
  const base = {
    mode: "auto" as const,
    text: "Vad tycker du om startsidan?",
    hasChat: true,
    hasAttachments: false,
    agentAvailable: true,
  };

  it("skickar frågor till agenten i auto-läge", () => {
    expect(resolveComposerRoute(base)).toBe("agent");
  });

  it("skickar byggordrar till byggmotorn i auto-läge", () => {
    expect(resolveComposerRoute({ ...base, text: "Byt rubriken till Välkommen" })).toBe("build");
  });

  it("skickar oklar text till agenten även utan byggbefogenhet", () => {
    expect(resolveComposerRoute({ ...base, text: "Blåare knappar" })).toBe("agent");
    expect(resolveComposerRoute({ ...base, text: "Blåare knappar", agentCanBuild: true })).toBe(
      "agent",
    );
    expect(resolveComposerRoute({ ...base, text: "Blåare knappar", agentCanBuild: false })).toBe(
      "agent",
    );
    // Frågor går fortfarande till agenten även utan byggbefogenhet.
    expect(resolveComposerRoute({ ...base, agentCanBuild: false })).toBe("agent");
  });

  it("respekterar tvingat läge åt båda håll", () => {
    expect(resolveComposerRoute({ ...base, mode: "build" })).toBe("build");
    expect(
      resolveComposerRoute({ ...base, mode: "agent", text: "Byt rubriken till Välkommen" }),
    ).toBe("agent");
  });

  it("lets the armed Auto agent choose the edit path while preserving builder-owned turns", () => {
    const order = { ...base, text: "Byt rubriken till Välkommen", agentCanBuild: true };
    expect(resolveComposerRoute(order)).toBe("agent");
    expect(resolveComposerRoute({ ...order, agentCanBuild: false })).toBe("build");
    expect(resolveComposerRoute({ ...order, mode: "build" })).toBe("build");
    expect(resolveComposerRoute({ ...order, builderAwaitingReply: true })).toBe("build");
    expect(resolveComposerRoute({ ...order, hasChat: false })).toBe("build");
    expect(resolveComposerRoute({ ...order, agentAvailable: false })).toBe("build");
    expect(resolveComposerRoute({ ...order, hasAttachments: true, hasAgentReadableAttachments: true })).toBe("build");
  });

  // «Ja, gör det» lästes som en hänvisning till ett agentförslag även när
  // byggmotorn väntade på svar: varken bygget eller agenten fick meddelandet.
  it.each(["Ja, gör det", "Gör det", "Gör så", "Fixa det", "Do it"])(
    "låter det korta svaret «%s» gå till byggmotorn när den väntar på svar",
    (text) => {
      for (const mode of ["auto", "build"] as const) {
        expect(resolveComposerDecision({ ...base, mode, text, builderAwaitingReply: true }))
          .toEqual({ route: "build", answersBuilder: true });
      }
      // Fråga-läget diskuterar utan att besvara den väntande frågan.
      expect(resolveComposerRoute({ ...base, mode: "agent", text, builderAwaitingReply: true })).toBe("agent");
      // Utan väntande fråga syftar svaret på agentens förslag, som förut.
      expect(resolveComposerRoute({ ...base, text })).toBe("agent");
    },
  );

  it("håller svar på byggmotorns motfråga/plan i samma flöde, med Fråga som uttryckligt undantag", () => {
    expect(resolveComposerRoute({ ...base, text: "Ja gärna", builderAwaitingReply: true })).toBe("build");
    expect(resolveComposerRoute({ ...base, text: "Alternativ B", builderAwaitingReply: true })).toBe("build");
    expect(resolveComposerRoute({ ...base, text: "Solrosen AB", builderAwaitingReply: true })).toBe("build");
    expect(resolveComposerRoute({ ...base, mode: "agent", builderAwaitingReply: true })).toBe("agent");
  });

  it.each(["Solrosen AB", "Vi heter Solrosen AB.", "Mörkblå", "info@solrosen.se", "+46 70 123 45 67"])(
    "skickar det fria svaret %s till den aktuella byggfrågan i Auto",
    (text) => {
      expect(resolveComposerDecision({ ...base, text, builderAwaitingReply: true }))
        .toEqual({ route: "build", answersBuilder: true });
      expect(resolveComposerRoute({ ...base, text, builderAwaitingReply: false })).toBe("agent");
      expect(resolveComposerRoute({ ...base, text, mode: "agent", builderAwaitingReply: true })).toBe("agent");
      expect(resolveComposerRoute({ ...base, text, builderAwaitingReply: true, agentAvailable: false })).toBe("build");
    },
  );

  it.each(["", "   ", "Hej!", "Tack", "Jag funderar på en mörkare startsida", "I am thinking about a darker homepage"])(
    "behåller den uttryckliga samtalsavsikten %s medan en byggfråga väntar",
    (text) => {
      expect(resolveComposerDecision({ ...base, text, builderAwaitingReply: true })).toEqual({ route: "agent" });
    },
  );

  it("bevarar läsbar bilaga som läsuppdrag även vid ett fritt svar och väntande byggfråga", () => {
    expect(resolveComposerDecision({ ...base, text: "Solrosen AB", builderAwaitingReply: true,
      hasAttachments: true, hasAgentReadableAttachments: true })).toEqual({ route: "agent" });
  });

  // Ändrat 2026-11-11 (UX-05/06): förut blev en fråga ett bygge när agenten
  // saknades eller en bilaga låg med. En fråga får aldrig tyst kosta en
  // generation; bara första bygget (ingen chatt) går alltid till byggmotorn.
  it("låter första bygget gå till byggmotorn även när texten låter som en fråga", () => {
    expect(resolveComposerRoute({ ...base, hasChat: false })).toBe("build");
    expect(resolveComposerRoute({ ...base, hasChat: false, hasAttachments: true })).toBe("build");
    expect(resolveComposerRoute({ ...base, hasChat: false, agentAvailable: false })).toBe("build");
    expect(
      resolveComposerRoute({ ...base, hasChat: false, text: "Kan du göra en sida för mitt kafé?" }),
    ).toBe("build");
  });

  it.each([
    [{ hasAttachments: true }, "attachments"],
    [{ agentAvailable: false }, "agent-not-configured"],
    [{ agentConfigured: false, agentAvailable: false }, "agent-not-configured"],
    [{ agentConfigured: true, agentAvailable: false }, "agent-unavailable"],
  ] as const)("blockerar en fråga i stället för att bygga: %j → %s", (unavailable, reason) => {
    expect(resolveComposerDecision({ ...base, ...unavailable })).toEqual({
      route: "blocked",
      blockReason: reason,
    });
    // Utan frågetecken: frågeord i början räcker.
    expect(
      resolveComposerRoute({ ...base, ...unavailable, text: "Vad tycker du att jag borde förbättra" }),
    ).toBe("blocked");
  });

  it.each([
    "Kan du lägga in den här loggan i sidhuvudet?",
    "Kan du lägga till bilden i galleriet?",
    "Skulle du kunna byta hjältebilden mot den här?",
    "Snälla, kan du använda den här som bakgrund?",
    "Can you use this image as the hero?",
    "Byt loggan mot den här?",
    // Granskning av #1741 (P2): inspect-flödets vanligaste formuleringar.
    "Kan du göra rubriken större?",
    "Kan du göra knappen blå?",
    "Kan ni göra bilden mindre?",
    "Kan du fixa så att bilden syns?",
    "Kan du justera marginalen här?",
    "Kan du skriva om texten här?",
    "Hej! Kan du lägga in den här loggan?",
    "Could you fix this button?",
  ])("bygger en artig begäran med bilaga: %s", (text) => {
    expect(resolveComposerRoute({ ...base, text, hasAttachments: true })).toBe("build");
    expect(
      describeComposerDecision(resolveComposerDecision({ ...base, text, hasAttachments: true }), {
        mode: "auto",
        hasChat: true,
      }).label,
    ).toBe("Ändring – skapar en ny version");
    // Utan bilaga är samma text fortfarande ett ärende för agenten.
    expect(resolveComposerRoute({ ...base, text })).toBe("agent");
  });

  it.each([
    "Vad tycker du om den här bilden?",
    "Ska jag ändra loggan till den här?",
    "Hur byter jag loggan till den här?",
    "Borde jag lägga till den här bilden?",
    "Kan du titta på bilden och säga om den passar?",
    "Kan du förklara varför loggan ser suddig ut?",
    "Kan du göra en bedömning av bilden?",
    "Kan du göra loggan större, vad tycker du?",
    "Skulle du byta hjältebilden mot den här?",
  ])("blockerar fortfarande en ren fråga med bilaga: %s", (text) => {
    expect(resolveComposerDecision({ ...base, text, hasAttachments: true })).toEqual({
      route: "blocked",
      blockReason: "attachments",
    });
  });

  it("behåller Bygg och blockerar oklar Auto-text när agentvägen saknas", () => {
    for (const unavailable of [{ hasAttachments: true }, { agentAvailable: false }]) {
      expect(resolveComposerRoute({ ...base, ...unavailable, mode: "build" })).toBe("build");
      expect(resolveComposerRoute({ ...base, ...unavailable, text: "Blåare knappar" })).toBe("blocked");
    }
  });

  it.each([
    { agentAvailable: false },
    { hasChat: false },
    { hasAttachments: true },
  ])("blockerar agentärenden när agentvägen saknas: %j", (unavailable) => {
    expect(resolveComposerRoute({ ...base, ...unavailable, mode: "agent" })).toBe("blocked");
    for (const mode of ["auto", "agent", "build"] as const) {
      for (const text of ["Ändra inget", "Bygg inte", "Gör punkt två", "Apply suggestion 2"]) {
        expect(resolveComposerRoute({ ...base, ...unavailable, mode, text })).toBe("blocked");
      }
    }
  });

  it.each(["auto", "agent", "build"] as const)("skickar no-change/referens till nåbar agent även i %s", (mode) => {
    for (const text of ["Ändra inget", "Gör punkt två", "Apply suggestion 2"]) {
      expect(resolveComposerRoute({ ...base, mode, text, agentCanBuild: false, builderAwaitingReply: true })).toBe("agent");
    }
  });

  it("blockerar automatisk fråga när konfigurerad agent ännu inte är tillgänglig", () => {
    expect(resolveComposerRoute({ ...base, agentConfigured: true, agentAvailable: false })).toBe("blocked");
  });

  it.each([
    "Gör ingenting", "Gör inget", "Gör inga ändringar", "Do nothing", "Don’t do anything", "andra ingenting",
  ])("skickar uttryckligt no-op «%s» till agent eller blockerar", (text) => {
    for (const mode of ["auto", "build", "agent"] as const) {
      expect(resolveComposerRoute({ ...base, mode, text })).toBe("agent");
      expect(resolveComposerRoute({ ...base, mode, text, agentAvailable: false })).toBe("blocked");
    }
  });

  it.each([
    { agentAvailable: false },
    { hasChat: false },
    { hasAttachments: true },
  ])("bevarar komplett byggorder när agentvägen saknas: %j", (unavailable) => {
    expect(resolveComposerRoute({ ...base, ...unavailable, agentConfigured: true, text: "Byt rubriken till Välkommen" })).toBe("build");
  });

  it("bevarar byggmotorns väntande svar även när agenten inte är redo", () => {
    const pending = { ...base, text: "Ja gärna", builderAwaitingReply: true };
    expect(resolveComposerRoute({ ...pending, agentConfigured: true, agentAvailable: false })).toBe("build");
    expect(resolveComposerDecision(pending)).toEqual({
      route: "build",
      answersBuilder: true,
    });
  });

  it.each([
    "Läs koden",
    "Kan du granska projektet",
    "Jag funderar på en mörkare startsida",
    "Vi kanske ska granska koden och byta rubrik",
    "Gör en kort plan för den nya designen",
    "Gör en sammanfattning av dokumentet",
    "Gör en bedömning av bilden",
    "Ja",
    "Byt rubriken till Sommaröppet, men vänta tills jag godkänt",
    "Byt rubriken till Ny – vänta tills jag godkänner.",
    "Byt rubriken till Ny, men vänta med det.",
    "Byt rubriken till Ny. Vänta med att bygga tills jag godkänt.",
    "Byt rubriken till Ny när jag har godkänt.",
    "Byt rubriken till Ny först efter mitt godkännande.",
    "Byt rubriken till Ny, men inte förrän jag godkänt.",
    "Byt rubriken till Ny, men inte innan jag har godkänt.",
    "Byt rubriken till Ny, jag vill godkänna först.",
    "Byt rubriken till Ny, låt mig godkänna ändringen innan du gör den.",
    "Byt rubriken till Ny. Stopp!",
  ])("behåller %s som samtal i Auto även vid en väntande plan", (text) => {
    const candidate = { ...base, text };
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(false);
    expect(resolveComposerDecision({ ...candidate, builderAwaitingReply: text !== "Ja" })).toEqual({ route: "agent" });
    expect(resolveComposerDecision({ ...candidate, hasAttachments: true, hasAgentReadableAttachments: true })).toEqual({ route: "agent" });
    expect(resolveComposerRoute({ ...candidate, agentAvailable: false })).toBe("blocked");
  });

  it.each([
    "Byt rubriken till Sommar först när jag säger till.",
    "Lägg till bokning, men inte förrän vi ger klartecken.",
    "Lägg till bokning när jag ger dig klartecken.",
    "Lägg till bokning när vi ger er klartecken i morgon.",
    "Change the headline to Summer only when I say so.",
    "Add booking once we give you the go-ahead.",
    "Lägg till en kolumn som visar priset (jag vill godkänna ändringen först).",
    "Add a column that shows the price I need to approve the change first.",
  ])("väntar på kundens besked också i direkt Bygg: %s", (text) => {
    for (const mode of ["auto", "build"] as const) {
      expect(composerAllowsAgentBuild({ mode, text })).toBe(false);
      expect(resolveComposerDecision({ ...base, mode, text, builderAwaitingReply: true })).toEqual({ route: "agent" });
    }
  });

  it.each([
    "Add a column that shows if I approved the booking.",
    "Add a notice that appears when I give you the go-ahead.",
    "Add a notice that appears on the staff dashboard when I give you the go-ahead.",
    "Lägg till ett meddelande som visas när jag säger till kunden att ordern är klar.",
    "Lägg till en etikett som visar om jag ger klartecken.",
    "Lägg till ett meddelande som visas för personalen när jag säger till leverantören att fakturan är betald.",
  ])("bygger webbplatsens villkor: %s", (text) => {
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(resolveComposerDecision({ ...base, mode: "build", text })).toEqual({ route: "build" });
  });

  it.each([
    "Byt rubriken till ”Vänta tills jag godkänt”",
    "Byt rubriken till ”Först efter mitt godkännande.”",
    "Byt rubriken till ”Först när jag säger till”",
    'Change the headline to "Only when I say so".',
    "Byt rubriken nu, jag har godkänt den",
  ])("bevarar redan godkänd order och citerad rubriktext: %s", (text) => {
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(resolveComposerRoute({ ...base, text, agentAvailable: false })).toBe("build");
  });

  it("behåller en fristående positiv order efter en fråga", () => {
    const text = "Vad tycker du om bildvalet? Byt rubriken till Kontakt.";
    expect(composerAllowsAgentBuild({ mode: "auto", text })).toBe(true);
    expect(resolveComposerRoute({ ...base, text, agentAvailable: false })).toBe("build");
  });
});

describe("describeComposerDecision", () => {
  const base = {
    mode: "auto" as ComposerMode,
    text: "Vad tycker du om startsidan?",
    hasChat: true,
    hasAttachments: false,
    agentAvailable: true,
    agentConfigured: true,
  };
  const describeFor = (
    input: Partial<typeof base> & { builderAwaitingReply?: boolean },
    context: { builderLocked?: boolean; emptyDraft?: boolean } = {},
  ) => {
    const merged = { ...base, ...input };
    return describeComposerDecision(resolveComposerDecision(merged), {
      mode: merged.mode,
      hasChat: merged.hasChat,
      ...context,
    });
  };

  it("säger att en fråga inte ändrar något och att en ändring skapar en ny version", () => {
    expect(describeFor({})).toMatchObject({ tone: "agent", label: "Fråga – ändrar inget" });
    expect(describeFor({ text: "Byt rubriken till Välkommen" })).toMatchObject({
      tone: "build",
      label: "Ändring – skapar en ny version",
    });
  });

  // Oberoende granskning av #1760: när agenten får agera på turen får
  // etiketten inte lova «ändrar inget» strax innan ett bygge startar.
  it("lovar inte «ändrar inget» när Alina får agera på turen", () => {
    const polite = "Kan du lägga till en karta på kontaktsidan?";
    const decision = resolveComposerDecision({ ...base, text: polite });
    expect(decision.route).toBe("agent");
    const acting = describeComposerDecision(decision, { mode: "auto", hasChat: true, agentCanAct: true });
    expect(acting).toMatchObject({ tone: "agent", label: "Till Alina – kan ändra sajten" });
    expect(acting.hint).toContain("gör hon ändringen direkt");
    expect(acting.label).not.toContain("ändrar inget");

    // Utan befogenhet eller medgivande är beskedet det gamla och sant.
    expect(describeComposerDecision(decision, { mode: "auto", hasChat: true })).toMatchObject({
      label: "Fråga – ändrar inget",
    });
    expect(
      describeComposerDecision(decision, { mode: "auto", hasChat: true, agentCanAct: false }).label,
    ).toBe("Fråga – ändrar inget");
    // Läget Fråga ändrar aldrig något, vad anroparen än påstår.
    const forced = resolveComposerDecision({ ...base, mode: "agent", text: polite });
    expect(
      describeComposerDecision(forced, { mode: "agent", hasChat: true, agentCanAct: true }).label,
    ).toBe("Fråga – ändrar inget");
  });

  it("följer samma beslut som utskicket i tvingat läge", () => {
    expect(describeFor({ mode: "build" })).toMatchObject({ tone: "build" });
    expect(describeFor({ mode: "agent", text: "Byt rubriken" })).toMatchObject({ tone: "agent" });
  });

  it("förklarar blockering med vad användaren kan göra", () => {
    const attachment = describeFor({ hasAttachments: true });
    expect(attachment.tone).toBe("blocked");
    expect(attachment.hint).toContain("Ta bort bilagan");
    expect(attachment.hint).toContain("välj Bygg");
    const down = describeFor({ agentAvailable: false });
    expect(down.tone).toBe("blocked");
    expect(down.hint).toContain("Försök igen");
    const noAgent = describeFor({ agentAvailable: false, agentConfigured: false });
    expect(noAgent.label).toContain("finns inte här");
  });

  it("säger vad som ligger med i stället för att kalla allt bilaga", () => {
    const decision = resolveComposerDecision({ ...base, hasAttachments: true });
    const describeWith = (attachmentKinds: Array<"file" | "figma" | "inspect">) =>
      describeComposerDecision(decision, { mode: "auto", hasChat: true, attachmentKinds });
    expect(describeWith(["figma"]).label).toBe("Fråga – kan inte skickas med Figma-länk");
    expect(describeWith(["figma"]).hint).toContain("Ta bort Figma-länken");
    expect(describeWith(["inspect"]).label).toBe("Fråga – kan inte skickas med markerade punkter");
    expect(describeWith(["file"]).hint).toContain("Ta bort bilagan");
    expect(describeWith(["file", "figma"]).label).toBe("Fråga – kan inte skickas med bilagor");
  });

  it("föreslår inte Bygg när Bygg redan är valt och texten ändå inte får byggas", () => {
    const blocked = describeFor({ mode: "build", text: "Ändra inget", agentAvailable: false });
    expect(blocked.tone).toBe("blocked");
    expect(blocked.hint).not.toContain("välj Bygg");
  });

  it("visar första bygget, pågående bygge och svar till byggmotorn", () => {
    expect(describeFor({ hasChat: false, text: "Ett kafé i Uppsala" }).label).toBe(
      "Första bygget – skapar din sajt",
    );
    expect(describeFor({ text: "Byt rubriken" }, { builderLocked: true }).label).toContain("väntar");
    expect(describeFor({ text: "Ja gärna", builderAwaitingReply: true }).label).toContain(
      "Svar till bygget",
    );
  });

  it("är neutral i Auto innan något är skrivet", () => {
    expect(describeFor({ text: "" }, { emptyDraft: true })).toMatchObject({ tone: "neutral" });
    expect(describeFor({ text: "", mode: "build" }, { emptyDraft: true })).toMatchObject({
      tone: "build",
    });
  });
});
