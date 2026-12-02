import { uWord, uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { negatedWindowRanges } from "@/lib/builder/prompt-negation";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { explicitlyRequests3D, inferCapabilities } from "../capability-inference";

export const THREE_D_CAPABILITIES = ["visual-3d", "physics-3d"] as const;
type ThreeDCapability = (typeof THREE_D_CAPABILITIES)[number];

export function isThreeDCapability(capability: string): capability is ThreeDCapability {
  return capability === "visual-3d" || capability === "physics-3d";
}

const NEW_OR_EXPANDED = String.raw`lägg\s+(?:till|in|dit|tillbaka)|sätt\s+(?:in|dit)|bädda\s+in|bygg(?:\s+(?:om|ut|in))?|skapa|gör|infoga|installera|aktivera|implementera|uppgradera|visa|vill\s+ha|behöver|använd|add|embed|build(?:\s+out)?|create|make|install|enable|implement|upgrade|include|use|want|need`;
const REPLACEMENT = String.raw`byt(?:\s+ut)?|ersätt|konvertera|replace|swap|switch|convert|turn`;
const CHANGE = "ändra|change";
const KEEP_OR_EDIT = String.raw`behåll|bevara|låt|lämna|uppdatera|flytta|justera|ta\s+bort|keep|retain|preserve|leave|update|move|adjust|remove`;
const ACTION_SOURCE = `${NEW_OR_EXPANDED}|${REPLACEMENT}|${CHANGE}`;
const SCENE_EDIT_SOURCE = `${ACTION_SOURCE}|${KEEP_OR_EDIT}`;
const ACTION = uWordRegex(ACTION_SOURCE);
const SCENE_EDIT = uWordRegex(SCENE_EDIT_SOURCE);
const REPLACE = uWordRegex(REPLACEMENT);
const CHANGE_TARGET = uWordRegex(CHANGE);
const KEEP = uWordRegex("behåll|bevara|låt|lämna|keep|retain|preserve|leave");
const CLAUSE_SEPARATOR = new RegExp(
  String.raw`[;!?\n]|\.(?![\p{L}\p{N}])|(?:,\s*|\s+(?:och|and|men|but|sedan|then)\s+)(?=(?:(?:och|and|men|but|sedan|then)\s+)?${uWord(SCENE_EDIT_SOURCE)})`,
  "iu",
);
const REPLACEMENT_DESTINATION = /(?:^|\s)(?:med|mot|till|with|for|to|into)\s+/iu;
const CHANGE_DESTINATION = /(?:^|\s)(?:till|to|into)\s+/iu;
const NEGATED_TARGET = /^(?:inte|aldrig|ej|never|not)(?![\p{L}\p{N}])/iu;
const EXISTING_SCENE = /^(?:(?:den|det|the)\s+)?(?:(?:befintlig[at]?|nuvarande|existerande|existing|current)\s+|(?:3d[-\s]?)?(?:scenen|modellen|objektet|kuben|figuren|animationen|canvasen)(?![\p{L}\p{N}]))/iu;
const THREE_D_SHORTHAND = /^(?:(?:en|ett|a|an)\s+)?(?:3d(?:[-\s]?(?:scen|scene|objekt|object|modell|model|visualisering|animation))?|webgl(?:[-\s](?:scen|scene))?)$/iu;
const TEXT_TARGET = /^(?:(?:en|ett|den|det|a|an|the|new|ny|nytt)\s+)*(?:pris(?:et|uppgift)?|price|rubrik(?:en)?|heading|title|text(?:en)?|copy|etikett(?:en)?|label|kontaktuppgift(?:er|erna)?|contact details)(?![\p{L}\p{N}])/iu;
const REFERENCE_POSITION = /\s+(?:bredvid|ovanför|under|bakom|före|efter|intill|vid|next\s+to|above|below|under|behind|before|after|utan\s+att|without\s+changing)\s+/iu;
const COORDINATED_TARGET = /(?:,\s*(?:(?:och|and)\s+)?|\s+(?:och|and)\s+)(?=(?:en|ett|a|an)\s+)/iu;
const CONTROL_TARGET = /^(?:(?:en|ett|den|det|a|an|the|new|ny|nytt|separat|extra)\s+)*(?:knapp(?:en)?|reglage(?:t)?|länk(?:en)?|kontroll(?:en)?|button|control|toggle|link)(?![\p{L}\p{N}])/iu;
const CONTROL_PURPOSE = /\s+(?:för(?:\s+att)?|till|som|så\s+att|in\s+order\s+to|for|to|that|which|so\s+that)\s+/iu;
const GLOBAL_REMOVAL = uWordRegex(String.raw`ta\s+bort\s+(?:all|allt|alla)|remove\s+all|delete\s+all`);
const GLOBAL_3D_TARGET = /^(?:3d(?:[-\s]?(?:scen(?:er|erna)?|scenes?|objekt(?:en)?|objects?|modell(?:er|erna)?|models?|animation(?:er|erna|s)?|innehåll|content|effekt(?:er|erna)?|effects?))?|webgl)(?:\s+(?:från|på|i|from|on|in)\s+(?:(?:hela|the\s+whole|the\s+entire|the)\s+)?(?:webbplatsen|sajten|projektet|website|site|project))?$/iu;

function isNegatedAction(clause: string, action: RegExpExecArray): boolean {
  return negatedWindowRanges(clause).some(({ start, end }) =>
    start < action.index + action[0].length && end > action.index);
}

function requestedTargets(clause: string): string[] {
  const action = ACTION.exec(clause);
  if (!action) return THREE_D_SHORTHAND.test(clause) ? [clause] : [];
  if (KEEP.test(clause.slice(0, action.index)) || isNegatedAction(clause, action)) return [];
  let target = clause.slice(action.index + action[0].length).trim();
  if (NEGATED_TARGET.test(target)) return [];
  const isChange = CHANGE_TARGET.test(action[0]);
  if (isChange || REPLACE.test(action[0]) || EXISTING_SCENE.test(target)) {
    // A replacement may name the old scene while asking for a non-3D result.
    // Ordinary edits to an existing scene can use its current implementation.
    if (TEXT_TARGET.test(target)) return [];
    const destination = (isChange ? CHANGE_DESTINATION : REPLACEMENT_DESTINATION).exec(target);
    if (!destination) return [];
    target = target.slice(destination.index + destination[0].length);
  }
  const targets: string[] = [];
  for (const object of target.split(COORDINATED_TARGET)) {
    // A control's purpose can name the scene it operates. Later nouns in
    // that dependent phrase are still part of the control's purpose.
    const purpose = CONTROL_TARGET.test(object) ? CONTROL_PURPOSE.exec(object) : null;
    const direct = (purpose ? object.slice(0, purpose.index) : object).split(REFERENCE_POSITION)[0];
    if (direct && !TEXT_TARGET.test(direct)) targets.push(direct);
    if (purpose) break;
  }
  return targets;
}

export function resolveFollowUp3DRequest(
  prompt: string,
  grounded: ReadonlyArray<{ capability: ThreeDCapability; evidence: string }>,
) {
  const requested = new Set<ThreeDCapability>();
  const groundedEvidence = new Set<string>();
  let editsExistingScene = false;
  let independentMotion = false;
  let removesAll3D = false;
  for (const sentence of prompt.normalize("NFC").split(CLAUSE_SEPARATOR)) {
    const clause = sentence.trim();
    const targets = requestedTargets(clause);
    for (const target of targets) {
      const inferred = inferCapabilities(target);
      const source = clause.slice(0, clause.indexOf(target));
      const existing3D = explicitlyRequests3D(source);
      const claims = grounded.filter(({ evidence }) => target.includes(evidence) || (
        clause.includes(evidence) && evidence.includes(target) && !existing3D &&
        (!CONTROL_TARGET.test(target) || !CONTROL_PURPOSE.test(evidence))
      ));
      for (const { evidence } of claims) groundedEvidence.add(evidence);
      const has3DTarget = inferred.needs3D && (explicitlyRequests3D(target) ||
        (inferred.needsPhysics && (existing3D || detectFollowUpCapabilities(target, { mode: "init" }).capabilityIds.includes("visual-3d"))));
      if (has3DTarget || claims.length) requested.add("visual-3d");
      if ((has3DTarget && inferred.needsPhysics) || claims.some(({ capability }) => capability === "physics-3d")) {
        requested.add("physics-3d");
      }
      independentMotion ||= inferred.needsMotion && !inferred.needs3D;
    }
    // Keep independently requested motion without turning a scene reference
    // into an animation-library requirement.
    if (targets.length === 0 && !KEEP.test(clause)) {
      const motion = inferCapabilities(clause.split(REFERENCE_POSITION)[0]);
      independentMotion ||= motion.needsMotion && !motion.needs3D;
    }
    const localAction = SCENE_EDIT.exec(clause);
    if (localAction && !KEEP.test(localAction[0]) && !isNegatedAction(clause, localAction)) {
      const localTarget = clause.slice(localAction.index + localAction[0].length).trim().split(REFERENCE_POSITION)[0];
      editsExistingScene ||= EXISTING_SCENE.test(localTarget) && explicitlyRequests3D(localTarget);
    }
    const globalRemoval = GLOBAL_REMOVAL.exec(clause);
    if (globalRemoval && !isNegatedAction(clause, globalRemoval)) {
      const target = clause.slice(globalRemoval.index + globalRemoval[0].length).trim();
      removesAll3D ||= GLOBAL_3D_TARGET.test(target);
    }
  }
  return { requested, groundedEvidence, editsExistingScene, independentMotion, removesAll3D };
}
