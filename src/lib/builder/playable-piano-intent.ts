import { UNICODE_WB_RIGHT, uWordRegex } from "@/lib/utils/unicode-word-boundary";

const PIANO_MODIFIER = String.raw`(?:acoustic|electric|electronic|grand|upright|concert|virtual|interactive|akustisk(?:t|a)?|digital(?:t|a)?|elektrisk(?:t|a)?|elektronisk(?:t|a)?|stående|konsert|virtuell(?:t|a)?|interaktiv(?:t|a)?)`;
const PIANO_NAME = String.raw`(?:${PIANO_MODIFIER}[-\s]+){0,3}(?:piano(?:t|n|na|s)?|flygel(?:n|ar|arna)?)`;

/** Require an instrument, even when its type is described before its name. */
export const PLAYABLE_PIANO_PATTERN = uWordRegex(
  String.raw`(?:(?:playable|interactive|virtual|spelbar(?:t|a)?|interaktiv(?:t|a)?|digitalt)[-\s]+|(?:play|spela)\s+(?:(?:on|på)\s+)?(?:(?:a|an|the|en|ett|den|det)\s+)?)${PIANO_NAME}`,
);

/** Apply after a generic playability word without suppressing a separate game match. */
export const EXCLUDE_PIANO_AFTER_PLAYABILITY = String.raw`(?![-\s]+${PIANO_NAME}${UNICODE_WB_RIGHT})`;
