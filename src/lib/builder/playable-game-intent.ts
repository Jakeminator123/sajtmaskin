import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { outsidePageSubject } from "./page-subject";
import { isTermFullyNegated } from "./prompt-negation";

const GAME_HEAD = String.raw`(?:spel(?:et)?|games?)`;
const GAME_TITLE = String.raw`(?:pac-?man|snake|tetris|breakout|pong|arkanoid|space-?invaders|flappy-?bird|asteroids|frogger|galaga)`;
const GAME = String.raw`(?:${GAME_HEAD}|(?:playable|spelbar[ta]?)\s+canvas|(?:tv|video|dator|browser|webb|mini|quiz|reaktion|minnes|pussel|skriv|arkad|platformer)-?spel|(?:mini|quiz|reaction|memory|puzzle|typing|arcade|idle)-?game|platformer|rogue-?like|idle-?clicker|shoot-?em-?up|shmup|bullet-?hell|${GAME_TITLE}(?:[\s-]*${GAME_HEAD})?|${GAME_TITLE}-(?:inspirera(?:d|t|de)|inspired|style)\s+${GAME_HEAD})`;
const PLAYABLE = String.raw`(?:spelbar[ta]?|klickbart|interaktiv[ta]?|playable|interactive)`;
// The game must finish the ordered noun phrase. A bare title followed by
// another noun or a hyphen modifier (such as "Pong tournament landing page")
// describes that thing. A recognized game compound or explicit game head can qualify.
const GAME_OBJECT_END = String.raw`(?=\s*(?:$|[.,!?;:)–—\r\n])|\s+(?:med|på|till|för|av|i|om|som|där|och|eller|with|on|to|for|of|by|about|that|where|using|in|and|or)(?![\p{L}\p{N}]))`;
const GAME_OBJECT = String.raw`(?:(?:en|ett|det|mitt|eget|egen|litet|liten|enkelt|enkel|nytt|ny|separat|fristående|svensk[at]?|a|an|the|my|small|tiny|simple|new|separate|additional|original|swedish|working|fungerande|${PLAYABLE}|browser|webb?|canvas|arcade|2d|3d)[\s-]+){0,7}["“']?${GAME}["”']?(?:\s+(?:demo|prototyp|prototype))?${GAME_OBJECT_END}`;
const GAME_ORDER_VERB = String.raw`(?:bygg(?:a)?|skapa(?:r)?|gör|utveckla|implementera|behöver|vill ha|lägg(?:a)?(?:\s+nu)?\s+(?:till|tillbaka)|build|create|make|develop|implement|add|restore|include|need|want)`;
const VISITOR = String.raw`(?:besök(?:are(?:n)?|arna)|använd(?:are(?:n)?|arna)|visitors?|users?|players?)`;

/** An actual deliverable or visitor action, rather than a game as the site's subject. */
export const PLAYABLE_GAME_ORDER_PATTERNS = [
  uWordRegex(String.raw`${GAME_ORDER_VERB}\s+${GAME_OBJECT}`),
  uWordRegex(String.raw`${GAME_ORDER_VERB}\s+[^.!?;\n]{1,120}\s+(?:med|with|inklusive|including|och|and)\s+(?:(?:ett|en|a|an)\s+)?(?:${PLAYABLE}|separat|fristående|separate|additional)\s+${GAME_OBJECT}`),
  uWordRegex(String.raw`(?:lägg(?:\s+nu)?\s+till|add|include)\s+[^.!?;\n]{2,100},\s*(?:(?:ett|en|a|an)\s+)?${PLAYABLE}\s+${GAME_OBJECT}`),
  uWordRegex(String.raw`(?:(?:låt|let)\s+${VISITOR}\s+|${VISITOR}\s+(?:ska kunna|kan|should be able to|can)\s+)(?:spela|play)\s+${GAME_OBJECT}`),
  new RegExp(String.raw`^\s*(?:(?:ett|en|a|an)\s+)?${PLAYABLE}\s+${GAME_OBJECT}(?:\s+(?:där|where|på|on|med|with)\s+[^.!?]+)?[.!?]?\s*$`, "iu"),
  /^\s*(?:(?:en|ett|a)\s+)?(?:playable|spelbar[ta]?)\s+canvas[.!?]?\s*$/iu,
];

export function explicitlyRequestsPlayableGame(prompt: string): boolean {
  const order = outsidePageSubject(prompt) ?? prompt;
  return PLAYABLE_GAME_ORDER_PATTERNS.some((pattern) => pattern.test(order) && !isTermFullyNegated(order, pattern));
}
