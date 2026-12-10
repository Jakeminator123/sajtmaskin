import { describe, expect, it } from "vitest";

import {
  buildUserPromptContent,
  CAMPAIGN_DRAFT_REFERENCE_PURPOSE,
  extractComplexityHintFromMeta,
  extractDesignThemePresetFromMeta,
  extractPageCountHintFromMeta,
  extractStyleKeywordsHintFromMeta,
  FIGMA_REFERENCE_PURPOSE,
  INSPECT_POINT_PURPOSE_PREFIX,
  isVideoRequestAttachment,
  normalizeRequestAttachments,
  summarizeDesignReferences,
  VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
  variantTemplateImageInSentPayload,
  type RequestAttachment,
} from "./request-metadata";

const BLOB = "https://abc123.public.blob.vercel-storage.com/user/media";

function textOf(content: ReturnType<typeof buildUserPromptContent>): string {
  if (typeof content === "string") return content;
  const first = content[0];
  return first && first.type === "text" ? first.text : "";
}

describe("buildUserPromptContent — attached media", () => {
  it("hands the model the exact image URL as text AND on the vision channel", () => {
    const attachments: RequestAttachment[] = [
      { type: "user_file", url: `${BLOB}/john-hampus.jpg`, filename: "john-hampus.jpg", mimeType: "image/jpeg" },
    ];
    const content = buildUserPromptContent("Använd denna som headerbild", attachments);

    // multimodal array (vision) is returned when an image is present
    expect(Array.isArray(content)).toBe(true);
    const text = textOf(content);
    expect(text).toContain("Attached media");
    expect(text).toContain(`${BLOB}/john-hampus.jpg`);
    // guards against the fabricated-local-path regression
    expect(text).toContain("Do NOT invent local");

    if (Array.isArray(content)) {
      const imagePart = content.find((p) => p.type === "image");
      expect(imagePart && imagePart.type === "image" ? imagePart.image : "").toBe(
        `${BLOB}/john-hampus.jpg`,
      );
    }
  });

  it("passes a variant template still to vision without exposing it as an embeddable asset", () => {
    const referenceUrl = `${BLOB}/template-still.jpg`;
    const content = buildUserPromptContent("Bygg sajten", [
      {
        type: "system_reference",
        url: referenceUrl,
        filename: "template-style-reference.jpg",
        mimeType: "image/jpeg",
        purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
      },
    ]);

    expect(Array.isArray(content)).toBe(true);
    const text = textOf(content);
    expect(text).toContain("Variant template style reference");
    expect(text).toContain("do not embed");
    expect(text).not.toContain(referenceUrl);
    expect(text).not.toContain("use these exact assets");
    if (Array.isArray(content)) {
      expect(content.some((part) => part.type === "image" && part.image === referenceUrl)).toBe(
        true,
      );
    }
  });

  it("instructs embedding an attached video with its exact URL (no vision part)", () => {
    const attachments: RequestAttachment[] = [
      { type: "user_file", url: `${BLOB}/promo.mp4`, filename: "promo.mp4", mimeType: "video/mp4" },
    ];
    const content = buildUserPromptContent("Lägg in filmen högst upp", attachments);

    // no image → plain string
    expect(typeof content).toBe("string");
    const text = textOf(content);
    expect(text).toContain("Videos");
    expect(text).toContain(`${BLOB}/promo.mp4`);
    expect(text).toContain("<video");
  });

  it("still lists non-embeddable docs (pdf/text) as reference material", () => {
    const attachments: RequestAttachment[] = [
      { type: "user_file", url: `${BLOB}/brief.pdf`, filename: "brief.pdf", mimeType: "application/pdf" },
    ];
    const text = textOf(buildUserPromptContent("Följ briefen", attachments));
    expect(text).toContain("Non-image attachments");
    expect(text).toContain(`${BLOB}/brief.pdf`);
  });

  it("returns the plain prompt untouched when there are no attachments", () => {
    expect(buildUserPromptContent("Bara text", [])).toBe("Bara text");
    expect(buildUserPromptContent("Bara text")).toBe("Bara text");
  });

  it("detects video by extension when the mime type is missing", () => {
    const byExt: RequestAttachment = { url: `${BLOB}/clip.webm`, filename: "clip.webm" };
    const byMime: RequestAttachment = { url: `${BLOB}/x`, filename: "x", mimeType: "video/quicktime" };
    const notVideo: RequestAttachment = { url: `${BLOB}/logo.png`, filename: "logo.png", mimeType: "image/png" };
    expect(isVideoRequestAttachment(byExt)).toBe(true);
    expect(isVideoRequestAttachment(byMime)).toBe(true);
    expect(isVideoRequestAttachment(notVideo)).toBe(false);
  });

  it("never classifies one attachment as both image and video (mime wins over extension)", () => {
    // image MIME but a .mp4 filename must resolve to image only
    const imageMimeVideoExt: RequestAttachment = {
      url: `${BLOB}/weird.mp4`,
      filename: "weird.mp4",
      mimeType: "image/jpeg",
    };
    expect(isVideoRequestAttachment(imageMimeVideoExt)).toBe(false);

    const text = textOf(buildUserPromptContent("Använd bilden", [imageMimeVideoExt]));
    expect(text).toContain("**Images**");
    expect(text).not.toContain("**Videos**");
  });

  it("normalizeRequestAttachments keeps url + metadata and drops junk", () => {
    const normalized = normalizeRequestAttachments([
      { url: `${BLOB}/a.jpg`, filename: "a.jpg", mimeType: "image/jpeg", size: 1234 },
      { nope: true },
      "not-an-object",
    ]);
    expect(normalized).toHaveLength(1);
    expect(normalized[0].url).toBe(`${BLOB}/a.jpg`);
    expect(normalized[0].size).toBe(1234);
  });

  it("offrar systemreferensen, inte en användarbild, när budgeten är full", () => {
    // Anroparen lägger mallbilden först och visionkanalen tar bara fyra bilder.
    // Med fyra användarbilder måste referensen falla bort — den är en stilhint
    // som dessutom är märkt "do not embed", så platsen den tar kan aldrig bli
    // en bild i den genererade sajten.
    const attachments: RequestAttachment[] = [
      {
        url: `${BLOB}/template.png`,
        mimeType: "image/png",
        purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
      },
      ...[1, 2, 3, 4].map((n) => ({
        url: `${BLOB}/user-${n}.jpg`,
        mimeType: "image/jpeg",
      })),
    ];

    const content = buildUserPromptContent("bygg en sajt", attachments);
    const images = Array.isArray(content)
      ? content.filter((part) => part.type === "image").map((part) => part.image)
      : [];

    expect(images).toEqual([1, 2, 3, 4].map((n) => `${BLOB}/user-${n}.jpg`));
    expect(images).not.toContain(`${BLOB}/template.png`);
    // Textblocket lovar "One reference image is supplied on the vision
    // channel" — det får inte stå kvar när referensen inte kom med.
    expect(textOf(content)).not.toContain("Variant template style reference");
  });

  it("behåller systemreferensen när det finns plats kvar", () => {
    const attachments: RequestAttachment[] = [
      {
        url: `${BLOB}/template.png`,
        mimeType: "image/png",
        purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
      },
      { url: `${BLOB}/user-1.jpg`, mimeType: "image/jpeg" },
    ];

    const content = buildUserPromptContent("bygg en sajt", attachments);
    const images = Array.isArray(content)
      ? content.filter((part) => part.type === "image").map((part) => part.image)
      : [];

    expect(images).toContain(`${BLOB}/template.png`);
    expect(images).toContain(`${BLOB}/user-1.jpg`);
    expect(textOf(content)).toContain("Variant template style reference");
  });

  it("variantTemplateImageInSentPayload follows the same vision cap", () => {
    const variantStill: RequestAttachment = {
      url: `${BLOB}/template.png`,
      mimeType: "image/png",
      purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
    };
    const fourUsers = [1, 2, 3, 4].map((n) => ({
      url: `${BLOB}/user-${n}.jpg`,
      mimeType: "image/jpeg",
    }));

    expect(variantTemplateImageInSentPayload([variantStill, ...fourUsers])).toBe(false);
    expect(variantTemplateImageInSentPayload([variantStill, fourUsers[0]])).toBe(true);
  });

  it("normalizeRequestAttachments låter inte en klient sätta systemreferens-markören", () => {
    // Markören är serverreserverad. Går den igenom klassas användarbilden som
    // systemreferens och utesluts ur URL-textblocket — modellen ser bilden men
    // saknar adressen och hittar på en lokal /media/-sökväg.
    const normalized = normalizeRequestAttachments([
      {
        url: `${BLOB}/mine.jpg`,
        mimeType: "image/jpeg",
        purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
      },
    ]);

    expect(normalized[0].purpose).toBeUndefined();
    expect(textOf(buildUserPromptContent("bygg en sajt", normalized))).toContain(
      `${BLOB}/mine.jpg`,
    );
  });
});

describe("buildUserPromptContent — the campaign draft's picture (SKISSREF)", () => {
  const draft: RequestAttachment = {
    type: "image",
    url: "data:image/jpeg;base64,/9j/2Q==",
    filename: "draft-first-screen.jpg",
    mimeType: "image/jpeg",
    purpose: CAMPAIGN_DRAFT_REFERENCE_PURPOSE,
  };

  it("puts the picture on the vision channel as the build's reference, never as an asset to embed", () => {
    const content = buildUserPromptContent("Bygg sajten", [draft]);
    expect(Array.isArray(content)).toBe(true);
    const text = textOf(content);
    expect(text).toContain("## The draft the company saw (system-supplied picture — do not embed)");
    expect(text).toContain("It is the visual reference for this first build");
    expect(text).not.toContain(draft.url);
    expect(text).not.toContain("use these exact assets");
    if (Array.isArray(content)) {
      expect(content.filter((part) => part.type === "image")).toEqual([
        { type: "image", image: draft.url, mediaType: "image/jpeg" },
      ]);
    }
    expect(summarizeDesignReferences([draft])[0]).not.toHaveProperty("url");
  });

  it("goes after the user's own pictures and before the template reference in the vision budget", () => {
    const template: RequestAttachment = { url: `${BLOB}/still.jpg`, mimeType: "image/jpeg", purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE };
    const mine: RequestAttachment = { url: `${BLOB}/mine.jpg`, mimeType: "image/jpeg" };
    const content = buildUserPromptContent("Bygg", [template, draft, mine]);
    if (!Array.isArray(content)) throw new Error("vision content expected");
    expect(content.filter((part) => part.type === "image").map((part) => part.type === "image" && part.image))
      .toEqual([mine.url, draft.url, template.url]);
  });

  it("never lets a client set the draft's marker", () => {
    const normalized = normalizeRequestAttachments([{ url: `${BLOB}/mine.jpg`, mimeType: "image/jpeg", purpose: CAMPAIGN_DRAFT_REFERENCE_PURPOSE }]);
    expect(normalized[0].purpose).toBeUndefined();
    const text = textOf(buildUserPromptContent("bygg", normalized));
    expect(text).not.toContain("The draft the company saw");
    expect(text).toContain(`${BLOB}/mine.jpg`);
  });

  it("leaves a turn without the picture exactly as before", () => {
    expect(buildUserPromptContent("Bygg sajten", [])).toBe("Bygg sajten");
    expect(textOf(buildUserPromptContent("Bygg", [{ url: `${BLOB}/mine.jpg`, mimeType: "image/jpeg" }]))).not.toContain("The draft the company saw");
  });
});

describe("buildUserPromptContent — the user's reference pictures (H10)", () => {
  const capture: RequestAttachment = {
    type: "user_file",
    url: `${BLOB}/inspect-capture.png`,
    filename: "inspect-capture.png",
    mimeType: "image/png",
    purpose: `${INSPECT_POINT_PURPOSE_PREFIX} x=50.0 y=50.0 heading=Våra tjänster`,
  };
  const figma: RequestAttachment = {
    type: "user_file",
    url: "https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/frame.png",
    filename: "landing.png",
    mimeType: "image/png",
    purpose: FIGMA_REFERENCE_PURPOSE,
  };

  it.each([
    ["a screenshot from the mark tool", capture],
    ["a rendered Figma frame", figma],
  ])("sends %s as a reference on the vision channel, never as an asset to embed", (_label, reference) => {
    const content = buildUserPromptContent("Gör den markerade ytan större", [reference]);
    const text = textOf(content);

    expect(text).not.toContain("use these exact assets");
    expect(text).not.toContain("Embed each asset");
    expect(text).not.toContain(reference.url);
    expect(text).toContain("Reference images (user-provided — do not embed)");
    expect(text).toContain(`**${reference.filename}** — purpose: ${reference.purpose}`);
    expect(Array.isArray(content) && content.some((part) => part.type === "image" && part.image === reference.url)).toBe(true);
  });

  it("keeps the customer's own picture embeddable next to a marked screenshot", () => {
    const photo: RequestAttachment = { type: "user_file", url: `${BLOB}/hero.jpg`, filename: "hero.jpg", mimeType: "image/jpeg" };
    const text = textOf(buildUserPromptContent("Byt bilden i heron", [capture, photo]));
    const embedBlock = text.slice(text.indexOf("## Attached media"), text.indexOf("## Reference images"));

    expect(embedBlock).toContain(`${BLOB}/hero.jpg`);
    expect(embedBlock).not.toContain("inspect-capture.png");
    expect(text).not.toContain(capture.url);
  });

  it("gives the design plan no address for a marked screenshot", () => {
    expect(summarizeDesignReferences([capture])).toEqual([
      expect.not.objectContaining({ url: expect.anything() }),
    ]);
  });
});

describe("extractPageCountHintFromMeta (Byggval)", () => {
  it("accepts integers in the 1–20 range", () => {
    expect(extractPageCountHintFromMeta({ pageCountHint: 3 })).toBe(3);
    expect(extractPageCountHintFromMeta({ pageCountHint: 1 })).toBe(1);
    expect(extractPageCountHintFromMeta({ pageCountHint: 20 })).toBe(20);
  });

  it("rejects out-of-range, non-integer and malformed values", () => {
    expect(extractPageCountHintFromMeta({ pageCountHint: 0 })).toBeNull();
    expect(extractPageCountHintFromMeta({ pageCountHint: 21 })).toBeNull();
    expect(extractPageCountHintFromMeta({ pageCountHint: 2.5 })).toBeNull();
    expect(extractPageCountHintFromMeta({ pageCountHint: "3" })).toBeNull();
    expect(extractPageCountHintFromMeta({})).toBeNull();
    expect(extractPageCountHintFromMeta(null)).toBeNull();
  });
});

describe("extractComplexityHintFromMeta (Byggval)", () => {
  it("accepts exactly the three enum values", () => {
    expect(extractComplexityHintFromMeta({ complexityHint: "simple" })).toBe("simple");
    expect(extractComplexityHintFromMeta({ complexityHint: "medium" })).toBe("medium");
    expect(extractComplexityHintFromMeta({ complexityHint: "complex" })).toBe("complex");
  });

  it("rejects everything else", () => {
    expect(extractComplexityHintFromMeta({ complexityHint: "auto" })).toBeNull();
    expect(extractComplexityHintFromMeta({ complexityHint: 3 })).toBeNull();
    expect(extractComplexityHintFromMeta({})).toBeNull();
    expect(extractComplexityHintFromMeta(null)).toBeNull();
  });
});

describe("extractStyleKeywordsHintFromMeta (Byggval)", () => {
  it("trims, dedupes case-insensitively and caps at 8", () => {
    expect(
      extractStyleKeywordsHintFromMeta({
        styleKeywordsHint: [" warm ", "Warm", "lokal", 42, "", "a".repeat(41)],
      }),
    ).toEqual(["warm", "lokal"]);
    const many = Array.from({ length: 12 }, (_, i) => `kw${i}`);
    expect(extractStyleKeywordsHintFromMeta({ styleKeywordsHint: many })).toHaveLength(8);
  });

  it("returns empty array for malformed meta", () => {
    expect(extractStyleKeywordsHintFromMeta({ styleKeywordsHint: "warm" })).toEqual([]);
    expect(extractStyleKeywordsHintFromMeta(null)).toEqual([]);
  });
});

describe("extractDesignThemePresetFromMeta (Byggval Färg)", () => {
  it("passes a chosen color cluster through", () => {
    expect(extractDesignThemePresetFromMeta({ designTheme: "blue" })).toBe("blue");
    expect(extractDesignThemePresetFromMeta({ designThemePreset: " teal " })).toBe("teal");
  });

  it("treats Färg Auto (stored as off) as no preference", () => {
    expect(extractDesignThemePresetFromMeta({ designTheme: "off" })).toBeNull();
    expect(extractDesignThemePresetFromMeta({ designThemePreset: "OFF" })).toBeNull();
    expect(extractDesignThemePresetFromMeta({})).toBeNull();
    expect(extractDesignThemePresetFromMeta(null)).toBeNull();
  });
});
