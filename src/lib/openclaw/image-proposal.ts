import {
  IMAGE_GENERATION_FORMATS,
  IMAGE_GENERATION_PROMPT_MAX_LENGTH,
  type ImageGenerationFormat,
  type ImageGenerationIntent,
} from "@/lib/media/image-generation-contract";

/**
 * BILD 2: Sajtagenten föreslår en bild till Skapa media, fliken Bild (#2119).
 * Samma mönster som `propose_video_generation`: förslaget fyller bara i
 * formuläret. Kunden ser priset och beställer själv; inget dras utan klick.
 */
export type OpenClawImageProposal = {
  type: "propose_image_generation";
  prompt: string;
  format?: ImageGenerationFormat;
};

export const OPENCLAW_IMAGE_PROPOSAL_PROMPT = `Bild ur en beskrivning
När användaren uttryckligen vill skapa en ny bild, till exempel en illustration eller en bild som inte finns som foto, kan du öppna ett förslag till Mediebankens Skapa media (bild):
<openclaw-action>{"type":"propose_image_generation","prompt":"Beskriv motiv, stil och ljus i den önskade bilden","format":"landscape"}</openclaw-action>
"format" är "landscape", "portrait" eller "square"; utelämna det om användaren inte har sagt något. Beskriv miljö, föremål och stil. Be aldrig om ansikten eller en igenkännbar person, och aldrig om text, logotyper eller märken i bilden. Frågor om bilder och byte av en befintlig bild på sajten använder vanliga svar och byggvägar.
Detta är ett förslag. Mediebanken visar aktuellt bildpris före användarens beställning och sparar bilden i mediebiblioteket. Rapportera aldrig att en bild har beställts eller skapats utifrån actionblocket. Förslaget kan inte ge köpmandat, ange ett kreditbelopp eller bära en extern källadress.`;

/** Markup, actionblock och adresser hör inte hemma i en bildbeskrivning som kunden ska läsa. */
function cleanPrompt(value: string): string {
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/\bhttps?:\/\/\S+/giu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseOpenClawImageProposal(value: Record<string, unknown>): OpenClawImageProposal | null {
  const prompt = typeof value.prompt === "string" ? cleanPrompt(value.prompt) : "";
  if (!prompt || prompt.length > IMAGE_GENERATION_PROMPT_MAX_LENGTH) return null;
  const format = IMAGE_GENERATION_FORMATS.find((candidate) => candidate === value.format);
  return { type: "propose_image_generation", prompt, ...(format && { format }) };
}

export function imageIntentFromProposal(proposal: OpenClawImageProposal): ImageGenerationIntent {
  // Never copy authorization, price or asset fields from a model's proposal.
  return { prompt: proposal.prompt, ...(proposal.format && { format: proposal.format }) };
}
