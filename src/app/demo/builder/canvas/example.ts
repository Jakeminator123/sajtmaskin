export const EXAMPLE_PROMPT =
  "Bygg en portfolio för fotografen Iris Lund. Visa ett bildgalleri med lightbox, en presentationsvideo och ett kontaktformulär för uppdragsförfrågningar.";

// An authored example of fields from /api/ai/brief. Never attach it to a different prompt.
export const EXAMPLE_BRIEF = {
  projectTitle: "Iris Lund · fotograf",
  brandName: "Iris Lund",
  oneSentencePitch: "En portfolio för redaktionellt fotografi.",
  targetAudience: "Bildredaktörer och uppdragsgivare",
  primaryCallToAction: "Fråga om ett uppdrag",
  requestedCapabilities: ["gallery-lightbox", "video-embed", "contact-form"],
  toneAndVoice: ["personlig", "direkt"],
  pages: [
    {
      name: "Start",
      path: "/",
      purpose: "Presentera fotografen och utvalda arbeten.",
      sections: [
        {
          type: "hero",
          heading: "Människor i sitt eget ljus",
          bullets: ["Ett porträtt över hela bredden."],
        },
        {
          type: "gallery",
          heading: "Utvalda arbeten",
          bullets: ["Bildserier som går att öppna i ett galleri."],
        },
      ],
    },
    {
      name: "Om Iris",
      path: "/om",
      purpose: "Visa vem som står bakom kameran.",
      sections: [
        {
          type: "about",
          heading: "Bakom kameran",
          bullets: ["En kort presentationsvideo från studion."],
        },
      ],
    },
    {
      name: "Kontakt",
      path: "/kontakt",
      purpose: "Ta emot uppdragsförfrågningar.",
      sections: [
        {
          type: "contact",
          heading: "Berätta om ditt uppdrag",
          bullets: ["Formulär med e-post och meddelande."],
        },
      ],
    },
  ],
  imagery: {
    needsImages: true,
    styleKeywords: ["dokumentärt", "naturligt ljus"],
    suggestedSubjects: ["porträtt i studion", "fotografen i arbete"],
    altTextRules: ["Beskriv motivet konkret", "Namnge serien där det hjälper läsaren"],
  },
  visualDirection: {
    styleKeywords: ["editorial", "minimal", "photography"],
    colorPalette: {
      primary: "#222124",
      secondary: "#625E61",
      accent: "#913957",
      background: "#FCF8F6",
      text: "#211D20",
    },
    typography: { headings: "Instrument Serif", body: "Inter" },
  },
};
