/** Choices shown by the three optional stops in the pink builder. */
export const ROSA_ADVICE_OPTIONS = {
  scaffold: ["landing-page", "base-nextjs"],
  dossiers: ["gallery-lightbox", "resend-contact-form", "calcom-booking"],
  variant: {
    "app-shell": ["soft-workspace", "clean-utility"],
    "landing-page": ["warm-local", "minimalist-mag"],
    "base-nextjs": ["studio-soft", "starter-neutral"],
  },
} as const;

export const ROSA_ADVICE_QUESTION_MAX = 400;
