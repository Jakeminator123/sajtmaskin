import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { StudioCustomerPage } from "./studio-customer-page";
import { applyFollowUp, createInitialVersion } from "../_lib/mock-data";
import { comparisonDraft, sketchOrder } from "../_lib/studio-order";
import { decodeSketch, saveSketch, sketchSnapshot } from "../_lib/studio-storage";
import { splitStudioPageCopy } from "@/lib/builder/studio-page-outline";
import { readAdviceReply } from "@/lib/openclaw/alina-advice";

const idea = "En sajt där besökare kan jämföra och betygsätta banker.";
const outline = comparisonDraft(idea)!;
const page = { brand: "Bankkollen", title: outline.headline, headingFont: "Geist", outline, goal: "lämna omdömen" };

it("låter en besökare jämföra två val och lämna ett lokalt omdöme utan konto", () => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementationOnce(() => 0);
  render(<StudioCustomerPage {...page} access="open" />);
  fireEvent.change(screen.getByRole("combobox", { name: "Andra alternativet" }), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Jämför valda alternativ" }));
  expect(screen.getAllByRole("term").map((el) => el.textContent)).toEqual(["Bank A", "Bank C"]);
  fireEvent.click(screen.getByRole("button", { name: "Lämna ett omdöme" }));
  fireEvent.click(screen.getByRole("button", { name: "4 av 5" }));
  fireEvent.change(screen.getByLabelText("Din upplevelse"), { target: { value: "Lätt att jämföra." } });
  fireEvent.click(screen.getByRole("button", { name: "Prova att skicka" }));
  expect(screen.getByRole("status").textContent).toContain("4 av 5 · Lätt att jämföra.");
});

it("respekterar kontokravet i samma visuella mall", () => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementationOnce(() => 0);
  render(<StudioCustomerPage {...page} access="account" />);
  fireEvent.click(screen.getByRole("button", { name: "Logga in för att lämna omdömen" }));
  expect(screen.getByText(/Kontot behöver anslutas/)).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("validerar Alinas visuella svar och bevarar den klickade skissen i den sparade beställningen", () => {
  const text = JSON.stringify({ choices: [], pageOutline: outline });
  expect(readAdviceReply(text, [], { allowHero: false })).toBeNull();
  const parsed = readAdviceReply(text, [], { allowHero: false, allowOutline: true });
  expect(parsed?.pageOutline).toEqual(outline);
  const invalid = JSON.stringify({ choices: [], pageOutline: { ...outline, items: [outline.items[0], outline.items[0]] } });
  expect(readAdviceReply(invalid, [], { allowHero: false, allowOutline: true })).toEqual({ choices: [] });
  const base = createInitialVersion(idea, "auto");
  const changed = { ...base, sketchChoices: { ...base.sketchChoices!, pageOutline: parsed!.pageOutline, headline: "Min egen rubrik", access: "open" as const } };
  saveSketch("test-sketch", changed, "site");
  const stored = decodeSketch(sketchSnapshot("test-sketch"))!.version;
  const order = sketchOrder(stored, "site");
  const copy = splitStudioPageCopy(order.prompt);
  expect(copy?.customerPrompt).toContain("Min egen rubrik");
  for (const bank of outline.items) {
    expect(copy?.pageCopy).toContain(bank.name);
    expect(copy?.pageCopy).toContain(bank.detail);
    expect(copy?.customerPrompt).not.toContain(bank.name);
  }
  expect(order.choices.excludedDossierIds).toContain("supabase-auth");
  const withoutOutline = sketchOrder(stored, "site", false).prompt;
  expect(splitStudioPageCopy(withoutOutline)).toBeNull();
  expect(withoutOutline).not.toContain("Bank B");
  const shorter = applyFollowUp(stored, "Kortare text", "hero");
  expect(shorter.sketchChoices?.pageOutline?.intro).toBe("Utforska bankerna sida vid sida.");
  expect(sketchOrder(shorter).prompt).toContain("Utforska bankerna sida vid sida.");
});
