import { describe, expect, it } from "vitest";
import { photoMatchesExclusion, stockPhotoOrder } from "./stock-photo-exclusions";
import { matchingVerifiedStockPhoto } from "./verified-stock-photos";

// Build V1 2026-12-11 (a tennis school): the model's gallery-lead slot, verbatim.
const V1_SUBJECT = "close-up of a tennis racket and tennis balls beside a white tennis court line in natural daylight";
const V1_AVOID = "padel badminton table tennis";

// The exclusions resolvePriorityStockPhoto builds for a slot without a customer order.
function slotExclusions(subject: string, avoid: string, order = "") {
  const slot = stockPhotoOrder(subject);
  return { subject: slot.positive, exclusions: [avoid, ...stockPhotoOrder(order).excluded, ...slot.excluded] };
}

describe("photoMatchesExclusion", () => {
  describe("V1: avoid=padel badminton table tennis on a tennis slot", () => {
    const { subject, exclusions } = slotExclusions(V1_SUBJECT, V1_AVOID);

    it.each([
      "a tennis racket and two tennis balls on a court",
      "tennis racket and balls on white line of hard court",
      "green tennis ball near white line",
      V1_SUBJECT,
    ])("keeps the tennis photo %j", (description) => {
      expect(photoMatchesExclusion(description, exclusions, false, subject)).toBe(false);
    });

    it.each([
      "padel racket on court",
      "badminton shuttlecock",
      "table tennis paddle and ball",
      "close-up of a padel racket and tennis balls beside a white tennis court line in natural daylight",
    ])("still excludes %j", (description) => {
      expect(photoMatchesExclusion(description, exclusions, false, subject)).toBe(true);
    });

    it("excluded every tennis photo when the subject is not given (the old behaviour)", () => {
      expect(photoMatchesExclusion("a tennis racket and two tennis balls on a court", exclusions)).toBe(true);
    });
  });

  describe("real exclusions are not weakened", () => {
    it.each([
      ["English customer order", "cosy cafe interior", "", "Ett mysigt kafé. No dogs.", "a dog lying on the cafe floor"],
      ["Swedish customer order", "mysigt kafé", "", "Ett mysigt kafé, inga hundar", "två hundar i ett kafé"],
      ["the slot's own clause", "cosy cafe interior, no dogs", "", "", "a dog lying on the cafe floor"],
      ["a dog slot whose only exclusion is dogs", "dog walker in a park", "dogs", "", "dog walker with two dogs in a park"],
      ["a listed item on a dog slot", "dog walker in a park", "", "No cats or dogs.", "dog walker with two dogs in a park"],
      ["a Swedish listed item", "hundar som leker", "", "Inga katter eller hundar", "hundar som leker i snön"],
      ["a comma-listed item", "dog walker in a park", "", "No cats, dogs.", "dog walker with two dogs in a park"],
      ["undvik padel on a tennis site", V1_SUBJECT, "", "En tennisskola i Göteborg. Undvik padel.", "padel court at a tennis club"],
      ["padel among commas", V1_SUBJECT, "padel, badminton, table tennis", "", "padel players on court"],
    ])("%s", (_case, slotSubject, avoid, order, description) => {
      const { subject, exclusions } = slotExclusions(slotSubject, avoid, order);
      expect(photoMatchesExclusion(description, exclusions, false, subject)).toBe(true);
    });

    it("keeps people exclusions whatever the subject names", () => {
      const { subject, exclusions } = slotExclusions("group of people training in a gym", "people");
      expect(photoMatchesExclusion("empty gym with weights", exclusions, false, subject)).toBe(true);
      expect(photoMatchesExclusion("people lifting weights", exclusions, true, subject)).toBe(true);
      expect(photoMatchesExclusion("empty gym with weights", exclusions, true, subject)).toBe(false);
    });

    it.each([
      ["children", "children playing football", "children playing football on grass"],
      ["concert choir", "choir rehearsal", "choir rehearsal in a church"],
      ["inomhus", "indoor climbing wall", "indoor climbing gym"],
    ])("keeps the trait exclusion %j on the subject %j", (avoid, slotSubject, description) => {
      const { subject, exclusions } = slotExclusions(slotSubject, avoid);
      expect(photoMatchesExclusion(description, exclusions, false, subject)).toBe(true);
    });
  });

  describe("multi-word exclusions", () => {
    const { subject, exclusions } = slotExclusions("tennis court at sunset", "table tennis");

    it("keeps the subject and excludes the neighbouring sport", () => {
      expect(photoMatchesExclusion("empty tennis court at sunset", exclusions, false, subject)).toBe(false);
      expect(photoMatchesExclusion("table tennis paddles", exclusions, false, subject)).toBe(true);
    });

    it("treats a comma-separated item on its own", () => {
      const listed = slotExclusions("tennis court at sunset", "padel, table tennis");
      expect(photoMatchesExclusion("empty tennis court at sunset", listed.exclusions, false, listed.subject)).toBe(false);
      expect(photoMatchesExclusion("padel court", listed.exclusions, false, listed.subject)).toBe(true);
    });
  });

  describe("inflections", () => {
    it("matches plural exclusion words against the singular subject word", () => {
      const { subject, exclusions } = slotExclusions("a dog walking on the beach", "hot dogs");
      expect(photoMatchesExclusion("dog running in the sand", exclusions, false, subject)).toBe(false);
      expect(photoMatchesExclusion("hot dog stand on the beach", exclusions, false, subject)).toBe(true);
    });

    it("matches -ies plurals against the -y subject word", () => {
      const { subject, exclusions } = slotExclusions("baby swimming lesson", "crying babies");
      expect(photoMatchesExclusion("baby swimming with parent", exclusions, false, subject)).toBe(false);
      expect(photoMatchesExclusion("crying toddler in a pool", exclusions, false, subject)).toBe(true);
    });
  });

  describe("Swedish", () => {
    it("drops a subject word from a Swedish keyword list", () => {
      const { subject, exclusions } = slotExclusions("golfbana i solnedgång", "minigolf golfbana");
      expect(photoMatchesExclusion("golfbana vid havet", exclusions, false, subject)).toBe(false);
      expect(photoMatchesExclusion("minigolf med hinder", exclusions, false, subject)).toBe(true);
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
  });

  describe("no exclusions", () => {
    it.each([[[]], [[""]], [["   "]]])("excludes nothing for %j", (exclusions) => {
      expect(photoMatchesExclusion("tennis racket on a court", exclusions, false, "tennis racket")).toBe(false);
      expect(photoMatchesExclusion("tennis racket on a court", exclusions)).toBe(false);
    });
  });
});
