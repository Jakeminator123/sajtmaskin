/**
 * Alinas råd medan första bygget pågår (ägarbeslut 2026-12-09): i stället för
 * att byggaren bara säger att den arbetar går Alina från sajten till affären.
 * Hon säger vad som brukar avgöra om sajten ger kunder, utifrån det företaget
 * valde på förslagssidan, och frågar vad sajten ska hjälpa till med först.
 * Svaret blir ett förslag på nästa ändring som kunden själv skickar.
 *
 * Fast manus per val, som frågorna och planen (D2): inget modellanrop och ingen
 * kostnad. Råden bygger bara på planens delar och svarens id:n, aldrig på
 * fritext eller registeruppgifter, så inget här kan bära kontaktuppgifter (D3).
 * Råden lovar inga siffror: de säger vad som brukar fungera, inte hur mycket.
 *
 * Klientsäker: bara planens rena data importeras.
 */
import { buildAlinaPlan, type AlinaPlanSite } from "./alina-plan";

export type AlinaBuildTip = { id: string; title: string; text: string };

export type AlinaBuildGoal = {
  id: string;
  /** Det kunden ser på valet. */
  label: string;
  /** Alinas svar på valet, medan bygget pågår. */
  advice: string;
  /** Nästa ändring, skriven som kundens eget meddelande till byggaren. */
  request: string;
};

export type AlinaBuildGuide = {
  tips: AlinaBuildTip[];
  goalPrompt: string;
  goals: AlinaBuildGoal[];
};

export type AlinaBuildGuideAnswer = { questionId: string; choiceId?: string };

/** Högst så många råd visas: ett om målet, två om delarna och ett om startpunkten. */
export const ALINA_BUILD_TIP_MAX = 4;
const SECTION_TIP_MAX = 2;

export const ALINA_BUILD_GOAL_PROMPT = "Vad ska sajten hjälpa er med först?";

/**
 * Kortets huvud medan första bygget pågår. Förhandsvisningen visar utkastet
 * som version 1 under nästan hela bygget, så kortet säger att det är ritningen
 * och ungefär hur länge det tar. Tiden är mätt: 6–8,5 minuter från klick till
 * färdigt bygge, median 7,8 (30 byggen 2026-12-09). Ändras byggtiden märkbart
 * ska texten följa med. Högst två rader i kortets huvud, så att målfrågans
 * val syns utan rullning.
 */
export const ALINA_BUILD_WAIT_NOTE = "Bilden är utkastet. Den riktiga sajten byggs nu, 6–8 minuter.";

type Copy = { title: string; text: string };

/** Det företaget svarade att besökarna helst ska göra. */
const ACTION_TIPS: Record<string, Copy> = {
  offert: {
    title: "Håll offertförfrågan kort",
    text: "Tre fält brukar räcka: vad jobbet gäller, var det är och hur ni når kunden. Resten tar ni när ni hör av er.",
  },
  boka: {
    title: "Bokningen ska synas direkt",
    text: "Den som vill boka har ofta redan bestämt sig. Därför lägger jag knappen överst och håller formuläret kort.",
  },
  ring: {
    title: "Gör numret tryckbart",
    text: "Många ringer från mobilen. När ni har fyllt i ert nummer efter bygget blir det en knapp som ringer upp direkt.",
  },
  fraga: {
    title: "Bestäm vem som svarar",
    text: "En fråga via sajten kommer ofta från någon som jämför flera företag. Den som svarar samma dag ligger bra till.",
  },
  hitta: {
    title: "Adress och öppettider först",
    text: "Det är det besökare på språng letar efter. Platserna är markerade, så fyll i dem direkt efter bygget.",
  },
  handla: {
    title: "Visa sortimentet i grupper",
    text: "Besökaren vill snabbt se om ni har det de söker. Några tydliga kategorier med egna bilder räcker långt.",
  },
};

/** The plan section an action already has a tip for, so it is not said twice. */
const ACTION_SECTION: Record<string, string> = { boka: "bokning", offert: "offert", hitta: "hitta", handla: "sortiment" };

/** Råd per del i planen. `{del}` byts mot delens namn som kunden såg det. */
const SECTION_TIPS: Record<string, Copy> = {
  projekt: {
    title: "Egna bilder gör störst skillnad",
    text: "Under «{del}» lämnar jag markerade platser. Tre egna bilder med en rad text var säger mer än en lång beskrivning.",
  },
  tjanster: {
    title: "Använd kundernas ord",
    text: "Under «{del}» utgår jag från verksamheten i registret. Byt gärna till de ord era kunder använder när de hör av sig.",
  },
  utbud: {
    title: "Rätter och priser fyller ni i",
    text: "Jag hittar aldrig på rätter eller priser. Under «{del}» står markerade platser som ni fyller i efter bygget.",
  },
  sortiment: {
    title: "Era produkter, era bilder",
    text: "Jag hittar aldrig på produkter eller priser. Under «{del}» finns markerade platser för det ni säljer.",
  },
  lediga: {
    title: "Håll listan aktuell",
    text: "Under «{del}» visar jag exempelkort. Byt dem mot riktiga objekt, och dölj delen de perioder inget är ledigt.",
  },
  kunder: {
    title: "Beskriv vilka ni hjälper",
    text: "Under «{del}» skriver jag i allmänna ordalag. Riktiga kundnamn och citat lägger ni in först när kunden har sagt ja.",
  },
  arbetssatt: {
    title: "Visa vad som händer efter första kontakten",
    text: "Stegen under «{del}» gör det lättare att höra av sig, eftersom kunden vet vad som väntar.",
  },
  omrade: {
    title: "Var tydliga med var ni arbetar",
    text: "Under «{del}» utgår jag från orten i registret. Lägg till fler orter själva, så hittar rätt kunder er.",
  },
  hitta: {
    title: "Adress och öppettider är det folk letar efter",
    text: "Under «{del}» står markerade platser för adress, karta och öppettider. Fyll i dem direkt efter bygget.",
  },
  "om-oss": {
    title: "Visa vilka ni är",
    text: "Ett foto och ett par meningar om hur ni arbetar under «{del}» gör det lättare att lita på er.",
  },
  faq: {
    title: "Svara på det ni alltid får frågor om",
    text: "Under «{del}» skriver jag frågor som är vanliga i branschen. Justera svaren så att de stämmer för er.",
  },
  bokning: {
    title: "Bokningen är en demo tills ni kopplar in den",
    text: "Under «{del}» visar jag hur bokningen ser ut. Den tar emot riktiga bokningar först när ni kopplar in den i byggaren.",
  },
  offert: {
    title: "Formuläret är en demo tills ni kopplar in det",
    text: "Under «{del}» visar jag hur förfrågan ser ut. Den skickar riktiga meddelanden först när ni kopplar in den i byggaren.",
  },
};

const CLEAN_START: AlinaBuildTip = {
  id: "startpunkt",
  title: "Det här blir en startpunkt",
  text: "Ni får en första riktig version att bygga vidare på. Allt ni behöver fylla i själva är markerat, och jag hittar inte på priser, kunder eller öppettider.",
};

const GOALS: Record<string, AlinaBuildGoal> = {
  forfragningar: {
    id: "forfragningar",
    label: "Fler förfrågningar",
    advice: "Då ska vägen till er vara kort från varje sida.",
    request:
      "Lägg en tydlig kontaktknapp överst på varje sida och korta kontaktformuläret till tre fält: vad det gäller, var och hur vi når kunden.",
  },
  bokningar: {
    id: "bokningar",
    label: "Fler bokningar",
    advice: "Då ska bokningen vara ett tryck bort från varje sida.",
    request: "Lägg bokningsknappen överst på varje sida och gör bokningsformuläret kortare, med bara det vi måste veta för att boka in.",
  },
  lokalt: {
    id: "lokalt",
    label: "Synas på orten",
    advice: "Då ska orten synas tidigt, i rubrikerna och i texten om var ni arbetar.",
    request: "Gör det tydligare var vi finns och arbetar: nämn orten i startsidans rubrik och lägg till en kort del om vårt område.",
  },
  visa: {
    id: "visa",
    label: "Visa vad vi kan",
    advice: "Då ska ert arbete synas före allt annat.",
    request: "Lyft fram vårt arbete högre upp på startsidan, med plats för tre egna bilder och en kort text till varje.",
  },
  fortroende: {
    id: "fortroende",
    label: "Bygga förtroende",
    advice: "Då ska besökaren se vilka ni är och hur ni arbetar.",
    request: "Lägg till en kort del om hur vi arbetar i tre steg och en del om oss med plats för ett foto.",
  },
};

/**
 * Råden och målfrågan för ett första bygge. `sections` är planens valda delar
 * som servern sparade dem; utan dem gäller Alinas förval för temat och svaren.
 */
export function buildAlinaBuildGuide(input: {
  site: AlinaPlanSite;
  answers: ReadonlyArray<AlinaBuildGuideAnswer>;
  sections?: ReadonlyArray<string>;
}): AlinaBuildGuide {
  const plan = buildAlinaPlan(input.site, input.answers);
  const chosen = input.sections ? new Set(input.sections) : null;
  const parts = plan.filter((section) => (chosen ? chosen.has(section.id) : section.selected));
  const action = input.answers.find((answer) => answer.questionId === "action")?.choiceId;

  const said = action && Object.hasOwn(ACTION_SECTION, action) ? ACTION_SECTION[action] : undefined;
  // The action's own section is in the plan for this theme but not on this site
  // (the customer unticked it): advice about its form or its places would not hold.
  const dropped = Boolean(said && plan.some((section) => section.id === said) && !parts.some((part) => part.id === said));

  const tips: AlinaBuildTip[] = [];
  if (action && Object.hasOwn(ACTION_TIPS, action) && !dropped) tips.push({ id: `mal-${action}`, ...ACTION_TIPS[action] });
  for (const part of parts) {
    if (tips.length >= ALINA_BUILD_TIP_MAX - 1 || tips.filter((tip) => tip.id.startsWith("del-")).length >= SECTION_TIP_MAX) break;
    if (part.id === said || !Object.hasOwn(SECTION_TIPS, part.id)) continue;
    const copy = SECTION_TIPS[part.id];
    tips.push({ id: `del-${part.id}`, title: copy.title, text: copy.text.replace("{del}", part.label) });
  }
  tips.push(CLEAN_START);

  // The goal the answer points to comes first; booking replaces enquiries when the company chose it.
  const first = action === "boka" && !dropped ? GOALS.bokningar : GOALS.forfragningar;
  return {
    tips,
    goalPrompt: ALINA_BUILD_GOAL_PROMPT,
    goals: [first, GOALS.lokalt, GOALS.visa, GOALS.fortroende],
  };
}

const ID = /^[a-z0-9-]{1,40}$/;

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

/** Läser guiden ur serverns svar. Något oväntat ger `null`, och byggaren visar då inget. */
export function readAlinaBuildGuide(value: unknown): AlinaBuildGuide | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const guide = value as { tips?: unknown; goalPrompt?: unknown; goals?: unknown };
  const goalPrompt = text(guide.goalPrompt, 120);
  if (!goalPrompt || !Array.isArray(guide.tips) || !Array.isArray(guide.goals)) return null;
  if (guide.tips.length < 1 || guide.tips.length > ALINA_BUILD_TIP_MAX || guide.goals.length < 1 || guide.goals.length > 6) return null;
  const tips: AlinaBuildTip[] = [];
  for (const item of guide.tips as Array<Partial<AlinaBuildTip> | null>) {
    const id = typeof item?.id === "string" && ID.test(item.id) ? item.id : null;
    const title = text(item?.title, 80);
    const body = text(item?.text, 240);
    if (!id || !title || !body) return null;
    tips.push({ id, title, text: body });
  }
  const goals: AlinaBuildGoal[] = [];
  for (const item of guide.goals as Array<Partial<AlinaBuildGoal> | null>) {
    const id = typeof item?.id === "string" && ID.test(item.id) ? item.id : null;
    const label = text(item?.label, 40);
    const advice = text(item?.advice, 160);
    const request = text(item?.request, 240);
    if (!id || !label || !advice || !request) return null;
    goals.push({ id, label, advice, request });
  }
  return { tips, goalPrompt, goals };
}
