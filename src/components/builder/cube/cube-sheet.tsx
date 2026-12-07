"use client";

/**
 * En egen sida i byggkuben för ytor som annars vore en dialog över allt,
 * som förslagsytan för block (`ComponentProposalSurface`).
 *
 * Skalet lägger `CubeSheetProvider` runt chattpanelen. Kuben renderar
 * `CubeSheetOutlet` över sina sidor; utloppet registrerar sig som värd. En yta
 * i chattpanelen som ser en värd (`useCubeSheetHost`) visar sig då som
 * `CubeSheet` i stället för en dialog: den vrids fram över sidan som står
 * fram, sidorna under blir `inert`, och ett tryck på en flik stänger den.
 * Utan kub (vanlig chatt, kortläget, förhandsvisningens egna ytor utanför
 * providern) finns ingen värd, och ytan är en dialog som förut.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Maximize2, X } from "lucide-react";
import { cn } from "@/lib/utils";

interface CubeSheetContextValue {
  host: HTMLElement | null;
  setHost: (host: HTMLElement | null) => void;
  /** En sida visas just nu. */
  active: boolean;
  setActive: (active: boolean) => void;
  /** Sidan som visas anmäler hur den stängs (`null` när den försvinner). */
  registerDismiss: (dismiss: (() => void) | null) => void;
  /** Stänger sidan som visas, om någon. */
  dismiss: () => void;
}

const CubeSheetContext = createContext<CubeSheetContextValue | null>(null);

export function CubeSheetProvider({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState(false);
  const dismissRef = useRef<(() => void) | null>(null);
  const registerDismiss = useCallback((dismiss: (() => void) | null) => {
    dismissRef.current = dismiss;
  }, []);
  const dismiss = useCallback(() => dismissRef.current?.(), []);
  const value = useMemo(
    () => ({ host, setHost, active, setActive, registerDismiss, dismiss }),
    [host, active, registerDismiss, dismiss],
  );
  return <CubeSheetContext.Provider value={value}>{children}</CubeSheetContext.Provider>;
}

/** Kubens värd för en sida, eller `null` när ytan ska vara en dialog. */
export function useCubeSheetHost(): HTMLElement | null {
  return useContext(CubeSheetContext)?.host ?? null;
}

/** Om en sida visas, och hur kuben stänger den (en flik byts). */
export function useCubeSheetState(): { active: boolean; dismiss: () => void } {
  const context = useContext(CubeSheetContext);
  return { active: context?.active ?? false, dismiss: context?.dismiss ?? noop };
}

function noop() {}

/** Utloppet kuben lägger över sina sidor. Tar ingen plats och inga klick när det är tomt. */
export function CubeSheetOutlet() {
  const setHost = useContext(CubeSheetContext)?.setHost;
  const ref = useCallback((element: HTMLDivElement | null) => setHost?.(element), [setHost]);
  return <div ref={ref} className="absolute inset-0" data-cube-sheet-host="" />;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

export interface CubeSheetProps {
  title: ReactNode;
  /** En rad under rubriken. */
  subtitle?: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  /** Visa ytan större, som en dialog över allt. Utelämnad = ingen knapp. */
  onExpand?: () => void;
  children: ReactNode;
}

/**
 * Sidan själv. Renderas bara när en värd finns; ytan som använder den väljer
 * annars sin dialog. Escape och Stäng anropar `onClose`.
 */
export function CubeSheet({ title, subtitle, icon, onClose, onExpand, children }: CubeSheetProps) {
  const context = useContext(CubeSheetContext);
  const host = context?.host ?? null;
  const setActive = context?.setActive;
  const registerDismiss = context?.registerDismiss;
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  // Kuben gör sidorna under `inert` och stänger sidan när en flik byts.
  useEffect(() => {
    if (!setActive || !registerDismiss) return;
    setActive(true);
    registerDismiss(() => onCloseRef.current());
    return () => {
      setActive(false);
      registerDismiss(null);
    };
  }, [setActive, registerDismiss]);

  // Fokus in i sidan när den visas, och tillbaka dit det var när den stängs —
  // men inte om kunden redan har gått vidare (en flik har fokus).
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = panel.current;
    element?.focus({ preventScroll: true });
    if (element && typeof element.animate === "function" && !window.matchMedia?.(REDUCED_MOTION).matches) {
      element.animate(
        [
          { transform: "perspective(1200px) rotateY(-70deg)", transformOrigin: "left center", opacity: 0 },
          { transform: "none", transformOrigin: "left center", opacity: 1 },
        ],
        { duration: 300, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
      );
    }
    return () => {
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body) return;
        if (previous?.isConnected) previous.focus({ preventScroll: true });
      });
    };
  }, []);

  if (!host) return null;
  const button =
    "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex size-8 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-2 max-sm:size-11";
  return createPortal(
    <section
      ref={panel}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-cube-sheet=""
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
      className={cn(
        "bg-background text-foreground border-border @container pointer-events-auto absolute inset-0 flex flex-col overflow-hidden rounded-xl border border-t-2 border-t-violet-400/70 outline-none",
        "shadow-[0_18px_50px_-24px_rgba(0,0,0,0.75)]",
      )}
    >
      <header className="border-border/60 flex shrink-0 items-start gap-2 border-b py-2 pr-1.5 pl-3">
        {icon ? (
          <span className="mt-1.5 text-violet-400 [&_svg]:size-4" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <div className="min-w-0 flex-1 py-1">
          <h2 id={titleId} className="text-sm leading-5 font-semibold wrap-break-word">
            {title}
          </h2>
          {subtitle ? <p className="text-muted-foreground mt-0.5 text-xs leading-4">{subtitle}</p> : null}
        </div>
        {onExpand ? (
          <button type="button" onClick={onExpand} aria-label="Visa större" title="Visa större" className={button}>
            <Maximize2 className="size-4" aria-hidden="true" />
          </button>
        ) : null}
        <button type="button" onClick={onClose} aria-label="Stäng" title="Stäng" className={button}>
          <X className="size-4" aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
    </section>,
    host,
  );
}
