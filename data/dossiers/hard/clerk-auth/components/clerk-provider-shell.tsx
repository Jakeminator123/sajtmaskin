"use client";

import { ClerkProvider } from "@clerk/nextjs";
import type { ComponentProps, ReactNode } from "react";

type ClerkProviderProps = ComponentProps<typeof ClerkProvider>;

export interface ClerkProviderShellProps {
  children: ReactNode;
  localization?: ClerkProviderProps["localization"];
  appearance?: ClerkProviderProps["appearance"];
}

/**
 * A real Clerk publishable key is `pk_(test|live)_<base64>` where the base64
 * payload decodes to the instance's frontend API host followed by `$`.
 * Placeholder values (e.g. `pk_test_placeholder`) fail that check and make
 * `<ClerkProvider>` throw "Publishable key not valid" on mount.
 *
 * Exported so sibling components (e.g. `auth-buttons.tsx`) can take the demo
 * path with the exact same check — one definition of "configured".
 */
export function isLikelyValidClerkPublishableKey(key: string | undefined): key is string {
  if (!key) return false;
  const match = /^pk_(test|live)_([A-Za-z0-9+/=]+)$/.exec(key);
  if (!match) return false;
  try {
    return atob(match[2]).endsWith("$");
  } catch {
    return false;
  }
}

/**
 * Wrapper around Clerk's provider that degrades gracefully when keys are
 * missing or are placeholders. When NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is
 * unset — or holds a preview placeholder like `pk_test_placeholder` — we
 * render the children without the provider plus a small banner. This prevents
 * `<ClerkProvider>` from throwing synchronously on mount, which would
 * black-screen the entire app in dev/preview environments where the
 * operator hasn't pasted real keys yet.
 */
export function ClerkProviderShell({
  children,
  localization,
  appearance,
}: ClerkProviderShellProps) {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

  if (!isLikelyValidClerkPublishableKey(publishableKey)) {
    // The visitor reads plain text only. What the owner must connect
    // (NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY) lives in the
    // builder panel and in this block's instructions. `data-demo-notice` is
    // how the keyless probe recognises demo mode.
    return (
      <>
        <div
          role="status"
          data-demo-notice="clerk-auth"
          className="border-b border-border bg-muted/60 px-4 py-2 text-center text-xs text-muted-foreground"
        >
          Inloggning i demoläge – inga riktiga konton skapas här ännu.
        </div>
        {children}
      </>
    );
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      localization={localization}
      appearance={appearance}
    >
      {children}
    </ClerkProvider>
  );
}
