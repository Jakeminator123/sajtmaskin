import { describe, expect, it } from "vitest";
import type { BusinessFactsForm } from "@/components/projects/BusinessFactsSection";
import {
  checkWizardBusinessFacts,
  emptyWizardBusinessFacts,
  hasWizardBusinessFactsErrors,
} from "./wizard-business-facts";

function form(patch: (draft: BusinessFactsForm) => void): BusinessFactsForm {
  const draft = emptyWizardBusinessFacts();
  patch(draft);
  return draft;
}

describe("wizard Företagsuppgifter (H15)", () => {
  it("lets the wizard finish with every field empty and stores no facts", () => {
    const check = checkWizardBusinessFacts(emptyWizardBusinessFacts());
    expect(check).toEqual({ facts: null, errors: {} });
    expect(hasWizardBusinessFactsErrors(check)).toBe(false);
  });

  it("returns only what the customer filled in, normalized by the shared schema", () => {
    const check = checkWizardBusinessFacts(form((draft) => {
      draft.contact.phone = "  070-123  45 67 ";
      draft.contact.street = "Verkstadsgatan 4";
      draft.contact.postalCode = "75320";
      draft.contact.city = "Uppsala";
    }));
    expect(check.errors).toEqual({});
    expect(check.facts).toEqual({
      hours: { mode: "unspecified", week: null },
      contact: {
        phone: "070-123 45 67",
        email: null,
        orgNumber: null,
        address: { street: "Verkstadsgatan 4", postalCode: "753 20", city: "Uppsala" },
      },
    });
  });

  it("accepts a visiting street without inventing a postcode or city", () => {
    const check = checkWizardBusinessFacts(form((draft) => {
      draft.contact.street = "Verkstadsgatan 4";
    }));
    expect(check.errors).toEqual({});
    expect(check.facts?.contact.address).toEqual({ street: "Verkstadsgatan 4", postalCode: "", city: "" });
  });

  it("blocks an invalid or half-filled fact with a Swedish message per field instead of dropping it", () => {
    const check = checkWizardBusinessFacts(form((draft) => {
      draft.contact.phone = "ring mig";
      draft.contact.email = "info@";
      draft.contact.street = "Verkstadsgatan 4";
      draft.contact.postalCode = "753";
    }));
    expect(check.facts).toBeNull();
    expect(hasWizardBusinessFactsErrors(check)).toBe(true);
    expect(check.errors).toEqual({
      phone: "Telefonnummer får bara innehålla siffror, mellanslag, +, - och ()",
      email: "Ogiltig e-postadress",
      postalCode: "Postnummer har fem siffror",
      city: "Skriv orten, eller töm adressfälten.",
    });
  });

  it("names the weekday when regular opening hours open and close at the same time", () => {
    const check = checkWizardBusinessFacts(form((draft) => {
      draft.mode = "regular";
      draft.week.tue = { closed: false, open: "09:00", close: "09:00" };
    }));
    expect(check.errors.hours).toBe("Tisdag: Öppnar och stänger kan inte vara samma tid");
  });

  it("accepts an opening-hours mode alone as a stated fact", () => {
    const check = checkWizardBusinessFacts(form((draft) => {
      draft.mode = "by_appointment";
    }));
    expect(check.facts).toEqual({
      hours: { mode: "by_appointment", week: null },
      contact: { phone: null, email: null, orgNumber: null, address: null },
    });
  });
});
