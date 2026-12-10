"use client";

import { isSupabaseAuthConfigured } from "@/lib/supabase/config";

export interface SupabaseAuthNoticeProps {
  className?: string;
}

/**
 * Discreet "auth not configured" banner (mock: none — login cannot be
 * meaningfully mocked). Renders ONLY when the Supabase public env vars are
 * missing or preview placeholders; with real keys it renders nothing. Mount it
 * near the auth UI (login form / header auth buttons) so an unconfigured
 * preview shows a calm notice instead of a broken sign-in flow. Mirrors the
 * clerk-auth banner tone: neutral/muted, never error-red. The visitor reads
 * plain text only; what the owner must connect (NEXT_PUBLIC_SUPABASE_URL and
 * NEXT_PUBLIC_SUPABASE_ANON_KEY) lives in the builder panel and in this
 * block's instructions. `data-demo-notice` is how the keyless probe
 * recognises demo mode.
 */
export function SupabaseAuthNotice({ className }: SupabaseAuthNoticeProps) {
  if (isSupabaseAuthConfigured()) return null;

  return (
    <div
      role="status"
      data-demo-notice="supabase-auth"
      className={
        className ??
        "border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs text-amber-900"
      }
    >
      Inloggningen är inte öppen ännu.
    </div>
  );
}
