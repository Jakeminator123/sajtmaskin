"use client";

import { useCallback, useEffect, useRef, type KeyboardEvent, type RefObject } from "react";

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), [href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Fokus för en egen modal som sätter `aria-modal` utan Radix Dialog. Samma
 * regler som `auth-modal.tsx`: fokus flyttas in när modalen öppnas, Tab och
 * Shift+Tab stannar i den, och fokus går tillbaka dit det var när den stängs.
 *
 * Inte Radix Dialog här, eftersom `RequireAuthModal` lägger `AuthModal` ovanpå
 * sig själv och en Radix-fälla skulle dra tillbaka fokus från den.
 */
export function useDialogFocusTrap<T extends HTMLElement>(
  isOpen: boolean,
): { ref: RefObject<T | null>; onKeyDown: (event: KeyboardEvent<T>) => void } {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current;
    // Ett fält med autoFocus i modalen har redan fokus; flytta bara in det
    // som ligger kvar utanför.
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    }
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, [isOpen]);

  const onKeyDown = useCallback((event: KeyboardEvent<T>) => {
    if (event.key !== "Tab") return;
    const focusable = ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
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
  }, []);

  return { ref, onKeyDown };
}
