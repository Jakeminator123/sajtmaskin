import { afterEach, describe, expect, it, vi } from "vitest";
import {
  builderDraftMatchesContext,
  consumeMatchingPendingBuilderDraft,
  currentBuilderReturnTo,
  googleOAuthStartHref,
  pendingInitDraftChoices,
  savePendingBuilderDraft,
  serializeAttachmentUrls,
  touchPendingBuilderDraftReturnTo,
} from "./pending-builder-draft";
import {
  DEFAULT_INIT_BUILD_CHOICES,
  resetInitBuildChoices,
  setCurrentInitBuildChoices,
} from "./init-build-choices";

afterEach(() => {
  sessionStorage.clear();
});

describe("pending builder draft", () => {
  it("keeps http(s) attachment URLs and drops local File-like values", () => {
    expect(
      serializeAttachmentUrls([
        { url: "https://blob.example/a.png" },
        { url: "blob:http://localhost/1" },
        { url: "/relative.png" },
        { url: "" },
        null,
      ]),
    ).toEqual(["https://blob.example/a.png"]);
  });

  it("matches builder project/chat context and rejects a different project", () => {
    expect(
      builderDraftMatchesContext("/builder?project=proj_1", "/builder?project=proj_1&foo=1"),
    ).toBe(true);
    expect(
      builderDraftMatchesContext("/builder?project=proj_1", "/builder?project=proj_2"),
    ).toBe(false);
    expect(
      builderDraftMatchesContext("/builder?chatId=chat_new", "/builder?chatId=chat_old"),
    ).toBe(false);
  });

  it("saves a typed prompt and restores it for the same builder returnTo after a Google-style navigation", () => {
    window.history.replaceState({}, "", "/builder?project=proj_1");
    const saved = savePendingBuilderDraft({
      text: "Bygg en pizzeria i Malmö",
      returnTo: "/builder?project=proj_1",
      attachmentUrls: ["https://blob.example/menu.png"],
    });
    expect(saved?.text).toBe("Bygg en pizzeria i Malmö");

    const href = googleOAuthStartHref("/builder?project=proj_1");
    expect(href).toBe("/api/auth/google?redirect=%2Fbuilder%3Fproject%3Dproj_1");
    expect(touchPendingBuilderDraftReturnTo("/builder?project=proj_1")?.text).toBe(
      "Bygg en pizzeria i Malmö",
    );

    expect(consumeMatchingPendingBuilderDraft("/builder?project=proj_2")).toBeNull();
    const restored = consumeMatchingPendingBuilderDraft(currentBuilderReturnTo());
    expect(restored).toMatchObject({
      text: "Bygg en pizzeria i Malmö",
      returnTo: "/builder?project=proj_1",
      attachmentUrls: ["https://blob.example/menu.png"],
    });
    expect(consumeMatchingPendingBuilderDraft(currentBuilderReturnTo())).toBeNull();
  });

  describe("SM-144: the first build's choices", () => {
    const CHOSEN = { ...DEFAULT_INIT_BUILD_CHOICES, pageCount: 3, style: "bold" as const, dossierIds: ["booking"] };
    afterEach(() => resetInitBuildChoices());

    it("keeps the customer's Byggval and level through the Google return, and only once", () => {
      window.history.replaceState({}, "", "/builder?project=proj_1");
      setCurrentInitBuildChoices(CHOSEN);
      savePendingBuilderDraft({ text: "Bygg en frisörsajt", returnTo: "/builder?project=proj_1", ...pendingInitDraftChoices("pro") });
      touchPendingBuilderDraftReturnTo("/builder?project=proj_1");

      const restored = consumeMatchingPendingBuilderDraft(currentBuilderReturnTo());
      expect(restored?.initBuildChoices).toMatchObject({ pageCount: 3, style: "bold", dossierIds: ["booking"] });
      expect(restored?.modelTier).toBe("pro");
      // A replayed return finds nothing left to restore.
      expect(consumeMatchingPendingBuilderDraft(currentBuilderReturnTo())).toBeNull();
    });

    it("never stores a default as if the customer had chosen it", () => {
      resetInitBuildChoices();
      expect(pendingInitDraftChoices(null)).toEqual({});
      savePendingBuilderDraft({ text: "Bygg en frisörsajt", returnTo: "/builder", ...pendingInitDraftChoices(null) });
      const raw = JSON.parse(sessionStorage.getItem("sajtmaskin:pending-builder-draft") ?? "{}");
      expect(raw).not.toHaveProperty("initBuildChoices");
      expect(raw).not.toHaveProperty("modelTier");
    });

    it("reads an older draft without choices, and drops only a broken choice field", () => {
      window.history.replaceState({}, "", "/builder");
      const store = (extra: Record<string, unknown>) => sessionStorage.setItem("sajtmaskin:pending-builder-draft", JSON.stringify({
        text: "Bygg en frisörsajt", returnTo: "/builder", attachmentUrls: [], savedAt: Date.now(), ...extra,
      }));
      store({});
      expect(consumeMatchingPendingBuilderDraft("/builder")).toEqual({
        text: "Bygg en frisörsajt", returnTo: "/builder", attachmentUrls: [], savedAt: expect.any(Number),
      });
      store({ initBuildChoices: { pageCount: "många" }, modelTier: "gpt-9" });
      const broken = consumeMatchingPendingBuilderDraft("/builder");
      expect(broken?.text).toBe("Bygg en frisörsajt");
      expect(broken).not.toHaveProperty("initBuildChoices");
      expect(broken).not.toHaveProperty("modelTier");
      sessionStorage.setItem("sajtmaskin:pending-builder-draft", "{not json");
      expect(consumeMatchingPendingBuilderDraft("/builder")).toBeNull();
      expect(sessionStorage.getItem("sajtmaskin:pending-builder-draft")).toBeNull();
    });
  });

  it("returns null when sessionStorage refuses the write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      expect(
        savePendingBuilderDraft({
          text: "Bygg en pizzeria i Malmö",
          returnTo: "/builder?project=proj_1",
        }),
      ).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("pending builder draft: the guest's preparation (L5 prov 5)", () => {
  const saveId = "0b5c1f6e-8a3d-4c2b-9e7f-1a2b3c4d5e6f";

  it("keeps preparationOpen and its save id over the sign-in, also without text", () => {
    window.history.replaceState({}, "", "/builder?project=proj_1");
    const saved = savePendingBuilderDraft({
      text: "",
      returnTo: "/builder?project=proj_1",
      preparationOpen: true,
      preparationSaveId: saveId,
    });
    expect(saved).toMatchObject({ text: "", preparationOpen: true, preparationSaveId: saveId });

    // The auth modal rewrites returnTo before the redirect: the pair stays.
    expect(touchPendingBuilderDraftReturnTo("/builder?project=proj_1")).toMatchObject({
      preparationOpen: true,
      preparationSaveId: saveId,
    });
    const back = consumeMatchingPendingBuilderDraft("/builder?project=proj_1");
    expect(back).toMatchObject({ preparationOpen: true, preparationSaveId: saveId });
    // Consumed once: a second return finds nothing, so no second first save.
    expect(consumeMatchingPendingBuilderDraft("/builder?project=proj_1")).toBeNull();
  });

  it("drops a preparation without a valid save id, and an empty draft without one", () => {
    expect(savePendingBuilderDraft({
      text: "",
      returnTo: "/builder",
      preparationOpen: true,
      preparationSaveId: "not-a-uuid",
    })).toBeNull();
    const withText = savePendingBuilderDraft({
      text: "Bygg en pizzeria",
      returnTo: "/builder",
      preparationOpen: true,
    });
    expect(withText).not.toHaveProperty("preparationOpen");
    expect(withText).not.toHaveProperty("preparationSaveId");
  });

  it("reads an older draft without the fields as before", () => {
    sessionStorage.setItem("sajtmaskin:pending-builder-draft", JSON.stringify({
      text: "Bygg en pizzeria",
      returnTo: "/builder",
      attachmentUrls: [],
      savedAt: Date.now(),
    }));
    const back = consumeMatchingPendingBuilderDraft("/builder");
    expect(back?.text).toBe("Bygg en pizzeria");
    expect(back).not.toHaveProperty("preparationOpen");
  });
});
