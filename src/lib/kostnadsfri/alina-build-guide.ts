/**
 * Alinas råd medan första bygget pågår (ägarbeslut 2026-12-09): i stället för
 * att byggaren bara säger att den arbetar går Alina från sajten till affären.
 * Hon säger vad som brukar avgöra om sajten ger kunder, utifrån det företaget
 * valde på förslagssidan, och frågar vad sajten ska hjälpa till med först.
 * Svaret blir ett förslag på nästa ändring som kunden själv skickar.
 *
 * Fast manus per val, som frågorna och planen (D2): inget modellanrop och ingen
 * kostnad. Råden och frågorna bygger bara på planens delar och svarens id:n,
 * aldrig på fritext eller registeruppgifter (D3). Kontaktuppgifter finns bara i
 * kundens eget svar på frågan `kontakt`, och det svaret lämnar webbläsaren först
 * i hennes eget meddelande.
 * Råden lovar inga siffror: de säger vad som brukar fungera, inte hur mycket.
 *
 * Efter målfrågan ställer hon högst fyra korta frågor om affären, en i taget
 * (ägarbeslut 2026-12-09, «blanda in Alina … under väntetiden»): vad som säljer
 * mest, vilka kunderna är, orter eller öppettider när planen har de delarna, och
 * telefon och e-post. Frågorna är fast manus ur planens delar; svaren är kundens
 * egna ord och stannar i webbläsaren (`alina-build-guide-store.ts`). Bygget som
 * pågår kan inte ta emot dem, så när första versionen finns blir alla svar ETT
 * förslag (`composeAlinaBuildRequest`) som kunden skickar själv, som en ändring.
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
  /** Följdfrågorna om affären efter målfrågan (`ALINA_BUILD_QUESTION_MAX`). */
  questions: AlinaBuildQuestion[];
};

export type AlinaBuildGuideAnswer = { questionId: string; choiceId?: string };

/** Högst så många råd visas: ett om målet, två om delarna och ett om startpunkten. */
export const ALINA_BUILD_TIP_MAX = 4;
const SECTION_TIP_MAX = 2;

export const ALINA_BUILD_GOAL_PROMPT = "Vad ska sajten hjälpa er med först?";

/**
 * Kortets huvud medan första bygget pågår. Förhandsvisningen visar skissen
 * som version 1 under nästan hela bygget, så kortet säger att det är ritningen
 * och att sajten kommer på samma plats.
 *
 * Ingen tid (2026-12-10): tiden beror på nivån och på OpenAI:s servicenivå,
 * och ingen av dem finns där kortet visas. Uppmätt från klick till
 * förhandsvisning: Hög + Fast cirka 5–6,5 min (n = 43), Hög + standard cirka
 * 12 min (n = 5), Mellan + Fast 3 min 26 s (n = 1). Texten lovade 6–8 minuter
 * och blev fel när Mellan blev förval (#2169). En text utan tid kan inte bli
 * fel igen. Högst två rader i kortets huvud, så att målfrågans val syns utan
 * rullning.
 */
export const ALINA_BUILD_WAIT_NOTE = "Bilden är skissen. Den riktiga sajten byggs nu och visas här.";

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

/** Ett snabbval på en följdfråga, med sin färdiga rad till förslaget. */
export type AlinaBuildQuestionChoice = { id: string; label: string; request: string };

/** En följdfråga om affären. Svaret blir en rad i det sammanställda förslaget. */
export type AlinaBuildQuestion = {
  id: string;
  /** Alinas fråga. */
  prompt: string;
  /** Snabbval. Tom lista: bara egna ord. */
  choices: AlinaBuildQuestionChoice[];
  /** Fältet för kundens egna ord. */
  freeTextLabel: string;
  placeholder: string;
  /** Raden i förslaget, med `{svar}` där kundens egna ord står. */
  request: string;
};

/** Ett svar på en följdfråga: ett snabbval eller kundens egna ord. */
export type AlinaBuildAnswer = { choiceId: string } | { text: string };

/** Kundens svar på kortet. Lever bara i webbläsaren tills kunden skickar förslaget. */
export type AlinaBuildAnswers = {
  goalId?: string;
  questions: Record<string, AlinaBuildAnswer>;
  /** Frågan kortet står på: 0 är målfrågan, sedan följdfrågorna; längden betyder klart. */
  step: number;
};

/** Högst så många följdfrågor efter målfrågan: fem frågor totalt. */
export const ALINA_BUILD_QUESTION_MAX = 4;
/** Tecken i ett eget svar, samma tak som förslagssidans fritext. */
export const ALINA_BUILD_ANSWER_MAX = 200;
export const ALINA_BUILD_ANSWER_SLOT = "{svar}";
/** Första raden när förslaget har mer än ett svar. */
export const ALINA_BUILD_REQUEST_INTRO = "Första ändringen, utifrån mina svar till Alina:";
/** Sista raden när förslaget har mer än ett svar. */
export const ALINA_BUILD_REQUEST_KEEP = "Behåll resten av sajten som den är.";

type QuestionCopy = Omit<AlinaBuildQuestion, "id">;

/** Vad som säljer mest, i ord som passar planens del. `{del}` är delens namn. */
const OFFER_QUESTIONS: Record<string, QuestionCopy> = {
  tjanster: {
    prompt: "Vilka tjänster frågar kunderna mest efter?",
    choices: [],
    freeTextLabel: "Tjänsterna, gärna med kundernas egna ord",
    placeholder: "Skriv som kunderna brukar säga när de hör av sig",
    request: "Det kunderna frågar mest efter, med deras ord: «{svar}». Lyft fram det först under «{del}» och skriv texterna utifrån det.",
  },
  utbud: {
    prompt: "Vad beställer gästerna oftast?",
    choices: [],
    freeTextLabel: "Det gästerna oftast beställer",
    placeholder: "Till exempel det gästerna kommer tillbaka för",
    request: "Det gästerna oftast beställer: «{svar}». Lyft fram det först under «{del}», utan att hitta på priser.",
  },
  sortiment: {
    prompt: "Vilka produkter säljer ni mest?",
    choices: [],
    freeTextLabel: "Produkterna som säljer mest",
    placeholder: "Till exempel det kunderna oftast frågar efter",
    request: "Det vi säljer mest: «{svar}». Lyft fram det först under «{del}», utan att hitta på priser eller märken.",
  },
};

const OFFER_FALLBACK: QuestionCopy = {
  prompt: "Vad säljer ni mest?",
  choices: [],
  freeTextLabel: "Det ni säljer mest, gärna med kundernas egna ord",
  placeholder: "Skriv som kunderna brukar säga när de hör av sig",
  request: "Det vi säljer mest, med kundernas ord: «{svar}». Lyft fram det tidigt på startsidan.",
};

const CUSTOMERS_QUESTION: QuestionCopy = {
  prompt: "Vilka är era vanligaste kunder?",
  choices: [
    { id: "privat", label: "Privatpersoner", request: "Våra vanligaste kunder är privatpersoner. Skriv texterna till dem." },
    { id: "foretag", label: "Företag", request: "Våra vanligaste kunder är företag. Skriv texterna till dem." },
    {
      id: "bada",
      label: "Både och",
      request: "Vi har både privatpersoner och företag som kunder. Skriv så att båda känner sig välkomna.",
    },
  ],
  freeTextLabel: "Eller beskriv era kunder",
  placeholder: "Till exempel familjer i villa eller företag i närheten",
  request: "Våra vanligaste kunder: «{svar}». Skriv texterna till dem.",
};

const AREA_QUESTION: QuestionCopy = {
  prompt: "Vilka orter eller områden arbetar ni i?",
  choices: [],
  freeTextLabel: "Orter eller område",
  placeholder: "Till exempel orten och kommunerna runt omkring",
  request: "Vi arbetar i: «{svar}». Skriv in det under «{del}».",
};

const HOURS_QUESTION: QuestionCopy = {
  prompt: "Vilka öppettider ska stå på sajten?",
  choices: [
    {
      id: "overenskommelse",
      label: "Efter överenskommelse",
      request: "Vi har inga fasta öppettider. Skriv «efter överenskommelse» under «{del}» i stället för tider.",
    },
  ],
  freeTextLabel: "Öppettiderna",
  placeholder: "Till exempel vardagar och lördag förmiddag",
  request: "Våra öppettider: «{svar}». Skriv in dem under «{del}».",
};

const CONTACT_QUESTION: QuestionCopy = {
  prompt: "Vilket telefonnummer och vilken e-post ska stå på sajten?",
  choices: [],
  freeTextLabel: "Telefon och e-post",
  placeholder: "Numret och adressen som kunderna ska använda",
  request: "Telefon och e-post som ska stå på sajten: «{svar}». Byt de markerade platserna under «{del}» mot dem.",
};

function question(id: string, copy: QuestionCopy, part?: string): AlinaBuildQuestion {
  const named = (text: string) => (part ? text.replaceAll("{del}", part) : text);
  return {
    id,
    prompt: copy.prompt,
    choices: copy.choices.map((choice) => ({ ...choice, request: named(choice.request) })),
    freeTextLabel: copy.freeTextLabel,
    placeholder: copy.placeholder,
    request: named(copy.request),
  };
}

/**
 * Följdfrågorna för planens delar: det som säljer mest (i delens ord), vilka
 * kunderna är, orter när «Var vi arbetar» finns, öppettider när «Hitta hit och
 * öppettider» finns, och sist telefon och e-post, som varje plan har en
 * kontaktdel för. Finns både orter och öppettider utgår frågan om kunderna.
 * Förslagssidan har redan frågat vad besökarna ska se och göra, så det frågas
 * inte igen.
 */
function buildQuestions(parts: ReadonlyArray<{ id: string; label: string }>): AlinaBuildQuestion[] {
  const offerPart = parts.find((part) => Object.hasOwn(OFFER_QUESTIONS, part.id));
  const area = parts.find((part) => part.id === "omrade");
  const hours = parts.find((part) => part.id === "hitta");
  const contact = parts.find((part) => part.id === "kontakt")?.label ?? "Kontakt";
  const questions = [
    offerPart ? question("erbjudande", OFFER_QUESTIONS[offerPart.id], offerPart.label) : question("erbjudande", OFFER_FALLBACK),
    ...(area && hours ? [] : [question("kunder", CUSTOMERS_QUESTION)]),
    ...(area ? [question("omrade", AREA_QUESTION, area.label)] : []),
    ...(hours ? [question("oppettider", HOURS_QUESTION, hours.label)] : []),
    question("kontakt", CONTACT_QUESTION, contact),
  ];
  return questions.slice(0, ALINA_BUILD_QUESTION_MAX);
}

/** Kundens egna ord som de står i förslaget: en rad, utan citattecknen som omger dem, högst 200 tecken. */
export function cleanAlinaBuildAnswer(text: string): string {
  return text.replace(/[«»]/g, "\"").replace(/\s+/g, " ").trim().slice(0, ALINA_BUILD_ANSWER_MAX).trim();
}

/**
 * ETT förslag på första ändringen av alla svar, i kundens namn: målets mening
 * och en rad per besvarad följdfråga. Bara ett svar ger den raden ensam; flera
 * ger en kort lista som slutar med att resten av sajten ska stå kvar. `null`
 * utan svar. Byggs i webbläsaren och skickas bara när kunden trycker.
 */
export function composeAlinaBuildRequest(guide: AlinaBuildGuide, answers: AlinaBuildAnswers): string | null {
  const lines: string[] = [];
  const goal = answers.goalId ? guide.goals.find((item) => item.id === answers.goalId) : undefined;
  if (goal) lines.push(goal.request);
  for (const item of guide.questions) {
    const answer = Object.hasOwn(answers.questions, item.id) ? answers.questions[item.id] : undefined;
    if (!answer) continue;
    if ("choiceId" in answer) {
      const choice = item.choices.find((option) => option.id === answer.choiceId);
      if (choice) lines.push(choice.request);
      continue;
    }
    const words = cleanAlinaBuildAnswer(answer.text);
    // A function, so `$&` and the like in the customer's words stay as written.
    if (words) lines.push(item.request.replace(ALINA_BUILD_ANSWER_SLOT, () => words));
  }
  if (lines.length === 0) return null;
  if (lines.length === 1) return lines[0];
  return [ALINA_BUILD_REQUEST_INTRO, ...lines.map((line) => `- ${line}`), ALINA_BUILD_REQUEST_KEEP].join("\n");
}

/**
 * Råden, målfrågan och följdfrågorna för ett första bygge. `sections` är
 * planens valda delar som servern sparade dem; utan dem gäller Alinas förval
 * för temat och svaren.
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
    questions: buildQuestions(parts),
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
  const questions = readQuestions((value as { questions?: unknown }).questions);
  if (!questions) return null;
  return { tips, goalPrompt, goals, questions };
}

/** A guide from before the questions has none; anything else unexpected fails the whole guide. */
function readQuestions(value: unknown): AlinaBuildQuestion[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > ALINA_BUILD_QUESTION_MAX) return null;
  const questions: AlinaBuildQuestion[] = [];
  for (const item of value as Array<Partial<AlinaBuildQuestion> | null>) {
    const id = typeof item?.id === "string" && ID.test(item.id) ? item.id : null;
    const prompt = text(item?.prompt, 120);
    const freeTextLabel = text(item?.freeTextLabel, 80);
    const placeholder = text(item?.placeholder, 120);
    const request = text(item?.request, 240);
    // Exactly one slot for the customer's words.
    if (!id || !prompt || !freeTextLabel || !placeholder || !request ||
        request.split(ALINA_BUILD_ANSWER_SLOT).length !== 2 || !Array.isArray(item?.choices) || item.choices.length > 4) return null;
    const choices: AlinaBuildQuestionChoice[] = [];
    for (const option of item.choices as Array<Partial<AlinaBuildQuestionChoice> | null>) {
      const choiceId = typeof option?.id === "string" && ID.test(option.id) ? option.id : null;
      const label = text(option?.label, 40);
      const choiceRequest = text(option?.request, 240);
      if (!choiceId || !label || !choiceRequest || choiceRequest.includes(ALINA_BUILD_ANSWER_SLOT)) return null;
      choices.push({ id: choiceId, label, request: choiceRequest });
    }
    questions.push({ id, prompt, choices, freeTextLabel, placeholder, request });
  }
  if (new Set(questions.map((item) => item.id)).size !== questions.length) return null;
  return questions;
}

/**
 * Svaren som fliken sparade, för `guide`: bara kända id:n och egna ord inom
 * taket. `null` när värdet inte är svar alls.
 */
export function readAlinaBuildAnswers(guide: AlinaBuildGuide, value: unknown): AlinaBuildAnswers | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as { goalId?: unknown; questions?: unknown; step?: unknown };
  const step = typeof raw.step === "number" && Number.isInteger(raw.step) ? raw.step : 0;
  const answers: AlinaBuildAnswers = { questions: {}, step: Math.min(Math.max(step, 0), guide.questions.length + 1) };
  if (typeof raw.goalId === "string" && guide.goals.some((goal) => goal.id === raw.goalId)) answers.goalId = raw.goalId;
  const given = raw.questions && typeof raw.questions === "object" && !Array.isArray(raw.questions)
    ? (raw.questions as Record<string, unknown>)
    : {};
  for (const item of guide.questions) {
    const answer = Object.hasOwn(given, item.id) ? (given[item.id] as Partial<{ choiceId: unknown; text: unknown }> | null) : null;
    if (!answer || typeof answer !== "object") continue;
    if (typeof answer.choiceId === "string" && item.choices.some((choice) => choice.id === answer.choiceId)) {
      answers.questions[item.id] = { choiceId: answer.choiceId };
    } else if (typeof answer.text === "string" && answer.text.length <= ALINA_BUILD_ANSWER_MAX && answer.text.trim()) {
      answers.questions[item.id] = { text: answer.text };
    }
  }
  return answers;
}
