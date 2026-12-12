import { describe, expect, it } from "vitest";
import {
  buildKostnadsfriProfileFallback,
  extractKostnadsfriCompanyProfile,
  isKostnadsfriProfileFallbackSettled,
  isKostnadsfriProfileSlotEmpty,
  findPersonalIdentityViolations,
  hasInvalidOrgNumber,
  KOSTNADSFRI_PROFILE_FALLBACK_EMPTY_TTL_MS,
  KOSTNADSFRI_PROFILE_FALLBACK_MISS_TTL_MS,
  normalizeKostnadsfriCompanyProfile,
  registerAddressForAnalysis,
} from "./company-profile";

// Ägarbeslut 2026-09-15: allowlist av bolagsfält, personnummer hårdspärrade.
// Underlaget är JakobScrape-dashens företagsvy (Zax 2.0 AB / K603156-26).
describe("findPersonalIdentityViolations", () => {
  it("namnger allowlistat fält men aldrig värdet när ett personnummer smugglats in", () => {
    const violations = findPersonalIdentityViolations({
      businessDescription: "Ledamot 19748885-2517 äger bolaget",
    });

    expect(violations).toEqual(["businessDescription"]);
    expect(violations.join(" ")).not.toContain("19748885-2517");
  });

  it("tar både tolvsiffrig, tiosiffrig, plus-form och separatorlös form", () => {
    expect(findPersonalIdentityViolations({ a: "198112289874" })).toEqual(["profile"]);
    expect(findPersonalIdentityViolations({ b: "850101-1234" })).toEqual(["profile"]);
    expect(findPersonalIdentityViolations({ c: "080101+1234" })).toEqual(["profile"]);
    expect(findPersonalIdentityViolations({ d: "8501011234" })).toEqual(["profile"]);
  });

  // Guarden gick tidigare bara på toppnivåns strängar, så dashen kunde nästla
  // ledamöterna ett steg ned och passera tyst.
  it("hittar numret nästlat i objekt och i array-av-objekt", () => {
    expect(
      findPersonalIdentityViolations({
        boardMembers: [{ name: "Didar", personalId: "19748885-2517" }],
      }),
    ).toEqual(["profile"]);
    expect(
      findPersonalIdentityViolations({ owner: { identity: { ssn: "748885-2517" } } }),
    ).toEqual(["profile"]);
  });

  it("fäller ett personnummer skickat som JSON-tal", () => {
    expect(findPersonalIdentityViolations({ contactPersonalId: 8501011234 })).toEqual([
      "profile",
    ]);
  });

  it("hittar numret även inbäddat i fritext och i en lista", () => {
    expect(
      findPersonalIdentityViolations({
        businessDescription: "Ledamot 19748885-2517 äger bolaget",
      }),
    ).toEqual(["businessDescription"]);
    expect(findPersonalIdentityViolations({ people: ["Didar", "748885-2517"] })).toEqual([
      "profile",
    ]);
  });

  it("hittar formen mot bokstäver utan ASCII-ordgräns", () => {
    expect(findPersonalIdentityViolations({ businessDescription: "Ledamot850101-1234" })).toEqual([
      "businessDescription",
    ]);
    expect(findPersonalIdentityViolations({ streetAddress: "850101-1234x" })).toEqual([
      "streetAddress",
    ]);
  });

  it("hittar typografiska separatorer och whitespace-grupperade former", () => {
    expect(findPersonalIdentityViolations({ city: "850101\u20101234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101\u20131234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101\u20141234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101\u22121234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "1981 12 28-9874" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "19811228 9874" })).toEqual(["city"]);
  });

  it("rapporterar okända toppnycklar som profile och deduplicerar", () => {
    expect(findPersonalIdentityViolations({ "19811228-9874": "19811228-9874" })).toEqual([
      "profile",
    ]);
    expect(
      findPersonalIdentityViolations({
        contactPersonalId: "850101-1234",
        extra: "19811228-9874",
        businessDescription: "Ledamot850101-1234",
      }),
    ).toEqual(["profile", "businessDescription"]);
  });

  it("släpper telefonnummer, postnummer, belopp och ISO-datum", () => {
    expect(
      findPersonalIdentityViolations({
        businessDescription:
          "Ring 070-123 45 67 eller 0701234567. Post 164 40. Pris 25.000 SEK. Grundat 2026-07-10.",
        postalCode: "164 40",
        registeredAt: "2026-07-10",
      }),
    ).toEqual([]);
  });

  it("fäller mellanslag runt separatorn när datumdelen är ett kalenderdatum", () => {
    expect(findPersonalIdentityViolations({ city: "850101 - 1234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101- 1234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101 -1234" })).toEqual(["city"]);
  });

  it("fäller osynliga tecken och horizontal bar insprängda i formen", () => {
    expect(findPersonalIdentityViolations({ city: "850101\u200B-\u200B1234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101\u200C\u200D-1234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101\uFEFF-1234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101\u00AD-1234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101\u20151234" })).toEqual(["city"]);
    expect(findPersonalIdentityViolations({ city: "850101 \u2015 1234" })).toEqual(["city"]);
  });

  it("släpper beloppsintervall, telefon, postnummer och ISO-datum", () => {
    expect(
      findPersonalIdentityViolations({
        orgNumber: "559599-5639",
        postalCode: "164 40",
        registeredAt: "2026-07-10T14:30:00+02:00",
        businessDescription:
          "omsättning 100000 - 200000 kr, 100 000-200 000, lägst 100000 och högst 500000. Ring 070-123 45 67, 0701234567, +46 70 123 45 67 eller 08-123 45 67. Post 164 40. Pris 25.000 SEK. Grundat 2026-07-10.",
      }),
    ).toEqual([]);
  });

  // Organisationsnummer har identisk form och är uttryckligen tillåtet, så det
  // fältet undantas från mönsterkontrollen och valideras separat.
  it("släpper igenom organisationsnummer i orgNumber", () => {
    expect(findPersonalIdentityViolations({ orgNumber: "559599-5639" })).toEqual([]);
  });

  it("fäller ett organisationsnummer som lagts i ett annat fält", () => {
    expect(findPersonalIdentityViolations({ registeredOffice: "559599-5639" })).toEqual([
      "registeredOffice",
    ]);
  });

  it("låter vanliga adress- och postnummervärden passera", () => {
    expect(
      findPersonalIdentityViolations({
        streetAddress: "c/o Klippoteket Zax 2000 AB, Kistagången",
        postalCode: "164 40",
        city: "Kista",
        registeredAt: "2026-07-10",
      }),
    ).toEqual([]);
  });

  it("returnerar tom lista för icke-objekt", () => {
    expect(findPersonalIdentityViolations(null)).toEqual([]);
    expect(findPersonalIdentityViolations("19748885-2517")).toEqual([]);
  });
});

describe("hasInvalidOrgNumber", () => {
  it("accepterar med och utan bindestreck", () => {
    expect(hasInvalidOrgNumber({ orgNumber: "559599-5639" })).toBe(false);
    expect(hasInvalidOrgNumber({ orgNumber: "5595995639" })).toBe(false);
  });

  it("avvisar fel längd och skräp", () => {
    expect(hasInvalidOrgNumber({ orgNumber: "5595-99" })).toBe(true);
    expect(hasInvalidOrgNumber({ orgNumber: "197488852517" })).toBe(true);
    expect(hasInvalidOrgNumber({ orgNumber: "inte ett nummer" })).toBe(true);
  });

  // Fältet är undantaget personnummerguarden, så det här är enda spärren mot
  // att ett personnummer lagras och returneras som organisationsnummer.
  it("avvisar ett personnummer trots att formen är identisk", () => {
    // Luhn-giltigt personnummer: bara gruppnummerregeln (tredje siffran ≥ 2)
    // skiljer det från ett org.nr, eftersom position 3–4 bär månaden.
    expect(hasInvalidOrgNumber({ orgNumber: "811228-9874" })).toBe(true);
    expect(hasInvalidOrgNumber({ orgNumber: "8112289874" })).toBe(true);
    expect(hasInvalidOrgNumber({ orgNumber: "850709-1234" })).toBe(true);
  });

  it("avvisar fel kontrollsiffra", () => {
    expect(hasInvalidOrgNumber({ orgNumber: "559599-5630" })).toBe(true);
  });

  it("avvisar skräp runt en i övrigt giltig sifferföljd", () => {
    // Tidigare ströks alla icke-siffror bort före kontrollen.
    expect(hasInvalidOrgNumber({ orgNumber: "född 850709-1234!" })).toBe(true);
    expect(hasInvalidOrgNumber({ orgNumber: "org 559599-5639" })).toBe(true);
    expect(hasInvalidOrgNumber({ orgNumber: "55 95 99 56 39" })).toBe(true);
  });

  it("är tyst när fältet saknas", () => {
    expect(hasInvalidOrgNumber({})).toBe(false);
    expect(hasInvalidOrgNumber({ orgNumber: "" })).toBe(false);
    expect(hasInvalidOrgNumber(null)).toBe(false);
  });
});

describe("normalizeKostnadsfriCompanyProfile", () => {
  it("behåller allowlistade fält och normaliserar org.nr och datum", () => {
    const profile = normalizeKostnadsfriCompanyProfile({
      orgNumber: "5595995639",
      registeredOffice: "  Stockholm ",
      city: "Kista",
      postalCode: "164 40",
      streetAddress: "c/o Klippoteket Zax 2000 AB, Kistagången",
      businessDescription: "Bolaget skall bedriva frisörverksamhet samt därmed förenlig verksamhet.",
      registeredAt: "2026-07-10T00:00:00.000Z",
    });

    expect(profile).toEqual({
      orgNumber: "559599-5639",
      registeredOffice: "Stockholm",
      city: "Kista",
      postalCode: "164 40",
      streetAddress: "c/o Klippoteket Zax 2000 AB, Kistagången",
      businessDescription: "Bolaget skall bedriva frisörverksamhet samt därmed förenlig verksamhet.",
      registeredAt: "2026-07-10",
    });
  });

  it("släpper fält utanför allowlisten — hemadress, ålder, aktiekapital, rå text", () => {
    const profile = normalizeKostnadsfriCompanyProfile({
      city: "Kista",
      homeAddress: "HÖGNÄSVÄGEN 4, 196 34 KUNGSÄNGEN",
      age: "52",
      shareCapital: "25.000 SEK",
      rawAnnouncement: "Rå kungörelsetext…",
      boardMembers: ["Didar Sabir Salim", "Adam Skkur"],
    });

    expect(profile).toEqual({ city: "Kista" });
  });

  it("returnerar null när inget allowlistat fält har värde", () => {
    expect(normalizeKostnadsfriCompanyProfile({ shareCapital: "25.000 SEK" })).toBeNull();
    expect(normalizeKostnadsfriCompanyProfile({ city: "   " })).toBeNull();
    expect(normalizeKostnadsfriCompanyProfile(null)).toBeNull();
  });

  // Guarden i routen ska ha fällt requesten långt tidigare. Det här är skyddet
  // mot en framtida anropsväg som glömmer den.
  it("lagrar inte ett personnummer även om guarden hoppats över", () => {
    const profile = normalizeKostnadsfriCompanyProfile({
      city: "Kista",
      businessDescription: "Ledamot 19748885-2517",
    });

    expect(profile).toEqual({ city: "Kista" });
  });

  it("andra linjen fångar prefix, typografisk separator och whitespace-form", () => {
    expect(
      normalizeKostnadsfriCompanyProfile({
        city: "Kista",
        businessDescription: "Ledamot850101-1234",
      }),
    ).toEqual({ city: "Kista" });
    expect(
      normalizeKostnadsfriCompanyProfile({
        city: "Kista",
        businessDescription: "850101\u20131234",
      }),
    ).toEqual({ city: "Kista" });
    expect(
      normalizeKostnadsfriCompanyProfile({
        city: "Kista",
        businessDescription: "1981 12 28-9874",
      }),
    ).toEqual({ city: "Kista" });
    expect(
      normalizeKostnadsfriCompanyProfile({
        city: "Kista",
        businessDescription: "19811228 9874",
      }),
    ).toEqual({ city: "Kista" });
  });

  it("andra linjen fångar mellanslag runt separatorn och osynliga tecken", () => {
    expect(
      normalizeKostnadsfriCompanyProfile({ city: "Kista", businessDescription: "850101 - 1234" }),
    ).toEqual({ city: "Kista" });
    expect(
      normalizeKostnadsfriCompanyProfile({ city: "Kista", businessDescription: "850101- 1234" }),
    ).toEqual({ city: "Kista" });
    expect(
      normalizeKostnadsfriCompanyProfile({ city: "Kista", businessDescription: "850101 -1234" }),
    ).toEqual({ city: "Kista" });
    expect(
      normalizeKostnadsfriCompanyProfile({
        city: "Kista",
        businessDescription: "850101\u200B-\u200B1234",
      }),
    ).toEqual({ city: "Kista" });
    expect(
      normalizeKostnadsfriCompanyProfile({ city: "Kista", businessDescription: "850101\u20151234" }),
    ).toEqual({ city: "Kista" });
  });

  it("andra linjen behåller beloppsintervall och telefon", () => {
    const businessDescription =
      "omsättning 100000 - 200000 kr, 100 000-200 000, lägst 100000 och högst 500000. Ring 070-123 45 67, 0701234567, +46 70 123 45 67 eller 08-123 45 67. Post 164 40. Pris 25.000 SEK.";
    expect(
      normalizeKostnadsfriCompanyProfile({
        orgNumber: "559599-5639",
        postalCode: "164 40",
        registeredAt: "2026-07-10T14:30:00+02:00",
        businessDescription,
      }),
    ).toEqual({
      orgNumber: "559599-5639",
      postalCode: "164 40",
      registeredAt: "2026-07-10",
      businessDescription,
    });
  });

  it("släpper registeredAt som inte är ett verkligt kalenderdatum", () => {
    expect(normalizeKostnadsfriCompanyProfile({ registeredAt: "2026-02-31" })).toBeNull();
    expect(normalizeKostnadsfriCompanyProfile({ registeredAt: "2026-13-01" })).toBeNull();
    // Prefixmatchningen släppte tidigare igenom efterföljande skräp.
    expect(
      normalizeKostnadsfriCompanyProfile({ registeredAt: "2026-07-10 (osäkert)" }),
    ).toBeNull();
  });

  it("lagrar inte ett personnummer i orgNumber", () => {
    expect(
      normalizeKostnadsfriCompanyProfile({ city: "Kista", orgNumber: "811228-9874" }),
    ).toEqual({ city: "Kista" });
  });

  it("kapar långa värden i stället för att avvisa dem", () => {
    const profile = normalizeKostnadsfriCompanyProfile({
      businessDescription: "x".repeat(900),
    });

    expect(profile?.businessDescription).toHaveLength(600);
  });
});

describe("extractKostnadsfriCompanyProfile", () => {
  it("läser profile ur extra_data utan att röra openclaw", () => {
    const profile = extractKostnadsfriCompanyProfile({
      openclaw: { roleLabel: "Alina" },
      profile: { city: "Kista", orgNumber: "559599-5639" },
    });

    expect(profile).toEqual({ city: "Kista", orgNumber: "559599-5639" });
  });

  it("är null när extra_data saknas eller inte bär någon profil", () => {
    expect(extractKostnadsfriCompanyProfile(null)).toBeNull();
    expect(extractKostnadsfriCompanyProfile({ openclaw: {} })).toBeNull();
    expect(extractKostnadsfriCompanyProfile({ profile: null })).toBeNull();
  });
});

describe("isKostnadsfriProfileSlotEmpty", () => {
  it("är tom när nyckeln saknas, är JSON-null eller {}", () => {
    expect(isKostnadsfriProfileSlotEmpty(null)).toBe(true);
    expect(isKostnadsfriProfileSlotEmpty({})).toBe(true);
    expect(isKostnadsfriProfileSlotEmpty({ profile: null })).toBe(true);
    expect(isKostnadsfriProfileSlotEmpty({ profile: {} })).toBe(true);
  });

  it("är tom för ogiltig legacy som inte överlever normalisering", () => {
    expect(
      isKostnadsfriProfileSlotEmpty({
        profile: { personer: [{ namn: "X" }], aktiekapital: "25.000 SEK" },
      }),
    ).toBe(true);
    expect(isKostnadsfriProfileSlotEmpty({ profile: { city: "" } })).toBe(true);
    expect(isKostnadsfriProfileSlotEmpty({ profile: { orgNumber: "123" } })).toBe(true);
  });

  it("är inte tom för en giltig pushad profil", () => {
    expect(isKostnadsfriProfileSlotEmpty({ profile: { city: "Kista" } })).toBe(false);
    expect(
      isKostnadsfriProfileSlotEmpty({
        profile: { city: "Kista", personer: [{ namn: "X" }] },
      }),
    ).toBe(false);
  });
});

describe("isKostnadsfriProfileFallbackSettled", () => {
  const now = new Date("2026-09-15T12:00:00.000Z");

  it("kräver outcome + checkedAt — saknad timestamp är inte permanent", () => {
    expect(isKostnadsfriProfileFallbackSettled({ profileFallback: { outcome: "miss" } }, now)).toBe(
      false,
    );
    expect(isKostnadsfriProfileFallbackSettled({ profileFallback: { outcome: "empty" } }, now)).toBe(
      false,
    );
    expect(
      isKostnadsfriProfileFallbackSettled(
        { profileFallback: { outcome: "hit", checkedAt: now.toISOString() } },
        now,
      ),
    ).toBe(false);
    expect(isKostnadsfriProfileFallbackSettled({ profile: { city: "Kista" } }, now)).toBe(false);
  });

  it("håller miss i 24 h och empty i 6 h, sedan expirerar", () => {
    expect(
      isKostnadsfriProfileFallbackSettled(
        { profileFallback: buildKostnadsfriProfileFallback("miss", new Date(now.getTime() - 1)) },
        now,
      ),
    ).toBe(true);
    expect(
      isKostnadsfriProfileFallbackSettled(
        {
          profileFallback: buildKostnadsfriProfileFallback(
            "miss",
            new Date(now.getTime() - KOSTNADSFRI_PROFILE_FALLBACK_MISS_TTL_MS),
          ),
        },
        now,
      ),
    ).toBe(false);
    expect(
      isKostnadsfriProfileFallbackSettled(
        {
          profileFallback: buildKostnadsfriProfileFallback(
            "empty",
            new Date(now.getTime() - KOSTNADSFRI_PROFILE_FALLBACK_EMPTY_TTL_MS + 1),
          ),
        },
        now,
      ),
    ).toBe(true);
    expect(
      isKostnadsfriProfileFallbackSettled(
        {
          profileFallback: buildKostnadsfriProfileFallback(
            "empty",
            new Date(now.getTime() - KOSTNADSFRI_PROFILE_FALLBACK_EMPTY_TTL_MS),
          ),
        },
        now,
      ),
    ).toBe(false);
  });

  it("bygger exakt { outcome, checkedAt } som ISO-timestamp", () => {
    expect(buildKostnadsfriProfileFallback("miss", now)).toEqual({
      outcome: "miss",
      checkedAt: "2026-09-15T12:00:00.000Z",
    });
    expect(buildKostnadsfriProfileFallback("empty", now)).toEqual({
      outcome: "empty",
      checkedAt: "2026-09-15T12:00:00.000Z",
    });
  });
});

// Ägarbeslut 2026-12-12: registrets adress får läsas som underlag för Alinas
// analys, men inte c/o, box eller lägenhetsnummer (troligen revisorns kontor
// eller ägarens hem) och inget som inte är en hel, välformad adress.
describe("registerAddressForAnalysis", () => {
  const address = (patch: Partial<Record<"streetAddress" | "postalCode" | "city", unknown>> = {}) =>
    registerAddressForAnalysis(
      normalizeKostnadsfriCompanyProfile({ streetAddress: "Kistagången 12", postalCode: "16440", city: "Kista", ...patch }),
    );

  it("ger gata, postnummer och ort i lagrad form för en hel adress", () => {
    expect(address()).toEqual({ street: "Kistagången 12", postalCode: "164 40", city: "Kista" });
    expect(address({ streetAddress: "  Drottninggatan  5 B ", postalCode: "111 51", city: "Stockholm" }))
      .toEqual({ street: "Drottninggatan 5 B", postalCode: "111 51", city: "Stockholm" });
    // «Box» och «lgh» inuti ett ord är inte en box eller ett lägenhetsnummer.
    expect(address({ streetAddress: "Boxvägen 3", city: "Boxholm" })).toMatchObject({ street: "Boxvägen 3", city: "Boxholm" });
    expect(address({ streetAddress: "Plangatan 4", city: "Trosa" })).toMatchObject({ street: "Plangatan 4", city: "Trosa" });
    expect(address({ streetAddress: "Coopvägen 2", city: "Vansbro" })).toMatchObject({ street: "Coopvägen 2", city: "Vansbro" });
  });

  it.each(["Storgatan 12 A", "Storgatan 12A", "Väg 123", "Kungsgatan 4-6", "Industrivägen 1234"])(
    "godtar ett vanligt gatunummer: %s",
    (streetAddress) => {
      expect(address({ streetAddress })).toMatchObject({ street: streetAddress });
    },
  );

  it("läser å, ä och ö i NFD-form och svarar i NFC", () => {
    const result = address({ streetAddress: "Åsögatan 1".normalize("NFD"), city: "Malmö".normalize("NFD") });
    expect(result).toEqual({ street: "Åsögatan 1".normalize("NFC"), postalCode: "164 40", city: "Malmö".normalize("NFC") });
  });

  it.each([
    "c/o Revisorsbyrån AB, Storgatan 1",
    "C/O Andersson Storgatan 1",
    "Storgatan 1 c / o Berg",
    "co Andersson, Storgatan 1",
    "℅ Berg, Storgatan 1",
    "Care of Berg, Storgatan 1",
    "c:o Berg, Storgatan 1",
    "Storgatan 1 C:O Berg",
    "co. Berg, Storgatan 1",
    "co: Berg, Storgatan 1",
    "Storgatan 1, co Andersson",
  ])("ger ingen adress för c/o: %s", (streetAddress) => {
    expect(address({ streetAddress })).toBeNull();
  });

  it.each(["Box 123", "BOX 5012", "Postbox 7", "Postfack 3, Storgatan 1", "Pl 12", "PL 4321 Storgatan"])(
    "ger ingen adress för box: %s",
    (streetAddress) => {
      expect(address({ streetAddress })).toBeNull();
    },
  );

  it.each([
    "Storgatan 1 lgh 1102",
    "Storgatan 1, Lgh.1001",
    "Storgatan 1 LGH1201",
    "Storgatan 1, lägenhet 12",
    "Storgatan 1 lght 1102",
    "Storgatan 1 lgnh 1102",
    "Storgatan 1 lägh 1102",
    "Storgatan 1, lägenhetsnr 12",
    "Storgatan 1 ＬＧＨ 1102",
  ])("ger ingen adress med lägenhetsnummer: %s", (streetAddress) => {
    expect(address({ streetAddress })).toBeNull();
  });

  // Lantmäteriets form: våning och lägenhet som fyra siffror efter gatunumret.
  it.each(["Storgatan 12, 1102", "Storgatan 12 1102", "Storgatan 12,1102", "Storgatan 12 A, 1201", "Storgatan 12B 0901", "Storgatan 12 - 1102"])(
    "ger ingen adress med ett lägenhetsnummer utan «lgh»: %s",
    (streetAddress) => {
      expect(address({ streetAddress })).toBeNull();
    },
  );

  it.each(["Storgatan 1, 2 tr", "Storgatan 1 2tr", "Storgatan 1, tr 3", "Storgatan 1 vån 3", "Storgatan 1, våning 3", "Storgatan 1 3 trappor"])(
    "ger ingen adress med våning: %s",
    (streetAddress) => {
      expect(address({ streetAddress })).toBeNull();
    },
  );

  // c/o utan markör: en person eller ett bolag före kommat.
  it.each(["Anna Andersson, Storgatan 9", "Firma Exempel AB, Storgatan 9", "Revisionsbyrån i Kista, Kistagången 12"])(
    "ger ingen adress när delen före första kommat saknar siffra: %s",
    (streetAddress) => {
      expect(address({ streetAddress })).toBeNull();
    },
  );

  it("ger ingen adress när en del saknas", () => {
    expect(address({ postalCode: undefined })).toBeNull();
    expect(address({ streetAddress: "" })).toBeNull();
    expect(address({ city: "   " })).toBeNull();
    expect(registerAddressForAnalysis(null)).toBeNull();
    // Ett gårdsnamn utan gatunummer räknas inte som en hel adress.
    expect(address({ streetAddress: "Ekbacken" })).toBeNull();
  });

  it("ger ingen adress för för långa eller felformade värden", () => {
    expect(address({ streetAddress: `${"Lång".repeat(25)}gatan 1` })).toBeNull();
    expect(address({ city: "K".repeat(60) })).toBeNull();
    expect(address({ postalCode: "1644" })).toBeNull();
    expect(address({ postalCode: "164 40 Kista" })).toBeNull();
    expect(address({ postalCode: "01234" })).toBeNull();
    expect(address({ streetAddress: "Storgatan 1 <script>" })).toBeNull();
    expect(address({ streetAddress: "info@bolaget.se 1" })).toBeNull();
    expect(address({ streetAddress: "https://bolaget.se/1" })).toBeNull();
    expect(address({ city: "Kista 2" })).toBeNull();
    expect(address({ streetAddress: 42 })).toBeNull();
  });
});
