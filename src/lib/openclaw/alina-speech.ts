const marker = "[ALINA-TAL]";
const proposalMarker = "[DEMOFÖRSLAG]";
const chatReference = "Hela svaret finns i chatten.";
export const ALINA_SPEECH_HEADER = "X-Alina-Speech";

export const ALINA_SPEECH_PROMPT =
  "Skriv hela svaret som vanligt. Vid fler än tre meningar eller över 300 tecken, " +
  "avsluta efter eventuella åtgärder med [ALINA-TAL] på en egen rad och en separat muntlig " +
  "sammanfattning på svenska. Läs hela ditt svar innan du formulerar en eller två korta " +
  "meningar med huvudslutsatsen, viktiga förbehåll och eventuellt nästa steg. Håll taldelen " +
  "inom 240 tecken. Utelämna introduktion, hänvisning till chatten, rubrik, kod och länkar " +
  "i taldelen. Korta svar behöver ingen separat taldel.";

function readSections(raw: string, demo: boolean) {
  const sections = { full: "", spoken: "", proposal: "" };
  let section: keyof typeof sections = "full";
  let fence = "";
  let proposalCount = 0;
  for (const line of raw.split("\n")) {
    const trimmed = line.trimStart();
    const delimiter = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (!fence && !delimiter) {
      const tag = [marker, ...(demo ? [proposalMarker] : [])].find(
        (candidate) => line.startsWith(candidate) && (!line[candidate.length] || /\s/.test(line[candidate.length])),
      );
      if (tag) {
        section = tag === marker ? "spoken" : "proposal";
        if (section === "proposal") proposalCount++;
        sections[section] += trimmed.slice(tag.length).trim() + "\n";
        continue;
      }
    }
    sections[section] += line + "\n";
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter.startsWith(fence) && !trimmed.slice(delimiter.length).trim()) fence = "";
    }
  }
  return { full: sections.full.trimEnd(), spoken: sections.spoken.trim(),
    proposal: proposalCount === 1 ? sections.proposal.trim() : "", fence };
}

export function splitDemoAlinaReply(raw: string) {
  const { full, spoken, proposal } = readSections(raw, true);
  return { full, spoken, proposal };
}

export function splitAlinaSpeech(raw: string) {
  const { full, spoken, fence } = readSections(raw, false);
  // A streamed marker can arrive in several chunks. Leave code examples visible.
  const tail = raw.slice(raw.lastIndexOf("\n") + 1);
  if (!fence && tail.startsWith("[") && marker.startsWith(tail) && raw.includes("\n")) {
    return { full: full.replace(/\n\[[^\n]*$/, ""), spoken };
  }
  return { full: spoken || full !== raw.trimEnd() ? full : raw, spoken };
}

function speechText(value: string) {
  return value.replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/https?:\/\/\S+/g, "")
    .replace(/^(?:[ \t]*(?:#{1,6}|[-*>]|\d+[.)])[ \t]+)+/gm, "").replace(/[*_`]/g, "").trim();
}

const segmenter = new Intl.Segmenter("sv", { granularity: "sentence" });

function sentences(text: string) {
  return text.split(/\n+/).flatMap((line) => Array.from(segmenter.segment(line), ({ segment }) => segment.trim())).filter(Boolean);
}

export function alinaSpeechVersion(full: string, spoken?: string) {
  const answer = full.replace(/\n\nKällor:\n(?:https?:\/\/\S+\s*)+$/iu, "");
  const plain = speechText(answer);
  const parts = sentences(plain);
  if (plain && answer.length <= 300 && parts.length <= 3) return { text: plain, summary: false };

  const proposed = sentences(speechText(spoken || ""));
  if (proposed.length > 0 && proposed.length <= 2 && proposed.join(" ").length <= 300) {
    const summary = proposed.join(" ").replace(/([^.!?…])$/u, "$1.");
    return { text: "Jag sammanfattar. " + summary + " " + chatReference, summary: true };
  }
  // Quote intact sentences if the model omitted its summary. Don't present an excerpt as the conclusion.
  const excerpts = [...new Set([parts[0], parts.at(-1)])]
    .filter((part): part is string => Boolean(part && part.length <= 130))
    .map((part) => part.replace(/([^.!?…])$/u, "$1."));
  const excerpt = excerpts.length ? "Ur mitt svar. " + excerpts.join(" ") + " " : "";
  return { text: excerpt + chatReference, summary: true };
}
