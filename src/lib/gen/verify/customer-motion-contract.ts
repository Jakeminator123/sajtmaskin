export type CustomerMotionPlan = {
  target: "brand" | "price_anchor";
  route: string;
  repeat: boolean;
  sweep: boolean;
  focus: "animated" | "visible" | null;
  reducedMotion: boolean;
  preserveAnchor: boolean;
};

type MotionOutcome = "observed" | "contradicted" | "unobserved";

export type CustomerMotionEvidence = {
  target: CustomerMotionPlan["target"];
  route: string;
  hover: MotionOutcome;
  repeat: MotionOutcome;
  focus: MotionOutcome;
  reducedMotion: MotionOutcome;
  anchor: MotionOutcome;
};

const HIGHLIGHT = /skimmer|skimm?ra|ljusreflex|reflex|glimt|glim(?:m?r|ma)|glittr|svep|shimmer|glint|light sweep/i;
const INPUT = /hovr|hover|pekare|musen|mouse|tangentbord|keyboard|fokus|focus/i;
const PRICE_TARGET = /prisankare|prislänk|prislistans? länk|(?:se|visa)(?: våra)? priser|price anchor|view prices|see prices/i;
const BRAND_TARGET = /logga|logo|ordmärke|wordmark|headerbrand|varumärke(?:t|slänk)?|brand link/i;

export function mentionsCustomerMotionTarget(text: string, target: CustomerMotionPlan["target"]): boolean {
  return (target === "price_anchor" ? PRICE_TARGET : BRAND_TARGET).test(text);
}

export function createCustomerMotionPlan(prompt: string, route = "/"): CustomerMotionPlan | undefined {
  const hasPriceTarget = PRICE_TARGET.test(prompt);
  const hasBrandTarget = BRAND_TARGET.test(prompt);
  if (!HIGHLIGHT.test(prompt) || !INPUT.test(prompt) || hasPriceTarget === hasBrandTarget ||
      /(?:ingen|undvik|ta bort|ska inte|without|remove|disable|no)\s+(?:\S+\s+)?(?:ljusreflex|reflex|skimmer|skimm?ra|glim(?:m?r|ma)|glittr|shimmer|glint)/i.test(prompt)) return;

  const animatedFocus = /(?:reflex(?:en)?|skimmer|shimmer|glint|svep(?:et)?)\s+(?:även\s+)?(?:vid|med|on)\s+(?:tangentbords)?(?:fokus|focus|tangentbord|keyboard)|(?:fokus|focus|tangentbord|keyboard)\s+(?:ska\s+|should\s+)?(?:också\s+|also\s+)?(?:trigga|aktivera|animate|trigger|spela)/i.test(prompt);
  return {
    target: hasPriceTarget ? "price_anchor" : "brand",
    route,
    sweep: /svep|sweep/i.test(prompt),
    repeat: /(?:spela|trigga|visa|starta|svepa)\s+(?:den\s+)?igen|kommer tillbaka|upprepa|re-?trigger|replay|hover again/i.test(prompt),
    focus: animatedFocus ? "animated" : /fokus|focus|tangentbord|keyboard/i.test(prompt) ? "visible" : null,
    reducedMotion: /reducerad rörelse|minskad rörelse|reduced.motion|prefers-reduced-motion/i.test(prompt),
    preserveAnchor: hasPriceTarget && /fortsätta gå|prisankare|fortfarande (?:gå|länka)|behåll.{0,30}(?:prislist|ankare)|keep.{0,30}(?:price|anchor)/i.test(prompt),
  };
}

export function assessCustomerMotion(
  plan: CustomerMotionPlan, evidence: CustomerMotionEvidence | null | undefined,
): "passed" | "mismatch" | "unverified" {
  if (!evidence || evidence.target !== plan.target || evidence.route !== plan.route) return "unverified";
  const required = [evidence.hover];
  if (plan.repeat) required.push(evidence.repeat);
  if (plan.focus) required.push(evidence.focus);
  if (plan.reducedMotion) required.push(evidence.reducedMotion);
  if (plan.preserveAnchor) required.push(evidence.anchor);
  return required.includes("contradicted") ? "mismatch" : required.includes("unobserved") ? "unverified" : "passed";
}
