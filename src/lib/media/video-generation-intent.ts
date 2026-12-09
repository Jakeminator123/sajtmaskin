import { UNICODE_WB_RIGHT } from "@/lib/utils/unicode-word-boundary";
import { parseVideoGenerationMediaId, VIDEO_GENERATION_SOURCE_MIME_TYPES } from "./video-generation-contract";

export type VideoGenerationIntent = {
  prompt: string;
  insert: boolean;
  placement?: string;
  approvedCredits?: number;
  sourceMediaId?: string;
};

type IntentAttachment = { id: string; mimeType: string; status: string };

function selectedImageId(files: readonly IntentAttachment[]): string | undefined {
  const images = files.filter((file) => file.status === "success" && VIDEO_GENERATION_SOURCE_MIME_TYPES.includes(file.mimeType));
  if (images.length !== 1) return undefined;
  return parseVideoGenerationMediaId(images[0].id.replace(/^media-/, "")) ?? undefined;
}

// Ordregel tills modellen tolkar avsikten. Singular och plural; «klipp» och
// «videoklipp» är båda. Bestämd form («videon», «filmerna») och sammansättningar
// («videosektion», «video-sektion», «videoöversikt») pekar på något annat och
// träffar inte. Ordgränsen är Unicode-medveten, så «ö» räknas som bokstav.
const SIZE = String.raw`(?:(?:ny|nytt|nya|kort|korta|new|short|fem sekunders|5 sekunders|5-second)\s+)*`;
const SINGULAR = String.raw`(?:videofilm|videoklipp|filmklipp|video clip|video|film|clip|klipp)`;
const NOUN = String.raw`(?:videofilmer|videofilm|videoklipp|filmklipp|video clips|video clip|videos|videor|video|filmer|films|film|clips|clip|klipp)`;
const NOUN_END = String.raw`${UNICODE_WB_RIGHT}(?!-)`;
// Beställning: verbet säger att något nytt ska skapas; artikeln är valfri.
const ORDER = String.raw`(?:(?:hej[,!]?\s*)?(?:kan|skulle|vill)\s+du\s+(?:snälla\s+)?|(?:snälla|please)\s+|jag\s+vill\s+(?:att\s+du\s+)?)?(?<verb>skapa|generera|gör|göra|beställ|köp|generate|create|make)\s+(?<article>(?:en|ett|a|one|några|some)\s+)?${SIZE}(?<noun>${NOUN})${NOUN_END}`;
// Plural, eller «klipp» utan artikel, kan betyda flera videor; panelen beställer en.
const PLURAL_NOUN = /^(?:videofilmer|video clips|videos|videor|filmer|films|clips|videoklipp|filmklipp|klipp)$/i;
// «Gör videor mindre på mobil» och «Make clips loop» är stilinstruktioner. I
// plural beställer «gör»/«make» därför bara när meningen slutar vid substantivet,
// ett kolon följer eller nästa ord är av, från, där, som, med, om (of, from,
// where, that, which, with, about). «På» och «för» står lika ofta i
// stilinstruktioner («Gör videor på mobilen mindre») och räknas inte.
// Singular utan artikel («Gör video om vårt företag») beställer som förut.
const MAKE_VERB = /^(?:gör|göra|make)$/iu;
const DESCRIPTION_START = new RegExp(String.raw`^(?:[\s.!?]*$|\s*:|\s+(?:av|från|där|som|med|om|of|from|where|that|which|with|about)${UNICODE_WB_RIGHT})`, "iu");
// «Jag vill ha en video» och «lägg till en video» kan gälla en befintlig film.
// De kräver obestämd singular och öppnar bara beställningen, där kunden ser
// priset och själv beställer. «Lägg till» ger ingen beskrivning och därmed
// aldrig en förgodkänd körning, inte ens med budgettak i meddelandet.
const WANT = String.raw`jag\s+(?:vill|skulle\s+vilja)\s+ha\s+(?:en|ett)\s+${SIZE}${SINGULAR}${NOUN_END}`;
const ADD = String.raw`(?:(?:kan|skulle|vill)\s+du\s+(?:snälla\s+)?lägga|(?:snälla\s+)?lägg)\s+till\s+(?:en|ett)\s+${SIZE}${SINGULAR}${NOUN_END}`;
const REQUEST = new RegExp(String.raw`^(?:${ORDER}|(?<want>${WANT})|(?<add>${ADD}))`, "iu");
const DECLINED = /\b(?:skapa inte|generera inte|just show me how|utan att (?:skapa|generera)|hur (?:man|jag) (?:skapar|genererar))\b/i;
// En länk eller en videotjänst betyder en befintlig film som ska bäddas in.
const EXTERNAL_VIDEO = /https?:\/\/|\bwww\.|\byoutu\.?be|\bvimeo/i;
const EXISTING_VIDEO = /\b(?:befintlig|uppladdad|laddat upp|laddade upp|laddar upp|mediebank|från min|redan)|\.(?:mp4|webm|mov)\b/i;

export function resolveVideoGenerationIntent(
  input: string,
  files: readonly IntentAttachment[],
): VideoGenerationIntent | undefined {
  // This is an action on an explicit user request. Mentions of video, existing
  // embeds and questions about the feature must keep their normal route.
  const text = input.trim();
  const request = REQUEST.exec(text);
  if (!request || DECLINED.test(text) || EXTERNAL_VIDEO.test(text)) return undefined;
  const addForm = Boolean(request.groups?.add);
  const order = !addForm && !request.groups?.want;
  const article = request.groups?.article?.trim() ?? "";
  const single = !order || /^(?:en|ett|a|one)$/i.test(article);
  // Budgettaket gäller en video. Flera öppnar beställningen och kunden beställer själv.
  const several = !single && (Boolean(article) || PLURAL_NOUN.test(request.groups?.noun ?? ""));
  if ((addForm || request.groups?.want) && EXISTING_VIDEO.test(text)) return undefined;
  // «Kan du skapa videor?» utan artikel och utan beskrivning är en fråga om funktionen.
  if (!addForm && !request.groups?.want && !request.groups?.article && /\?$/.test(text) &&
      !text.slice(request[0].length).replace(/[\s?!.]+/g, "")) return undefined;

  const budget = /(?:^|[.!?;]\s+)(?:jag godkänner (?:högst|max(?:imalt)?)|du får (?:använda|spendera) (?:högst|max(?:imalt)?)|i (?:approve|authorize) (?:up to|at most))\s+([1-9]\d{0,5})\s+(?:krediter|credits)\.?$/i.exec(text);
  const command = budget ? text.slice(0, budget.index) : text;
  const rest = command.slice(request[0].length);
  if (several && MAKE_VERB.test(request.groups?.verb ?? "") && !DESCRIPTION_START.test(rest)) return undefined;
  // «Lägg till en video i heron»: resten är platsen, och beskrivningen skriver kunden i beställningen.
  const insert = addForm ? undefined : /\b(?:och|and)\s+(?:lägg (?:in|till)|bädda in|infoga|placera|sätt in|embed|insert|add)\b/i.exec(rest);
  const placement = addForm
    ? rest.replace(/^\s*[:;,.–-]?\s*/, "").replace(/[.!?]+$/, "").trim()
    : insert ? rest.slice(insert.index + insert[0].length).trim() : "";
  const prompt = addForm ? "" : (insert ? rest.slice(0, insert.index) : rest)
    .replace(/^\s*[:;,.–-]?\s*/, "").replace(/[.!?]+$/, "").trim();
  const sourceMediaId = selectedImageId(files);

  return {
    prompt: prompt && !/^(?:från|av|from|using)\s+(?:den |min |mina |the |my )?(?:bifogade|valda|attached|selected)?\s*(?:startbilden|bilden|bilderna|bilder|bild|image|photo|images|photos)$/i.test(prompt) ? prompt : "",
    insert: addForm || Boolean(insert),
    ...(placement ? { placement } : {}),
    ...(budget && !several ? { approvedCredits: Number(budget[1]) } : {}),
    ...(sourceMediaId ? { sourceMediaId } : {}),
  };
}
