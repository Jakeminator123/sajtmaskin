"use client";

import { useEffect, useRef, useState } from "react";
import { useAuthStore } from "@/lib/auth/auth-store";
import type { AuthUser } from "@/lib/auth/auth-store";
import {
  currentBuilderReturnTo,
  googleOAuthStartHref,
  touchPendingBuilderDraftReturnTo,
} from "@/lib/builder/pending-builder-draft";
import { noteGoogleAdsConversion } from "@/lib/ads/fire-google-ads-conversion";
import { noteOpenAiRegistrationCompleted } from "@/lib/ads/fire-openai-ads";
import { Button } from "@/components/ui/button";
import { ForgotPasswordPanel } from "@/components/auth/forgot-password-panel";
import { Input } from "@/components/ui/input";
import { X, Mail, Lock, User, Eye, EyeOff, Loader2, Wand2 } from "lucide-react";

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultMode?: "login" | "register";
  /** First-party path to resume after Google or e-postverifiering. */
  returnTo?: string;
  /** Runs only after an inline e-postlogin has updated the auth store. */
  onSuccess?: (user: AuthUser) => void | Promise<void>;
  /**
   * Registreringen hör till ett kampanjprojekt (inbjudans inloggningskrav
   * eller en åtgärd i byggaren). Där gäller inbjudans egna steg och inte
   * kontots tre gratisversioner (H25), så rutan visar raden och märket från
   * före H25, ordagrant: mejlkampanjen är jämförelsegrupp i en mätning, och
   * första bygget är kostnadsfritt där.
   */
  campaignProject?: boolean;
  /**
   * Rubrik och text när rutan öppnas av en åtgärd som kräver konto, t.ex.
   * «Registrera dig för att ladda ner» (kampanjkonto, ägarbeslut 2026-12-08).
   * Texten ersätter raden under rubriken. I ett kampanjprojekt döljs också
   * gratismärket, eftersom kunden redan har byggt (ägarbeslut 2026-12-08).
   */
  purpose?: { register: string; login: string; text: string };
}

export function AuthModal({
  isOpen,
  onClose,
  defaultMode = "login",
  returnTo,
  onSuccess,
  campaignProject = false,
  purpose,
}: AuthModalProps) {
  const [mode, setMode] = useState<"login" | "register" | "forgot">(defaultMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [showResendVerification, setShowResendVerification] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const attemptEpochRef = useRef(0);

  const { setUser } = useAuthStore();

  useEffect(() => {
    attemptEpochRef.current += 1;
    if (isOpen) {
      setMode(defaultMode);
      setError(null);
      setSuccessMessage(null);
      setShowResendVerification(false);
    }
  }, [defaultMode, isOpen]);

  useEffect(() => {
    if (!isOpen) {
      setEmail("");
      setPassword("");
      setName("");
      setShowPassword(false);
      setIsLoading(false);
      setError(null);
      setSuccessMessage(null);
      setShowResendVerification(false);
    }
  }, [isOpen]);

  const handleClose = () => {
    attemptEpochRef.current += 1;
    setIsLoading(false);
    onClose();
  };

  const handleModeChange = (nextMode: "login" | "register" | "forgot") => {
    attemptEpochRef.current += 1;
    setIsLoading(false);
    setMode(nextMode);
    setError(null);
    setSuccessMessage(null);
    setShowResendVerification(false);
  };

  useEffect(() => {
    if (!isOpen) return;
    previousActiveElementRef.current = document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus();
    return () => previousActiveElementRef.current?.focus();
  }, [isOpen]);

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      handleClose();
      return;
    }
    if (event.key !== "Tab") return;

    const focusable = modalRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable?.length) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const attemptEpoch = ++attemptEpochRef.current;
    if (mode === "forgot") return;
    const attemptMode = mode;
    const attemptIsActive = () => attemptEpochRef.current === attemptEpoch;
    setError(null);
    setSuccessMessage(null);
    setShowResendVerification(false);
    setIsLoading(true);

    try {
      const endpoint = attemptMode === "login" ? "/api/auth/login" : "/api/auth/register";
      const body =
        attemptMode === "login"
          ? { email, password }
          : { email, password, name: name || undefined, returnTo };

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      const data = await response.json();
      if (!attemptIsActive()) return;

      if (!data.success) {
        setError(
          data.error || "Inloggning misslyckades. Kontrollera dina uppgifter och försök igen.",
        );
        setShowResendVerification(Boolean(data.requiresEmailVerification && email));
        return;
      }

      if (attemptMode === "register" && data.requiresEmailVerification) {
        noteGoogleAdsConversion("account_created");
        noteOpenAiRegistrationCompleted(
          typeof data.user?.id === "string" ? data.user.id : undefined,
        );
        if (data.emailVerificationSent === false) {
          setError(
            data.message ||
              "Konto skapat, men verifieringsmail kunde inte skickas just nu. Försök igen.",
          );
          setShowResendVerification(Boolean(email));
        } else {
          setSuccessMessage(
            data.message ||
              "Vi har skickat ett verifieringsmail. Öppna länken och välj ditt lösenord för att aktivera kontot.",
          );
        }
        setMode("login");
        setPassword("");
        return;
      }

      if (attemptMode === "register") {
        noteGoogleAdsConversion("account_created");
        noteOpenAiRegistrationCompleted(
          typeof data.user?.id === "string" ? data.user.id : undefined,
        );
      }

      // Update auth store
      if (data.user) {
        setUser(data.user);
      }

      // Close modal
      setIsLoading(false);
      onClose();

      // Reset form
      setEmail("");
      setPassword("");
      setName("");

      if (attemptMode === "login" && data.user && onSuccess) {
        try {
          void Promise.resolve(onSuccess(data.user)).catch((continuationError) => {
            console.error("[AuthModal] Post-login continuation failed:", continuationError);
          });
        } catch (continuationError) {
          console.error("[AuthModal] Post-login continuation failed:", continuationError);
        }
      }
      attemptEpochRef.current += 1;
    } catch {
      if (attemptIsActive()) setError("Kunde inte ansluta till servern");
    } finally {
      if (attemptIsActive()) setIsLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (!email) return;
    const attemptEpoch = ++attemptEpochRef.current;
    const attemptIsActive = () => attemptEpochRef.current === attemptEpoch;
    setError(null);
    setSuccessMessage(null);
    setIsLoading(true);
    try {
      const response = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, returnTo }),
      });
      const data = await response.json();
      if (!attemptIsActive()) return;
      if (!response.ok || !data.success) {
        setError(data.error || "Kunde inte skicka verifieringsmail");
        return;
      }
      setSuccessMessage(data.message || "Verifieringsmail skickat.");
      setShowResendVerification(false);
    } catch {
      if (attemptIsActive()) setError("Kunde inte skicka verifieringsmail");
    } finally {
      if (attemptIsActive()) setIsLoading(false);
    }
  };

  const handleGoogleLogin = () => {
    attemptEpochRef.current += 1;
    const redirectTarget = returnTo || currentBuilderReturnTo();
    touchPendingBuilderDraftReturnTo(redirectTarget);
    // The path is a route handler that 302s to accounts.google.com, not a Next
    // page: the client router cannot follow a cross-origin redirect, so this has
    // to be a document navigation. Destination is built at runtime, so the
    // relative-assign lint rule does not apply to this call.
    window.location.href = googleOAuthStartHref(redirectTarget);
  };

  // Märket lovar gratis versioner (H25) eller, i ett kampanjprojekt, den
  // kostnadsfria första genereringen. När en åtgärd i ett kampanjprojekt
  // öppnar rutan har kunden redan byggt, och märket visas inte.
  const showFreeBadge = mode === "register" && !(campaignProject && purpose);

  return (
    <div className="fixed inset-0 z-100 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70 backdrop-blur-lg" onClick={handleClose} />

      {/* Modal */}
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        onKeyDown={handleDialogKeyDown}
        className="animate-in fade-in zoom-in-95 border-border/35 bg-card/85 relative w-full max-w-md overflow-hidden rounded-2xl border shadow-2xl backdrop-blur-2xl duration-200"
      >
        <div className="from-primary/12 to-primary/4 pointer-events-none absolute inset-0 bg-linear-to-br via-transparent" />

        {/* Close button */}
        <button
          ref={closeButtonRef}
          onClick={handleClose}
          className="border-border/20 bg-secondary/60 text-muted-foreground hover:text-foreground hover:bg-secondary absolute top-4 right-4 z-20 rounded-lg border p-1.5 transition-colors"
          aria-label="Stäng inloggning"
        >
          <X className="h-5 w-5" />
        </button>

        {mode === "forgot" ? (
          <ForgotPasswordPanel
            initialEmail={email}
            onBack={() => handleModeChange("login")}
          />
        ) : (
        <>
        {/* Header */}
        <div className="relative z-10 p-6 pb-4 text-center">
          <h2
            id="auth-modal-title"
            className="text-foreground px-8 text-2xl font-(--font-heading) tracking-tight"
          >
            {mode === "login"
              ? (purpose?.login ?? "Välkommen tillbaka!")
              : (purpose?.register ?? "Skapa konto")}
          </h2>
          <p className="text-muted-foreground mt-2 text-sm">
            {purpose
              ? purpose.text
              : mode === "login"
              ? "Logga in för att fortsätta bygga"
              : campaignProject
                ? "Få din första generering gratis"
                : "Få dina tre första versioner gratis, till exempel ett bygge och två ändringar"}
          </p>

          {/* Account-bound free versions (H25); kampanjprojekt behåller märket från före H25 */}
          {showFreeBadge && (
            <div className="border-primary/25 bg-primary/10 mt-4 inline-flex items-center gap-2 rounded-full border px-4 py-2">
              <Wand2 className="text-primary h-4 w-4" />
              <span className="text-primary text-sm font-medium">
                {campaignProject
                  ? "En kostnadsfri första generering"
                  : "Tre gratis versioner upp till nivån Hög"}
              </span>
            </div>
          )}
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="relative z-10 space-y-4 p-6 pt-0">
          {/* Google login */}
          <Button
            type="button"
            variant="outline"
            className="border-border/30 bg-secondary/50 text-foreground hover:bg-secondary/75 h-11 w-full"
            onClick={handleGoogleLogin}
          >
            <svg className="mr-2 h-5 w-5" viewBox="0 0 24 24">
              <path
                fill="currentColor"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="currentColor"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="currentColor"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              />
              <path
                fill="currentColor"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
            </svg>
            Fortsätt med Google
          </Button>

          {/* Divider */}
          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="border-border/25 w-full border-t" />
            </div>
            <div className="relative flex justify-center text-xs">
              <span className="bg-card text-muted-foreground px-2">eller med e-post</span>
            </div>
          </div>

          {/* Name field (register only) */}
          {mode === "register" && (
            <div className="space-y-1.5">
              <label htmlFor="auth-name" className="text-foreground/90 text-sm font-medium">
                Namn (valfritt)
              </label>
              <div className="relative">
                <User className="text-muted-foreground/70 absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
                <Input
                  id="auth-name"
                  type="text"
                  placeholder="Ditt namn"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="border-border/35 bg-background/40 text-foreground placeholder:text-muted-foreground/60 focus-visible:border-primary/45 h-11 pl-10"
                />
              </div>
            </div>
          )}

          {/* Email field */}
          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="text-foreground/90 text-sm font-medium">
              E-post
            </label>
            <div className="relative">
              <Mail className="text-muted-foreground/70 absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
              <Input
                id="auth-email"
                type="email"
                placeholder="din@email.se"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="border-border/35 bg-background/40 text-foreground placeholder:text-muted-foreground/60 focus-visible:border-primary/45 h-11 pl-10"
              />
            </div>
          </div>

          {/* Password field */}
          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="text-foreground/90 text-sm font-medium">
              Lösenord
            </label>
            <div className="relative">
              <Lock className="text-muted-foreground/70 absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
              <Input
                id="auth-password"
                type={showPassword ? "text" : "password"}
                placeholder={mode === "register" ? "Minst 6 tecken" : "••••••••"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={mode === "register" ? 6 : undefined}
                className="border-border/35 bg-background/40 text-foreground placeholder:text-muted-foreground/60 focus-visible:border-primary/45 h-11 pr-10 pl-10"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="text-muted-foreground/80 hover:text-foreground absolute top-1/2 right-3 -translate-y-1/2"
                aria-label={showPassword ? "Dölj lösenord" : "Visa lösenord"}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {mode === "login" && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => handleModeChange("forgot")}
                  className="text-primary hover:text-primary/80 text-xs font-medium"
                >
                  Glömt lösenord?
                </button>
              </div>
            )}
          </div>

          {/* Error message */}
          {error && (
            <div
              role="alert"
              className="border-destructive/35 bg-destructive/10 text-destructive rounded-xl border p-3 text-sm"
            >
              {error}
            </div>
          )}

          {successMessage && (
            <div
              role="status"
              className="border-primary/35 bg-primary/10 text-primary rounded-xl border p-3 text-sm"
            >
              {successMessage}
            </div>
          )}

          {showResendVerification && (
            <Button
              type="button"
              variant="outline"
              className="border-border/35 bg-secondary/50 text-foreground hover:bg-secondary/75 h-10 w-full"
              onClick={handleResendVerification}
              disabled={isLoading}
            >
              Skicka verifieringsmail igen
            </Button>
          )}

          {/* Submit button */}
          <Button
            type="submit"
            className="bg-primary text-primary-foreground hover:bg-primary-hover h-11 w-full font-medium"
            disabled={isLoading}
          >
            {isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : mode === "login" ? (
              "Logga in"
            ) : (
              "Skapa konto"
            )}
          </Button>
        </form>

        {/* Toggle mode */}
        <div className="text-muted-foreground relative z-10 p-6 pt-0 text-center text-sm">
          {mode === "login" ? (
            <>
              Har du inget konto?{" "}
              <button
                onClick={() => {
                  handleModeChange("register");
                }}
                className="text-primary hover:text-primary/80 font-medium"
              >
                Skapa konto
              </button>
            </>
          ) : (
            <>
              Har du redan ett konto?{" "}
              <button
                onClick={() => {
                  handleModeChange("login");
                }}
                className="text-primary hover:text-primary/80 font-medium"
              >
                Logga in
              </button>
            </>
          )}
        </div>
        </>
        )}
      </div>
    </div>
  );
}
