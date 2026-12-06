import { describe, expect, it } from "vitest";
import {
  CENTENARIAN_ID_ERROR,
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

  it("keeps the holder's identity: a + or a holder over 100 is refused, never rewritten to -", () => {
    const errorsFor = (orgno: string) => registrantFieldErrors({ ...typed, orgno });
    const sent = (orgno: string) => normalizeRegistrantDraft({ ...typed, orgno }).orgno;
    const accepted = (orgno: string) =>
      registrantSchema.safeParse({ ...normalizeRegistrantDraft(typed), orgno, acceptedTerms: true }).success;

    // Ten digits with -: passed on as typed.
    expect(sent("800101-1234")).toBe("800101-1234");
    expect(errorsFor("800101-1234")).toEqual({});
    // Ten digits with +: the holder has turned 100. Kept as typed, refused with its own message.
    expect(sent("260101+1234")).toBe("260101+1234");
    expect(errorsFor("260101+1234").orgno).toBe(CENTENARIAN_ID_ERROR);
    // Twelve digits below 100: the century is implied by -, so only it is dropped.
    expect(sent("19800101-1234")).toBe("800101-1234");
    expect(sent("198001011234")).toBe("800101-1234");
    expect(errorsFor("19800101-1234")).toEqual({});
    // Twelve digits for a holder over 100: 160101-1234 would be someone born 2016.
    expect(sent("19160101-1234")).toBe("19160101-1234");
    expect(errorsFor("191601011234").orgno).toBe(CENTENARIAN_ID_ERROR);
    expect(errorsFor("19160101+1234").orgno).toBe(CENTENARIAN_ID_ERROR);
    // The year the holder turns 100 is when + starts.
    expect(normalizeSwedishIdNumber("19260601-1234", new Date("2025-12-31T12:00:00"))).toBe("260601-1234");
    expect(normalizeSwedishIdNumber("19260601-1234", new Date("2026-01-01T12:00:00"))).toBe("19260601-1234");
    // Invalid formats keep the plain message.
    for (const orgno of ["12345", "80010-1234", "abc", "21000101-1234"]) {
      expect(errorsFor(orgno).orgno).toBe("Skriv tio siffror, till exempel 556677-8899.");
    }
    // The server schema (purchase route and fulfilment) refuses every form but NNNNNN-NNNN.
    expect(accepted("800101-1234")).toBe(true);
    for (const orgno of ["260101+1234", "19160101-1234", "19800101-1234", "8001011234"]) {
      expect(accepted(orgno)).toBe(false);
    }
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
