import { describe, expect, it } from "vitest";
import { photoMatchesExclusion, stockPhotoOrder } from "./stock-photo-exclusions";
import { matchingVerifiedStockPhoto } from "./verified-stock-photos";

// Build V1 2026-12-11 (a tennis school): the model's gallery-lead slot, verbatim.
const V1_SUBJECT = "close-up of a tennis racket and tennis balls beside a white tennis court line in natural daylight";
const V1_AVOID = "padel badminton table tennis";

// What resolvePriorityStockPhoto passes for a slot: the customer's order and the
// subject's own "no …" word for word, the model's avoid against the subject.
function slotExclusions(subject: string, avoid: string, order = "") {
  const own = stockPhotoOrder(subject);
  return {
    exclusions: [...stockPhotoOrder(order).excluded, ...own.excluded],
    slot: { avoid, subject: own.positive },
  };
}

describe("photoMatchesExclusion", () => {
  describe("V1: avoid=padel badminton table tennis on a tennis slot", () => {
    const { exclusions, slot } = slotExclusions(V1_SUBJECT, V1_AVOID);

    it.each([
      "a tennis racket and two tennis balls on a court",
      "tennis racket and balls on white line of hard court",
      "green tennis ball near white line",
      V1_SUBJECT,
    ])("keeps the tennis photo %j", (description) => {
      expect(photoMatchesExclusion(description, exclusions, false, slot)).toBe(false);
    });

    it.each([
      "padel racket on court",
      "badminton shuttlecock",
      "table tennis paddle and ball",
      "close-up of a padel racket and tennis balls beside a white tennis court line in natural daylight",
    ])("still excludes %j", (description) => {
      expect(photoMatchesExclusion(description, exclusions, false, slot)).toBe(true);
    });

    it("strikes every tennis photo when the same words are a word-for-word exclusion (the old behaviour)", () => {
      expect(photoMatchesExclusion("a tennis racket and two tennis balls on a court", [V1_AVOID])).toBe(true);
    });
  });

  // Mergvakten PR #2187, F1: a filler word in the customer's clause took the
  // place of the subject word, and the customer's photo slipped through.
  describe("the customer's own exclusions strike word for word", () => {
    it.each([
      ["No dogs please.", "dog friendly cafe interior", "a dog lying on the cafe floor"],
      ["Italiensk restaurang. Ingen pizza på bilderna.", "italian restaurant interior with pizza oven",
        "pizza on a wooden table in an italian restaurant"],
      ["Hundvänligt kafé. Inga hundar alls, tack.", "hundvänligt kafé med hundar", "hundar i ett kafé"],
      ["A dog-friendly cafe without any dogs in the pictures", "dog friendly cafe interior", "a dog lying on the cafe floor"],
      ["En tennisskola. Undvik table tennis.", V1_SUBJECT, "a tennis racket and two tennis balls on a court"],
    ])("%j strikes the photo whatever the slot's subject names", (order, slotSubject, description) => {
      const { exclusions, slot } = slotExclusions(slotSubject, "", order);
      expect(photoMatchesExclusion(description, exclusions, false, slot)).toBe(true);
    });

    it("strikes the verified open photo on a customer's word the slot also names", () => {
      const boxes = [{ width: 1440, height: 900 }, { width: 375, height: 500 }];
      expect(matchingVerifiedStockPhoto("choir singers with sheet music", "",
        "Repetition med vår kör. No sheet music please.", boxes)).toBeUndefined();
    });
  });

  describe("real exclusions are not weakened", () => {
    it.each([
      ["English customer order", "cosy cafe interior", "", "Ett mysigt kafé. No dogs.", "a dog lying on the cafe floor"],
      ["Swedish customer order", "mysigt kafé", "", "Ett mysigt kafé, inga hundar", "två hundar i ett kafé"],
      ["the slot's own clause", "cosy cafe interior, no dogs", "", "", "a dog lying on the cafe floor"],
      ["the slot's own clause with a filler word", "dog friendly cafe, no dogs please", "", "", "a dog lying on the cafe floor"],
      ["a dog slot whose only exclusion is dogs", "dog walker in a park", "dogs", "", "dog walker with two dogs in a park"],
      ["a listed item on a dog slot", "dog walker in a park", "", "No cats or dogs.", "dog walker with two dogs in a park"],
      ["a Swedish listed item", "hundar som leker", "", "Inga katter eller hundar", "hundar som leker i snön"],
      ["a comma-listed item", "dog walker in a park", "", "No cats, dogs.", "dog walker with two dogs in a park"],
      ["an avoid item made only of subject words", "dog walker in a park", "cats or dogs", "", "dog walker with two dogs in a park"],
      ["undvik padel on a tennis site", V1_SUBJECT, "", "En tennisskola i Göteborg. Undvik padel.", "padel court at a tennis club"],
      ["padel among commas", V1_SUBJECT, "padel, badminton, table tennis", "", "padel players on court"],
    ])("%s", (_case, slotSubject, avoid, order, description) => {
      const { exclusions, slot } = slotExclusions(slotSubject, avoid, order);
      expect(photoMatchesExclusion(description, exclusions, false, slot)).toBe(true);
    });

    it("keeps people exclusions whatever the subject names", () => {
      const { exclusions, slot } = slotExclusions("group of people training in a gym", "people");
      expect(photoMatchesExclusion("empty gym with weights", exclusions, false, slot)).toBe(true);
      expect(photoMatchesExclusion("people lifting weights", exclusions, true, slot)).toBe(true);
      expect(photoMatchesExclusion("empty gym with weights", exclusions, true, slot)).toBe(false);
    });

    it.each([
      ["children", "children playing football", "children playing football on grass"],
      ["concert choir", "choir rehearsal", "choir rehearsal in a church"],
      ["inomhus", "indoor climbing wall", "indoor climbing gym"],
    ])("keeps the trait exclusion %j on the subject %j", (avoid, slotSubject, description) => {
      const { exclusions, slot } = slotExclusions(slotSubject, avoid);
      expect(photoMatchesExclusion(description, exclusions, false, slot)).toBe(true);
    });
  });

  describe("multi-word exclusions", () => {
    const { exclusions, slot } = slotExclusions("tennis court at sunset", "table tennis");

    it("keeps the subject and excludes the neighbouring sport", () => {
      expect(photoMatchesExclusion("empty tennis court at sunset", exclusions, false, slot)).toBe(false);
      expect(photoMatchesExclusion("table tennis paddles", exclusions, false, slot)).toBe(true);
    });

    it("treats a comma-separated item on its own", () => {
      const listed = slotExclusions("tennis court at sunset", "padel, table tennis");
      expect(photoMatchesExclusion("empty tennis court at sunset", listed.exclusions, false, listed.slot)).toBe(false);
      expect(photoMatchesExclusion("padel court", listed.exclusions, false, listed.slot)).toBe(true);
    });

    // Mergvakten PR #2187, F3.
    it.each([
      ["Cats OR dogs", "dog grooming salon", "dog on a grooming table"],
      ["Katter ELLER hundar", "hundtrim med hundar", "hundar på trimbordet"],
    ])("splits %j on its list word whatever the case", (avoid, slotSubject, description) => {
      const { exclusions, slot } = slotExclusions(slotSubject, avoid);
      expect(photoMatchesExclusion(description, exclusions, false, slot)).toBe(true);
    });
  });

  describe("inflections", () => {
    it("matches plural exclusion words against the singular subject word", () => {
      const { exclusions, slot } = slotExclusions("a dog walking on the beach", "hot dogs");
      expect(photoMatchesExclusion("dog running in the sand", exclusions, false, slot)).toBe(false);
      expect(photoMatchesExclusion("hot dog stand on the beach", exclusions, false, slot)).toBe(true);
    });

    it("matches -ies plurals against the -y subject word", () => {
      const { exclusions, slot } = slotExclusions("baby swimming lesson", "crying babies");
      expect(photoMatchesExclusion("baby swimming with parent", exclusions, false, slot)).toBe(false);
      expect(photoMatchesExclusion("crying toddler in a pool", exclusions, false, slot)).toBe(true);
    });
  });

  describe("Swedish", () => {
    it("drops a subject word from a Swedish keyword list", () => {
      const { exclusions, slot } = slotExclusions("golfbana i solnedgång", "minigolf golfbana");
      expect(photoMatchesExclusion("golfbana vid havet", exclusions, false, slot)).toBe(false);
      expect(photoMatchesExclusion("minigolf med hinder", exclusions, false, slot)).toBe(true);
    });
  });

  describe("the verified open photo", () => {
    const boxes = [{ width: 1440, height: 900 }, { width: 375, height: 500 }];

    it("is not struck by an avoid word its slot names", () => {
      expect(matchingVerifiedStockPhoto("choir singers with sheet music", "sheet music stand", "Repetition med vår kör", boxes)?.credit.license)
        .toBe("CC0");
    });

    it("is still struck by an avoid word of its own", () => {
      expect(matchingVerifiedStockPhoto("choir singers with sheet music", "church", "Repetition med vår kör", boxes)).toBeUndefined();
      expect(matchingVerifiedStockPhoto("choir singers with sheet music", "sheet music noter", "Repetition med vår kör", boxes)).toBeUndefined();
    });

    it("is struck word for word by the exclusions passed beside the avoid", () => {
      expect(matchingVerifiedStockPhoto("choir singers with sheet music", "", "Repetition med vår kör", boxes,
        ["sheet music please"])).toBeUndefined();
    });
  });

  describe("no exclusions", () => {
    it.each([[""], ["   "]])("excludes nothing for %j", (exclusion) => {
      expect(photoMatchesExclusion("tennis racket on a court", [exclusion], false, { avoid: exclusion, subject: "tennis racket" })).toBe(false);
      expect(photoMatchesExclusion("tennis racket on a court", [])).toBe(false);
    });
  });
});
