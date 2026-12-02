import { UNICODE_WB_RIGHT, uWordRegex } from "@/lib/utils/unicode-word-boundary";

const PIANO_MODIFIER = String.raw`(?:acoustic|electric|electronic|grand|upright|concert|virtual|interactive|akustisk(?:t|a)?|digital(?:t|a)?|elektrisk(?:t|a)?|elektronisk(?:t|a)?|stående|konsert|virtuell(?:t|a)?|interaktiv(?:t|a)?)`;
const PIANO_NAME = String.raw`(?:${PIANO_MODIFIER}[-\s]+){0,3}(?:piano(?:t|n|na|s)?|flygel(?:n|ar|arna)?)`;
const PLAY_PIANO = String.raw`(?:play|spela)\s+(?:(?:on|på)\s+)?(?:(?:a|an|the|en|ett|den|det)\s+)?${PIANO_NAME}`;
const WEBSITE_CONTEXT = String.raw`(?:direkt\s+)?(?:på\s+(?:sidan|sajten|webbplatsen|webben)|i\s+webbläsaren)|(?:right\s+|directly\s+)?(?:on\s+the\s+(?:site|website|page)|in\s+(?:the|their)\s+browser)`;
const VISITOR = String.raw`(?:besökar(?:e|en|na)|användar(?:e|en|na)|kund(?:en|er|erna))`;
const VISITOR_PLAYBACK = [
  String.raw`låt\s+(?:${VISITOR}|mig|oss)\s+(?:få\s+|kunna\s+)?`,
  String.raw`(?:${VISITOR}|man|jag|vi)\s+(?:kan|ska\s+kunna|får)\s+`,
  String.raw`(?:let|allow)\s+(?:visitors?|users?|customers?|me|us)\s+(?:to\s+)?`,
  String.raw`(?:visitors?|users?|customers?|I|we)\s+(?:can|should\s+be\s+able\s+to)\s+`,
].join("|");

/** A digital piano can be a product. Require an interaction request for the instrument. */
export const PLAYABLE_PIANO_PATTERN = uWordRegex(
  String.raw`(?:playable|interactive|virtual|spelbar(?:t|a)?|interaktiv(?:t|a)?|virtuell(?:t|a)?)[-\s]+${PIANO_NAME}|(?:${VISITOR_PLAYBACK})${PLAY_PIANO}|${PLAY_PIANO}\s+(?:${WEBSITE_CONTEXT})`,
);

/** Apply after a generic playability word without suppressing a separate game match. */
export const EXCLUDE_PIANO_AFTER_PLAYABILITY = String.raw`(?![-\s]+${PIANO_NAME}${UNICODE_WB_RIGHT})`;
