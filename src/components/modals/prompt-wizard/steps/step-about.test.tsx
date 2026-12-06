import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/modals/location-picker", () => ({ LocationPicker: () => null }));
vi.mock("@/components/forms/voice-recorder", () => ({ VoiceRecorder: () => null }));

import {
  checkWizardBusinessFacts,
  emptyWizardBusinessFacts,
} from "@/components/modals/prompt-wizard/wizard-business-facts";
import { StepAbout } from "./step-about";

function Harness() {
  const [facts, setFacts] = useState(emptyWizardBusinessFacts);
  const check = checkWizardBusinessFacts(facts);
  return (
    <>
      <StepAbout
        companyName="Eriks Bygg"
        setCompanyName={vi.fn()}
        industry="construction"
        handleIndustryChange={vi.fn()}
        location=""
        locationLat={undefined}
        locationLng={undefined}
        setLocation={vi.fn()}
        setLocationLat={vi.fn()}
        setLocationLng={vi.fn()}
        existingWebsite=""
        setExistingWebsite={vi.fn()}
        handleScrapeWebsite={vi.fn()}
        isScraping={false}
        scrapedData={null}
        businessFacts={facts}
        setBusinessFacts={setFacts}
        businessFactsErrors={check.errors}
      />
      <output data-testid="facts">{JSON.stringify(check.facts)}</output>
    </>
  );
}

describe("StepAbout Företagsuppgifter (H15)", () => {
  it("shows a field's error only after the customer leaves it, and keeps empty fields optional", () => {
    render(<Harness />);
    expect(screen.getByTestId("facts").textContent).toBe("null");

    const phone = screen.getByLabelText("Telefon");
    fireEvent.change(phone, { target: { value: "12" } });
    expect(screen.queryByText("Telefonnumret är för kort")).toBeNull();
    fireEvent.blur(phone);
    expect(screen.getByText("Telefonnumret är för kort")).toBeTruthy();
    expect(phone.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(phone, { target: { value: "070-123 45 67" } });
    expect(screen.queryByText("Telefonnumret är för kort")).toBeNull();
    expect(JSON.parse(screen.getByTestId("facts").textContent ?? "null")).toMatchObject({
      contact: { phone: "070-123 45 67", email: null, address: null },
    });
  });

  it("offers address and the portal's opening-hours editor behind a toggle", () => {
    render(<Harness />);
    expect(screen.queryByLabelText("Gatuadress")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Lägg till adress och öppettider" }));
    fireEvent.change(screen.getByLabelText("Öppettider"), { target: { value: "regular" } });

    expect(screen.getByLabelText("Gatuadress")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Måndag öppet" })).toBeTruthy();
    expect(JSON.parse(screen.getByTestId("facts").textContent ?? "null")).toMatchObject({
      hours: { mode: "regular", week: { mon: { closed: false, open: "09:00", close: "17:00" } } },
    });
  });
});
