import { describe, expect, it } from "vitest";
import {
  decideOpenClawTurnNeed,
  isOpenClawSiteChangeWish,
  latestOpenClawCustomerTurn,
  resolveOpenClawChatModelRoute,
} from "./chat-model-route";
import { buildArmedContinuationPrompt, buildArmedHandshakePrompt } from "./debug/armed-continuation";
import { OPENCLAW_GUEST_ROUTE } from "./model-routing";

/** An owner in the builder: all powers on, the manifest floor as code context. */
function ownerRoute(content: string, extra: Partial<Parameters<typeof resolveOpenClawChatModelRoute>[0]> = {}) {
  return resolveOpenClawChatModelRoute({
    enabled: true,
    guest: false,
    messages: [{ role: "user", content }],
    codeContextMode: "manifest",
    canAct: true,
    ...extra,
  });
}

describe("Alinas modellval per tur (H23, ägarbeslut 2026-12-07)", () => {
  it.each([
    ["Byt rubriken på startsidan till Välkommen in", "change_request"],
    ["Lägg till en sektion med våra priser", "change_request"],
    ["Ta bort sidfoten", "change_request"],
    ["Kan du göra knapparna gröna?", "change_request"],
    ["Bygg en bokningssida", "change_request"],
    ["Granska sajten och säg vad som kan förbättras", "review"],
    ["Varför syns inte bilden på startsidan?", "review"],
    ["Kontaktformuläret funkar inte", "review"],
    ["Fixa felet i menyn", "review"],
    ["Vad gör den här koden? ```tsx\n<Hero title=\"Hej\" />\n```", "code_to_analyze"],
    ["Bygg en avancerad bokningsmotor med realtid", "complex_build"],
  ])("ger stark modell: %s", (content, reason) => {
    const route = ownerRoute(content);
    expect(route.lane).toBe("strong");
    expect(route.reason).toBe(reason);
  });

  it.each([
    ["Hej!", "fast"],
    ["Tack, det blev jättebra!", "balanced"],
    ["Vad står det i sidfoten?", "balanced"],
    ["Vilket telefonnummer står på kontaktsidan?", "balanced"],
    ["Hur lång tid tar previewen?", "balanced"],
    ["Vad betyder SEO?", "balanced"],
    ["Hur ändrar jag färgen själv?", "balanced"],
    ["Vi har ett våffelcafé, vad tycker du om namnet?", "balanced"],
    ["Vad var priset = 200 kr eller 250 kr på menyn?", "balanced"],
  ])("ger lättare modell för en enkel fråga eller småprat från en ägare: %s", (content, lane) => {
    expect(ownerRoute(content).lane).toBe(lane);
  });

  it("väljer inte stark modell bara för att befogenheterna är på", () => {
    expect(ownerRoute("Vad står det i sidfoten?", { canAct: true }).lane).not.toBe("strong");
  });

  it("ger stark modell för en ändringsorder bara när Alina kan agera", () => {
    expect(ownerRoute("Byt rubriken till Välkommen in", { canAct: false }).lane).toBe("balanced");
    expect(ownerRoute("Byt rubriken till Välkommen in", { canAct: true }).lane).toBe("strong");
  });

  // Svaret på ett önskemål är ett förslag som kunden kör med kortets knapp,
  // precis som det skrevs. Därför skriver den starka modellen det.
  it.each([
    "Rubriken ska vara Välkommen",
    "Kan rubriken vara större?",
    "Jag vill att rubriken säger Välkommen",
    "Texten i hero stämmer inte, det ska stå 2025",
    "Telefonnumret ska vara 08-123 45 67",
    "Knappen borde vara grön",
    "Kan vi ha en blå bakgrund istället?",
    "Loggan behöver bli större",
    "Bakgrunden måste bytas",
    "Sidan ska ha en blå bakgrund",
    "Jag skulle vilja ha en större rubrik",
    "Skulle rubriken kunna vara större?",
    "Går det att få rubriken större?",
    "ok, men rubriken ska vara blå",
    "Ändra inget än. Rubriken ska vara Välkommen.",
    "The heading should be Welcome",
    "Can the heading be bigger?",
  ])("ger stark modell för ett ändringsönskemål som inte är en order: %s", (content) => {
    expect(isOpenClawSiteChangeWish(content)).toBe(true);
    expect(decideOpenClawTurnNeed({ messages: [{ role: "user", content }] })).toBe("change");
    // Läget Fråga: klienten ger inget medgivande, och förslaget kan ändå köras.
    expect(ownerRoute(content, { buildConsent: false })).toMatchObject({ lane: "strong", reason: "change_request" });
    // Utan rätt att agera finns inget förslag att köra.
    expect(ownerRoute(content, { canAct: false }).lane).toBe("balanced");
  });

  it.each([
    "Vad ska stå i sidfoten enligt lag?",
    "Borde rubriken vara större?",
    "Måste rubriken vara så stor?",
    "Rubriken ska väl vara centrerad?",
    "Hur ska rubriken vara formulerad?",
    "Varför ska rubriken vara så stor?",
    "Kan du förklara vad som ska stå i sidfoten?",
    "Kan man se rubriken på mobilen?",
    "Kan jag byta domän senare?",
    "Kan jag få en faktura?",
    "Kan jag få hjälp med texten?",
    "Ska jag ha en blogg?",
    "Jag måste ha en faktura för köpet",
    "Min kund måste få en offert",
    "Jag ska vara på semester nästa vecka",
    "Det ska bli kul att se resultatet",
    "Det behöver inte vara perfekt",
    "Tack, så ska det vara!",
    "Jag vill att du förklarar hur menyn fungerar",
    "Vad tycker du om rubriken?",
    "What should the heading say?",
    "[Byggresultat] Version 4 är klar. Status: ready. Rubriken ska vara Välkommen",
  ])("lyfter inte en ren fråga, småprat eller en intern tur till stark modell: %s", (content) => {
    expect(isOpenClawSiteChangeWish(content)).toBe(false);
    expect(decideOpenClawTurnNeed({ messages: [{ role: "user", content }] })).toBe("simple");
    expect(ownerRoute(content).lane).toBe("balanced");
  });

  it("matchar önskemålets ord som hela ord", () => {
    // «text» i «kontexten», «bild» i «bildäcket», «knapp» i «knappast».
    for (const content of ["Kan kontexten vara större?", "Kan bildäcket bli billigare?", "Kan knappast bli bättre, tack!"]) {
      expect(isOpenClawSiteChangeWish(content)).toBe(false);
    }
  });

  it("ger stark modell när kunden bekräftar ett förslag (klientens medgivande)", () => {
    expect(ownerRoute("ja", { buildConsent: true }).reason).toBe("change_request");
    expect(ownerRoute("ja").lane).not.toBe("strong");
  });

  it("ger stark modell för reparationsuppdrag och sparade bilder till nästa bygge", () => {
    expect(ownerRoute("[Byggresultat] Version 4 är klar.", { repairOnly: true }).reason).toBe("repair");
    expect(ownerRoute("Tack!", { hasAttachment: true }).reason).toBe("attachment");
  });

  it("låter en läsrunda välja modell efter frågan den tjänar", () => {
    const question = "Vad står det i sidfoten?";
    const readTurn = "[Filinnehåll] Här är innehållet.\n\n--- app/page.tsx ---\nconst felmeddelande = 'debug';";
    const messages = [
      { role: "user", content: question },
      { role: "assistant", content: "Jag tittar i app/page.tsx." },
      { role: "user", content: readTurn },
    ];
    expect(latestOpenClawCustomerTurn(messages)).toBe(question);
    const route = resolveOpenClawChatModelRoute({
      enabled: true, guest: false, messages, codeContextMode: "manifest", canAct: true,
    });
    expect(route.lane).toBe("balanced");
  });

  it("ger stark modell för mandatets egna väckningar under armerad autonomi", () => {
    const handshake = buildArmedHandshakePrompt({ remaining: 2 });
    const continuation = buildArmedContinuationPrompt({ remaining: 2, versionStatus: "ready" });
    // Väckningen bär inget medgivande per tur (buildConsent är av), men svaret
    // är nästa byggorder och skickas av sig självt under mandatet.
    for (const wake of [handshake, continuation, "[Automatisk fortsättning] Builderturen är klar."]) {
      expect(decideOpenClawTurnNeed({ messages: [{ role: "user", content: wake }], armedAutonomy: true })).toBe("change");
      expect(ownerRoute(wake, { armedAutonomy: true, buildConsent: false }).lane).toBe("strong");
    }
    expect(ownerRoute(handshake, { armedAutonomy: true })).toMatchObject({ lane: "strong", reason: "change_request" });
    // Befogenheten armerad autonomi räcker som rätt att agera.
    expect(ownerRoute(handshake, { armedAutonomy: true, canAct: false }).lane).toBe("strong");
    // En läsrunda efter väckningen tjänar väckningen.
    expect(resolveOpenClawChatModelRoute({
      enabled: true, guest: false, codeContextMode: "manifest", canAct: true, armedAutonomy: true,
      messages: [
        { role: "user", content: handshake },
        { role: "assistant", content: "Jag tittar i app/page.tsx." },
        { role: "user", content: "[Filinnehåll] Här är innehållet.\n\n--- app/page.tsx ---\nexport default function Page() {}" },
      ],
    }).reason).toBe("change_request");
    // Utan befogenheten kan väckningen inte agera och väljer modell som vanlig text.
    expect(decideOpenClawTurnNeed({ messages: [{ role: "user", content: handshake }] })).toBe("simple");
    expect(ownerRoute(handshake).lane).not.toBe("strong");
    // En gäst får aldrig stark modell, inte heller med en väckningstext.
    expect(resolveOpenClawChatModelRoute({
      enabled: true, guest: true, messages: [{ role: "user", content: handshake }], armedAutonomy: true, canAct: true,
    })).toEqual(OPENCLAW_GUEST_ROUTE);
  });

  it("ger aldrig en gäst stark modell", () => {
    for (const content of ["Granska koden i hela projektet", "Bygg en avancerad bokningsmotor med realtid"]) {
      expect(resolveOpenClawChatModelRoute({
        enabled: true, guest: true, messages: [{ role: "user", content }], canAct: true, debug: true,
        buildConsent: true, codeContextMode: "full",
      })).toEqual(OPENCLAW_GUEST_ROUTE);
    }
    expect(resolveOpenClawChatModelRoute({
      enabled: false, guest: true, messages: [{ role: "user", content: "Granska koden" }],
    })).toEqual(OPENCLAW_GUEST_ROUTE);
  });

  it("behåller dagens regel när routningen är av: inloggade får stark modell", () => {
    expect(ownerRoute("Vad står det i sidfoten?", { enabled: false }).reason).toBe("routing_disabled");
  });

  it("klassar turens behov", () => {
    expect(decideOpenClawTurnNeed({ messages: [{ role: "user", content: "Vad står det i sidfoten?" }] })).toBe("simple");
    expect(decideOpenClawTurnNeed({ messages: [{ role: "user", content: "Byt rubriken till Hej" }] })).toBe("change");
    expect(decideOpenClawTurnNeed({ messages: [{ role: "user", content: "export const x = 1" }] })).toBe("code");
  });
});
