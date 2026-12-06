import { describe, expect, it } from "vitest";
import {
  EMPTY_REGISTRANT_DRAFT,
  normalizeRegistrantDraft,
  normalizeSwedishIdNumber,
  normalizeSwedishPhone,
  registrantFieldErrors,
  registrantSchema,
  type RegistrantDraft,
} from "./registrant";

const typed: RegistrantDraft = {
  firstname: "  Anna ",
  lastname: "Exempel",
  company: "Exempel  AB",
  orgno: "5566778899",
  street: "Testvägen 1",
  zip: "12345",
  city: "Exempelstad",
  email: " Anna@Example.TEST ",
  phone: "+46 70 123 45 67",
};

describe("holder details as people type them", () => {
  it("rewrites separators into Loopia's format and drops only the century digits", () => {
    expect(normalizeSwedishPhone("0701234567")).toBe("070-1234567");
    expect(normalizeSwedishPhone("+46 (0)70-123 45 67")).toBe("070-1234567");
    expect(normalizeSwedishPhone("0046701234567")).toBe("070-1234567");
    expect(normalizeSwedishPhone("08 123 456 78")).toBe("08-12345678");
    expect(normalizeSwedishPhone("031-12 34 56")).toBe("031-123456");
    expect(normalizeSwedishPhone("0470123456")).toBe("0470-123456");
    expect(normalizeSwedishPhone("0470-12 34 56")).toBe("0470-123456");
    expect(normalizeSwedishIdNumber("556677 8899")).toBe("556677-8899");
    expect(normalizeSwedishIdNumber("19800101-1234")).toBe("800101-1234");
    expect(normalizeSwedishIdNumber("198001011234")).toBe("800101-1234");
  });

  it("leaves text it cannot read for the strict schema to refuse", () => {
    expect(normalizeSwedishPhone("ring mig")).toBe("ring mig");
    expect(normalizeSwedishPhone("+47 22 33 44 55")).toBe("+47 22 33 44 55");
    expect(normalizeSwedishIdNumber("12345")).toBe("12345");
  });

  it("produces a draft the purchase schema accepts", () => {
    const draft = normalizeRegistrantDraft(typed);
    expect(draft).toMatchObject({
      firstname: "Anna",
      company: "Exempel AB",
      orgno: "556677-8899",
      zip: "123 45",
      email: "anna@example.test",
      phone: "070-1234567",
    });
    expect(registrantSchema.safeParse({ ...draft, acceptedTerms: true }).success).toBe(true);
    expect(registrantFieldErrors(typed)).toEqual({});
  });

  it("names each field the schema would refuse, in plain Swedish", () => {
    const errors = registrantFieldErrors({ ...EMPTY_REGISTRANT_DRAFT, phone: "12", zip: "1234" });
    expect(Object.keys(errors).sort()).toEqual(
      ["city", "email", "firstname", "lastname", "orgno", "phone", "street", "zip"].sort(),
    );
    expect(errors.company).toBeUndefined();
    expect(errors.zip).toBe("Postnummer har fem siffror.");
  });
});
