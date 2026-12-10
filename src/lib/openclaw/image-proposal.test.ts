import { expect, it } from "vitest";
import { parseOpenClawMessage } from "./text-field-actions";
import { imageIntentFromProposal, OPENCLAW_IMAGE_PROPOSAL_PROMPT } from "./image-proposal";

it("parses a model image proposal as a draft with no permission, price or external source", () => {
  const message = 'Jag förbereder en bild. <openclaw-action>{"type":"propose_image_generation","prompt":"Tecknad trädgård <b>med</b> växthus https://example.org/x.jpg","format":"square","approvedCredits":999,"maxCredits":999,"submit":true,"requestId":"11111111-1111-4111-8111-111111111111","sourceUrl":"https://example.org/other.jpg"}</openclaw-action>';
  const { action, visibleContent } = parseOpenClawMessage(message);
  expect(visibleContent).toBe("Jag förbereder en bild.");
  if (action?.type !== "propose_image_generation") throw new Error("Inget bildförslag");
  expect(action).toEqual({ type: "propose_image_generation", prompt: "Tecknad trädgård med växthus", format: "square" });
  expect(imageIntentFromProposal(action)).toEqual({ prompt: "Tecknad trädgård med växthus", format: "square" });
});

it("drops an unknown format and leaves the choice to the customer", () => {
  const { action } = parseOpenClawMessage('<openclaw-action>{"type":"propose_image_generation","prompt":"Verkstad","format":"panorama"}</openclaw-action>');
  if (action?.type !== "propose_image_generation") throw new Error("Inget bildförslag");
  expect(imageIntentFromProposal(action)).toEqual({ prompt: "Verkstad" });
});

it.each([
  '{"type":"propose_image_generation"}',
  '{"type":"propose_image_generation","prompt":"   "}',
  `{"type":"propose_image_generation","prompt":"${"a".repeat(1001)}"}`,
])("rejects an incomplete or oversized proposal %#", (json) => {
  const parsed = parseOpenClawMessage(`<openclaw-action>${json}</openclaw-action>`);
  expect(parsed.action).toBeNull();
  expect(parsed.actionError).toBe("Bildförslaget saknar en giltig beskrivning.");
});

it("tells the model the known action, the price step and the face and text rules", () => {
  expect(OPENCLAW_IMAGE_PROPOSAL_PROMPT).toContain('"type":"propose_image_generation"');
  expect(OPENCLAW_IMAGE_PROPOSAL_PROMPT).toContain("visar aktuellt bildpris före användarens beställning");
  expect(OPENCLAW_IMAGE_PROPOSAL_PROMPT).toContain("Be aldrig om ansikten eller en igenkännbar person");
  expect(OPENCLAW_IMAGE_PROPOSAL_PROMPT).toContain("Rapportera aldrig att en bild har beställts");
});
