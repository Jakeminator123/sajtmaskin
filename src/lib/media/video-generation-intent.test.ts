import { describe, expect, it } from "vitest";
import { resolveVideoGenerationIntent } from "./video-generation-intent";

describe("video generation intent", () => {
  it("uses an explicitly selected image and separately extracts purchase and placement", () => {
    expect(resolveVideoGenerationIntent(
      "Kan du skapa en video: låt bilen köra framåt och lägg in den i heron. Jag godkänner högst 30 krediter.",
      [{ id: "media-123", mimeType: "image/jpeg", status: "success" }],
    )).toEqual({
      prompt: "låt bilen köra framåt", insert: true, placement: "den i heron",
      approvedCredits: 30, sourceMediaId: "123",
    });
  });

  it.each(["9007199254740993", "media-9223372036854775807"])("keeps the exact attached image id %s", (id) => {
    expect(resolveVideoGenerationIntent("Skapa en video: låt bilen svänga", [
      { id, mimeType: "image/jpeg", status: "success" },
    ])?.sourceMediaId).toBe(id.replace(/^media-/, ""));
  });

  it.each([
    ["skapa videos", ""],
    ["Skapa videor", ""],
    ["Skapa videor av mina bilder", ""],
    ["Gör filmer av bilderna.", ""],
    ["Gör videor", ""],
    ["Gör filmer: vågorna rör sig", "vågorna rör sig"],
    ["Gör några korta klipp där vågorna rör sig", "där vågorna rör sig"],
    ["Make videos of the beach", "of the beach"],
    ["Gör video om vårt företag", "om vårt företag"],
    ["Gör video på min hund som springer", "på min hund som springer"],
    ["Make video for the homepage", "for the homepage"],
    ["Gör filmer om våra produkter", "om våra produkter"],
    ["Make videos about our product", "about our product"],
    ["Generera några korta klipp där vågorna rör sig", "där vågorna rör sig"],
    ["Create clips of the car driving", "of the car driving"],
    ["Kan du skapa ett videoklipp?", ""],
    ["Jag vill ha en video där bilen kör förbi", "där bilen kör förbi"],
    ["Jag skulle vilja ha ett kort klipp", ""],
  ])("opens the video order for %s", (message, prompt) => {
    expect(resolveVideoGenerationIntent(message, [])).toEqual({ prompt, insert: false });
  });

  it.each([
    ["Skapa några korta klipp där vågorna rör sig. Jag godkänner högst 30 krediter.", "där vågorna rör sig"],
    ["Skapa videor av mina bilder. Jag godkänner högst 30 krediter.", ""],
    ["Skapa klipp av bilden. Jag godkänner högst 30 krediter.", ""],
    ["Gör filmer om våra produkter. Jag godkänner högst 30 krediter.", "om våra produkter"],
    ["Make videos about our product. I approve up to 30 credits.", "about our product"],
  ])("never pre-approves an order for several videos: %s", (message, prompt) => {
    const image = [{ id: "media-123", mimeType: "image/jpeg", status: "success" }];
    expect(resolveVideoGenerationIntent(message, image)).toEqual({ prompt, insert: false, sourceMediaId: "123" });
    expect(resolveVideoGenerationIntent(message, [])).toEqual({ prompt, insert: false });
  });

  it.each([
    ["Skapa video: vågorna rör sig. Jag godkänner högst 30 krediter.", "vågorna rör sig"],
    ["Gör video om vårt företag. Jag godkänner högst 30 krediter.", "om vårt företag"],
  ])("still pre-approves one video without an article, as before: %s", (message, prompt) => {
    expect(resolveVideoGenerationIntent(message, [
      { id: "media-123", mimeType: "image/jpeg", status: "success" },
    ])).toEqual({ prompt, insert: false, approvedCredits: 30, sourceMediaId: "123" });
  });

  it("treats «lägg till en video» as an order the customer completes, never a pre-approved one", () => {
    expect(resolveVideoGenerationIntent("Lägg till en video i heron. Jag godkänner högst 30 krediter.", [
      { id: "media-123", mimeType: "image/jpeg", status: "success" },
    ])).toEqual({ prompt: "", insert: true, placement: "i heron", approvedCredits: 30, sourceMediaId: "123" });
    expect(resolveVideoGenerationIntent("Kan du lägga till en ny video?", [])).toEqual({ prompt: "", insert: true });
  });

  it.each([
    "Bädda in befintlig MP4 på startsidan.",
    "Kan du lägga in min video?",
    "Hur skapar jag en video?",
    "Vad kostar det att skapa en video?",
    "Skapa inte en video, lägg bara in min gamla.",
    "Lägg in befintlig video och skapa en titel.",
    "Kan du skapa videor?",
    "Can you make videos?",
    "Kan man skapa videor här?",
    "Går det att lägga till en video?",
    "Jag vill inte ha en video i heron.",
    "Jag vill ha videon i heron.",
    "Jag vill ha videor som spelas automatiskt.",
    "Lägg till videon i heron.",
    "Lägg till en video från YouTube i heron.",
    "Lägg till en video https://youtu.be/dQw4w9WgXcQ i heron",
    "Skapa en video som https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "Lägg till en video från mediebanken i heron.",
    "Lägg till en video jag har laddat upp.",
    "Jag vill ha en befintlig video i heron.",
    "Lägg till en videosektion i heron.",
    "Skapa en video-sektion med tre filmer.",
    "Skapa filmerna igen.",
    "Lägg till en videoöversikt",
    "Lägg till en videoöversikt i heron.",
    "Skapa en filmöversikt",
    "Gör videor mindre på mobil",
    "Gör videor responsiva",
    "Gör klipp mindre",
    "Gör filmer och bilder större i galleriet",
    "Make videos responsive",
    "Make clips loop",
    "Gör några videor mindre på mobil",
    "Gör videor på mobilen mindre",
    "Gör videor, vågorna rör sig",
    "Gör videor mindre på mobil. Jag godkänner högst 30 krediter.",
  ])("keeps %s on the ordinary chat route", (message) => {
    expect(resolveVideoGenerationIntent(message, [])).toBeUndefined();
  });

  it("requests a selection when there is no uniquely attached supported picture", () => {
    const files = [
      { id: "media-123", mimeType: "image/jpeg", status: "success" },
      { id: "124", mimeType: "image/png", status: "success" },
    ];
    expect(resolveVideoGenerationIntent("Skapa en video av bilden.", files)).toEqual({ prompt: "", insert: false });
  });
});
