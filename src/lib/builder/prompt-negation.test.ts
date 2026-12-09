import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  excludesPageImages,
  hasNegatedPaymentIntent,
  hasNegatedTerms,
  isCapabilityNegated,
  isTermFullyNegated,
  KASSA_CHECKOUT_STEP_RE,
} from "./prompt-negation";

describe("page-wide image exclusion", () => {
  it.each([
    ["En hemsida utan bilder eller galleri.", true],
    ["En sida utan galleri, video och bilder.", true],
    ["A website without any photos or galleries.", true],
    ["No image galleries or pictures.", true],
    ["En hemsida utan galleri.", false],
    ["No galleries or videos.", false],
    ["En sida utan bilder eller galleri i sidhuvudet.", false],
    ["No photos or galleries in the footer.", false],
    ["En sida utan bilder eller video.", true],
    ["En sida utan video och foton.", true],
    ["En webbplats utan foton, videor och bilder.", true],
    ["A website without any pictures or video.", true],
    ["No videos, films, or photos anywhere.", true],
    ["En sida utan filmer eller videor.", false],
    ["Ingen bild eller video i sidhuvudet.", false],
    ["Sidfoten utan video eller bilder.", false],
    ["No photos or videos in the footer.", false],
    ["En sida utan bilder eller video på produkter.", false],
  ] as const)("%s", (prompt, expected) => {
    assert.equal(excludesPageImages(prompt), expected);
  });
});

describe("kassa in negation and the checkout step (review of #2035, K1/K2)", () => {
  it.each(["Inga kassor på sajten", "Sajten ska inte ha kassan", "Utan kassornas knappar", "Ingen kassa"])(
    "reads every form of kassa as a negated payment: %s",
    (prompt) => {
      assert.equal(hasNegatedPaymentIntent(prompt), true);
      assert.equal(isCapabilityNegated(prompt, "payments"), true);
    },
  );

  it.each([
    ["gå till kassan", true],
    ["Gå vidare till kassan", true],
    ["fortsätt till kassan", true],
    ["fortsätt vidare till kassan", true],
    ["vidare till kassa", false],
    ["Överskottet skickas vidare till kassan", false],
    ["man betalar i kassan", false],
    ["pengarna går till kassan", false],
    ["a-kassan", false],
    ["gå till kassaskåpet", false],
  ] as const)("KASSA_CHECKOUT_STEP_RE on %j is %s", (text, expected) => {
    assert.equal(KASSA_CHECKOUT_STEP_RE.test(text), expected);
  });
});

const WEBGL = /WebGL/iu;

describe("prompt-negation clause period", () => {
  it.each([
    ["Utan betalning med Stripe.", /Stripe/iu],
    ["Without login with Clerk.", /Clerk/iu],
    ["Utan databas med Postgres.", /Postgres/iu],
    ["Utan platformerspel med 3D-fysik.", /3D/iu],
    ["Without login with Clerk and a password.", /password/iu],
    ["No games with 3D and a physics engine.", /physics/iu],
  ] as const)("keeps related modifiers negated: %s", (prompt, term) => {
    assert.equal(isTermFullyNegated(prompt, term), true);
  });

  it("keeps a following term negated after Three.js", () => {
    const prompt = "Använd ingen Three.js eller WebGL-scen.";
    assert.equal(isTermFullyNegated(prompt, /Three\.js/iu), true);
    assert.equal(isTermFullyNegated(prompt, WEBGL), true);
    assert.equal(hasNegatedTerms(prompt, [WEBGL]), true);
  });

  it("keeps a following term negated after Auth.js or a dotted host", () => {
    const auth = "Använd ingen Auth.js eller WebGL-scen.";
    const host = "Använd ingen preview.example.com eller WebGL-scen.";
    assert.equal(isTermFullyNegated(auth, /Auth\.js/iu), true);
    assert.equal(isTermFullyNegated(auth, WEBGL), true);
    assert.equal(hasNegatedTerms(auth, [/Auth\.js/iu, WEBGL]), true);
    assert.equal(isTermFullyNegated(host, /preview\.example\.com/iu), true);
    assert.equal(isTermFullyNegated(host, WEBGL), true);
    assert.equal(hasNegatedTerms(host, [WEBGL]), true);
  });

  it("treats a real following sentence as positive", () => {
    const english = "No 3D. Build WebGL.";
    const swedish = "Använd ingen Three.js. Bygg en WebGL-scen.";
    assert.equal(isTermFullyNegated(english, WEBGL), false);
    assert.equal(hasNegatedTerms(english, [WEBGL]), false);
    assert.equal(isTermFullyNegated(swedish, /Three\.js/iu), true);
    assert.equal(isTermFullyNegated(swedish, WEBGL), false);
    assert.equal(hasNegatedTerms(swedish, [WEBGL]), false);
  });

  it("still ends the window at men, but, newline, and comma-imperative", () => {
    const cases = [
      "Använd ingen Three.js eller canvas men bygg WebGL.",
      "No Auth.js or canvas but build WebGL.",
      "Använd ingen preview.example.com eller canvas\nBygg WebGL.",
      "lägg inte till Three.js eller canvas, bygg en WebGL-scen.",
    ];
    for (const prompt of cases) {
      assert.equal(isTermFullyNegated(prompt, /canvas/iu), true, prompt);
      assert.equal(hasNegatedTerms(prompt, [/canvas/iu]), true, prompt);
      assert.equal(isTermFullyNegated(prompt, WEBGL), false, prompt);
      assert.equal(hasNegatedTerms(prompt, [WEBGL]), false, prompt);
    }
  });

  it("counts a term as positive when it is both negated and asserted", () => {
    const prompt = "Bygg en WebGL-scen. Använd ingen Three.js eller WebGL.";
    assert.equal(isTermFullyNegated(prompt, WEBGL), false);
    assert.equal(hasNegatedTerms(prompt, [WEBGL]), true);
    assert.equal(isTermFullyNegated(prompt, /Three\.js/iu), true);
  });
});

