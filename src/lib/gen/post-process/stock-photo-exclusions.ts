import { CLAUSE_BOUNDARY_RE } from "@/lib/builder/prompt-negation";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";

const OMIT = uWordRegex("visa inte|använd inte|lägg inte till|do not (?:show|use|include)|don't (?:show|use|include)|ta bort|remove|utan|undvik|utelämna|ingen|inga|inget|excluding|exclude|omit|avoid|without|inte(?!\\s+bara)|not(?!\\s+(?:only|just))|no");
const PEOPLE = uWordRegex("person(?:s|er|erna)?|people|human(?:s)?|människ(?:a|an|or|orna)|folk|ansikten?|faces?|modeller?|models?");
const EMPTY = uWordRegex("empty|unoccupied|uninhabited");
const TRAITS = [
  uWordRegex("adults?|vux(?:en|na)"),
  uWordRegex("children|child|kids?|barn(?:en)?"),
  uWordRegex("choirs?|choral|singers?|vocal ensemble|kör(?:en|er|erna|sång(?:are)?)?|sångare"),
  uWordRegex("rehears(?:al|als|ing)|practic(?:e|ing)|rep(?:etition(?:en|er|erna|srum(?:met)?)?)?|repeterar|repeterande|stämrep|övning(?:en|ar|arna)?"),
  uWordRegex("portraits?|porträtt(?:et|en)?|headshots?"),
  uWordRegex("indoor(?:s)?|inomhus(?:bild(?:er)?)?|interiors?|interiör(?:en|er|erna)?"),
  uWordRegex("church(?:es)?|sanctuary|kyrk(?:a|an|or|orna)|kyrkolokal(?:en)?"),
  uWordRegex("outdoor(?:s)?|open air|outside|utomhus(?:bild(?:er)?)?"),
  uWordRegex("concerts?|stage|audiences?|performance|konsert(?:en|er)?|scen(?:en)?|publik(?:en)?|framträdande"),
];

export function stockPhotoOrder(order: string) {
  const positive: string[] = [];
  const excluded: string[] = [];
  for (const clause of order.split(CLAUSE_BOUNDARY_RE)) {
    const negation = OMIT.exec(clause);
    if (!negation) {
      positive.push(clause);
      continue;
    }
    positive.push(clause.slice(0, negation.index));
    excluded.push(clause.slice(negation.index + negation[0].length));
  }
  return { positive: positive.join(" "), excluded };
}

export function photoTerms(value: string) {
  return [...new Set((value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => word.length > 2 && !["the", "and", "with", "for", "from", "photo", "image", "picture", "showing",
      "eller", "och", "med", "från", "för", "bild", "bilder", "foto", "foton", "relevant", "visar"].includes(word))
    .map((word) => word.replace(/ies$/, "y").replace(/(?<=.{3})s$/, "")))];
}

const LIST_SEPARATOR = /[,/]|\s+(?:or|and|nor|eller|och|samt)\s+/iu;

// A word the slot's own subject also names only narrows the model's avoid:
// "avoid=padel badminton table tennis" on a tennis slot excludes padel, badminton
// and table, not every tennis photo. Each listed item ("cats or dogs") stands
// alone, and an item made only of subject words still counts.
function avoidTerms(avoid: string, subjectTerms: ReadonlySet<string>) {
  return avoid.split(LIST_SEPARATOR).flatMap((item) => {
    const terms = photoTerms(item);
    const own = terms.filter((term) => !subjectTerms.has(term));
    return own.length ? own : terms;
  });
}

/** The `avoid` the model wrote for an image slot, and the slot's subject it is read against. */
export type SlotAvoid = { avoid: string; subject: string };

/**
 * `exclusions` (the customer's order, the subject's own "no …") strike word for
 * word. Only `slot.avoid` drops the words its subject also names.
 */
export function photoMatchesExclusion(description: string, exclusions: readonly string[], peopleFree = false, slot?: SlotAvoid) {
  const terms = new Set(photoTerms(description));
  const strikes = (excluded: string, words: (value: string) => string[]) =>
    (PEOPLE.test(excluded) && (!peopleFree || PEOPLE.test(description))) ||
    TRAITS.some((trait) => trait.test(excluded) && trait.test(description)) ||
    words(excluded.replace(PEOPLE, "")).some((term) => terms.has(term));
  if (exclusions.some((excluded) => strikes(excluded, photoTerms))) return true;
  if (!slot) return false;
  const subjectTerms = new Set(photoTerms(slot.subject));
  return strikes(slot.avoid, (value) => avoidTerms(value, subjectTerms));
}

export function photoIsDescribedAsEmpty(description: string) {
  return EMPTY.test(description);
}
