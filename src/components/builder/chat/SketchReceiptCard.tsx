"use client";

/**
 * Skisskvittot (L4 PR G): under svaret för en version som byggts från en
 * bekräftad skiss. Säger per del om den finns på sidan där skissen lade den,
 * bara finns i koden, saknas eller kommer senare; per effekt om den går att
 * slå av; per klickad funktion om den används. Läser bara kvittot som
 * finalize sparade på meddelandet (`readSketchBuildReceipt`); andra versioner
 * får inget kort. Svensk kundtext, inga interna koder.
 *
 * PR H2 lägger effektbrytaren i `renderEffectControl`: kortet visar den bara
 * för en effekt som kan slås av och på (`switchable`).
 */

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, ClipboardCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { SKETCH_EFFECTS, SKETCH_PART_KIND_LABEL, type SketchEffectId, type SketchPartKind } from "@/lib/alina-library/sketch/model";
import type {
  SketchBuildReceiptV1,
  SketchEffectStatus,
  SketchFunctionUse,
  SketchPartDeferralReason,
  SketchPartUse,
  SketchReceiptEffect,
  SketchReceiptPart,
} from "@/lib/gen/verify/sketch-receipt";
import { cn } from "@/lib/utils";

type Tone = "ok" | "warn" | "muted";

const PART_USE_TEXT: Record<Exclude<SketchPartUse, "deferred">, { text: string; tone: Tone }> = {
  // «i sidans kod»: the check reads the code; whether it shows is the rendered check's (§5 B).
  on_page: { text: "Finns i sidans kod", tone: "ok" },
  other_page: { text: "Finns, men på en annan sida än i skissen", tone: "warn" },
  file_only: { text: "Finns i koden men används inte på någon sida", tone: "warn" },
  missing: { text: "Kom inte med i bygget", tone: "warn" },
  unverified: { text: "Kunde inte kontrolleras just nu", tone: "muted" },
};

const DEFERRAL_TEXT: Record<SketchPartDeferralReason, string> = {
  connection: "Kopplas in senare med ert eget konto",
  "later-page": "Kommer på en senare sida, när den sidan byggs",
  deselected: "Byggs inte, eftersom ni valt bort funktionen",
  "unknown-function": "Byggs inte: funktionen finns inte bland Sajtmaskins funktioner",
};

const EFFECT_TEXT: Record<SketchEffectStatus, { text: string; tone: Tone }> = {
  switchable: { text: "Kan slås av och på", tone: "ok" },
  ungated: { text: "Kan inte stängas av utan kodändring", tone: "warn" },
  not_switchable: { text: "Kan inte stängas av utan kodändring", tone: "muted" },
  unverified: { text: "Kunde inte kontrolleras just nu", tone: "muted" },
  missing: { text: "Kom inte med i bygget", tone: "warn" },
  deferred: { text: "Kommer med när delen byggs", tone: "muted" },
};

const FUNCTION_TEXT: Record<SketchFunctionUse, { text: string; tone: Tone }> = {
  used: { text: "Används i sajtens kod", tone: "ok" },
  partial: { text: "Bara en del av funktionen används i sajtens kod", tone: "warn" },
  file_only: { text: "Finns i koden men används inte på någon sida", tone: "warn" },
  missing: { text: "Kom inte med i bygget", tone: "warn" },
  unverified: { text: "Kunde inte kontrolleras just nu", tone: "muted" },
};

const TONE_CLASS: Record<Tone, string> = {
  ok: "text-emerald-300",
  warn: "text-amber-300",
  muted: "text-muted-foreground",
};

/** Kundens ord för en sida: startsidan, hela sajten eller adressen. */
export function sketchPageLabel(route: string): string {
  if (route === "/") return "Startsidan";
  if (route === "*") return "Hela sajten";
  return route;
}

/** Statustexten för en del, eller orsaken när den kommer senare. */
export function sketchPartStatusText(part: Pick<SketchReceiptPart, "use" | "deferredBecause">): string {
  if (part.use === "deferred") return part.deferredBecause ? DEFERRAL_TEXT[part.deferredBecause] : "Kommer senare";
  return PART_USE_TEXT[part.use].text;
}

function effectLabel(effect: string): string {
  return SKETCH_EFFECTS[effect as SketchEffectId]?.label ?? "Effekt";
}

function kindLabel(kind: string): string {
  return SKETCH_PART_KIND_LABEL[kind as SketchPartKind] ?? "Del";
}

function Row({ title, detail, status, tone, children }: { title: string; detail?: string; status: string; tone: Tone; children?: ReactNode }) {
  return (
    <li className="flex items-start justify-between gap-3 py-1">
      <span className="min-w-0">
        <span className="text-foreground block truncate text-[11px] font-medium">{title}</span>
        {detail ? <span className="text-muted-foreground block text-[10px]">{detail}</span> : null}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className={cn("text-right text-[11px]", TONE_CLASS[tone])}>{status}</span>
        {children}
      </span>
    </li>
  );
}

function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <div className="text-muted-foreground text-[10px] font-medium uppercase tracking-wide">{heading}</div>
      <ul className="divide-border/30 divide-y">{children}</ul>
    </div>
  );
}

type Props = {
  receipt: SketchBuildReceiptV1;
  /** PR H2: the switch for one effect. Rendered only for an effect that can be switched. */
  renderEffectControl?: (effect: SketchReceiptEffect) => ReactNode;
  defaultOpen?: boolean;
  /**
   * A later message carries this build's receipt (an automatic repair replaced
   * the files): this card describes the files before that repair.
   */
  superseded?: boolean;
};

export function SketchReceiptCard({ receipt, renderEffectControl, defaultOpen = false, superseded = false }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const titleOf = new Map(receipt.parts.map((part) => [part.id, part.title]));
  const built = receipt.parts.filter((part) => part.use !== "deferred");
  const later = receipt.parts.filter((part) => part.use === "deferred");
  const inPlace = built.filter((part) => part.use === "on_page").length;
  const effects = receipt.effects.filter((effect) => effect.status !== "deferred");
  const unusedFunctions = receipt.functions.filter((fn) => fn.use === "file_only" || fn.use === "missing" || fn.use === "partial").length;
  const attention = built.length - inPlace + unusedFunctions;

  return (
    <div className="border-border/60 bg-muted/10 mt-2 rounded-md border px-3 py-2 text-xs" data-testid="sketch-receipt-card">
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        className="hover:text-foreground flex w-full items-center justify-between gap-2 text-left transition-colors"
      >
        <span className="flex items-center gap-2">
          <ClipboardCheck className="text-muted-foreground h-4 w-4" aria-hidden="true" />
          <span className="text-foreground font-medium">Skisskvitto</span>
          {receipt.checked ? (
            <Badge variant="outline" className={cn("text-[10px]", attention > 0 ? "text-amber-300" : "text-emerald-300")}>
              {inPlace} av {built.length} delar på plats
            </Badge>
          ) : (
            <Badge variant="outline" className="text-muted-foreground text-[10px]">Kunde inte kontrolleras</Badge>
          )}
        </span>
        <span className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-[11px]">
          {open ? "Dölj" : "Visa"}
          {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>

      {superseded ? (
        <p className="text-muted-foreground mt-1 text-[11px]">
          Gäller versionen före den automatiska rättningen. Kvittot längre ner gäller den rättade versionen.
        </p>
      ) : null}

      {open ? (
        <div className="mt-2 space-y-3">
          {!receipt.checked ? (
            <p className="text-muted-foreground text-[11px]">
              Kontrollen av skissens delar kunde inte göras för den här versionen. Bygget påverkas inte.
            </p>
          ) : null}

          {built.length ? (
            <Group heading="Delar i skissen">
              {built.map((part) => {
                const status = part.use === "deferred" ? null : PART_USE_TEXT[part.use];
                return (
                  <Row key={part.id} title={part.title} detail={`${kindLabel(part.kind)} · ${sketchPageLabel(part.route)}`}
                    status={sketchPartStatusText(part)} tone={status?.tone ?? "muted"} />
                );
              })}
            </Group>
          ) : null}

          {effects.length ? (
            <Group heading="Effekter">
              {effects.map((effect) => (
                <Row key={`${effect.part}:${effect.effect}`}
                  title={effectLabel(effect.effect)}
                  detail={`${titleOf.get(effect.part) ?? "Delen"}${effect.enabled ? "" : " · avstängd i skissen"}`}
                  status={EFFECT_TEXT[effect.status].text} tone={EFFECT_TEXT[effect.status].tone}>
                  {/* PR H2: effektbrytaren sätts in här (inte på ett ersatt kvitto). */}
                  {effect.status === "switchable" && renderEffectControl && !superseded ? renderEffectControl(effect) : null}
                </Row>
              ))}
            </Group>
          ) : null}

          {receipt.functions.length ? (
            <Group heading="Funktioner ni valde">
              {receipt.functions.map((fn) => (
                <Row key={fn.id} title={fn.label} status={FUNCTION_TEXT[fn.use].text} tone={FUNCTION_TEXT[fn.use].tone} />
              ))}
            </Group>
          ) : null}

          {later.length ? (
            <Group heading="Kommer senare eller byggs inte">
              {later.map((part) => (
                <Row key={part.id} title={part.title} detail={`${kindLabel(part.kind)} · ${sketchPageLabel(part.route)}`}
                  status={sketchPartStatusText(part)} tone="muted" />
              ))}
            </Group>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
