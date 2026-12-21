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
 *
 * Leverans 4 §5 B: en del eller funktion står som levererad («Finns på
 * sidan») bara när den renderade kontrollen såg den (`rendered`). Utan den
 * säger kortet «inte kontrollerad på sidan», aldrig grönt. Funktioner som
 * kräver kundens eget konto står i en egen grupp, varken saknade eller levererade.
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
  SketchReceiptFunction,
  SketchReceiptPart,
} from "@/lib/gen/verify/sketch-receipt";
import type { SketchRenderOutcome, SketchRenderPartResult, SketchRenderReceiptV1 } from "@/lib/gen/verify/sketch-render-receipt";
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

/** What the rendered check saw (§5 B). Only `present` is delivered. */
const RENDER_TEXT: Record<Exclude<SketchRenderOutcome, "unverified">, { text: string; tone: Tone }> = {
  present: { text: "Finns på sidan", tone: "ok" },
  present_hidden: { text: "Finns i koden men syntes inte på sidan", tone: "warn" },
  // Pilot 2: a gallery without images is a frame, not the function.
  present_empty: { text: "Finns på sidan men saknar innehåll: inga bilder att öppna", tone: "warn" },
  present_placeholder: { text: "Galleriet visar reservgrafik. Byt ut den mot egna bilder.", tone: "warn" },
  missing: { text: "Saknas på sidan", tone: "warn" },
};
const NOT_CHECKED_ON_PAGE = "inte kontrollerad på sidan";
const SETUP_TEXT = "Kopplas in senare med ert eget konto";

type Delivery = { text: string; tone: Tone };

type SeenPart = SketchRenderPartResult & { render: Exclude<SketchRenderOutcome, "unverified"> };

function renderedPart(part: Pick<SketchReceiptPart, "id">, rendered: SketchRenderReceiptV1 | null | undefined): SeenPart | null {
  const row = rendered?.checked ? rendered.parts.find((candidate) => candidate.id === part.id) : undefined;
  return row && row.render !== "unverified" ? { ...row, render: row.render } : null;
}

/**
 * A built part's status. Delivered («Finns på sidan») only when the rendered
 * check saw it laid out on its page; without that check the code's answer is
 * given with «inte kontrollerad på sidan», never green.
 */
export function sketchPartDelivery(
  part: Pick<SketchReceiptPart, "id" | "kind" | "use" | "deferredBecause" | "content">,
  rendered?: SketchRenderReceiptV1 | null,
): Delivery {
  if (part.use === "deferred") return { text: sketchPartStatusText(part), tone: "muted" };
  const row = renderedPart(part, rendered);
  if (!row && rendered?.checked && part.kind === "modal" && part.use === "on_page") {
    // The browser does not open it; a closed dialog is neither delivered nor missing.
    return { text: `Visas när besökaren öppnar den, ${NOT_CHECKED_ON_PAGE}`, tone: "muted" };
  }
  if (row) {
    if (row.render !== "missing" && row.reachable === false) {
      return { text: "Finns, men sidan går inte att nå från startsidan", tone: "warn" };
    }
    if (row.render === "present_hidden" && row.desktop === "present" && row.mobile !== "present") {
      return { text: "Syntes på datorn men inte i mobilen", tone: "warn" };
    }
    if (row.render === "present_hidden" && row.mobile === "present" && row.desktop !== "present") {
      return { text: "Syntes i mobilen men inte på datorn", tone: "warn" };
    }
    if (row.render === "present_empty" && part.content === "contact") {
      return { text: "Kontaktsektionen syns men vi hittade ingen direkt kontaktväg", tone: "warn" };
    }
    if (row.render === "present_empty" && part.content === "gallery") {
      return { text: "Sektionen syns men vi hittade inget bildgalleri", tone: "warn" };
    }
    return RENDER_TEXT[row.render];
  }
  if (part.use === "on_page") return { text: `Finns i sidans kod, ${NOT_CHECKED_ON_PAGE}`, tone: "muted" };
  return PART_USE_TEXT[part.use];
}

/**
 * A clicked function's status. A function no page uses is never delivered,
 * whether or not its file exists. Delivered only when the rendered check saw
 * its own part on the page; otherwise the code's answer with «inte
 * kontrollerad på sidan».
 */
export function sketchFunctionDelivery(
  fn: Pick<SketchReceiptFunction, "id" | "use">,
  rendered?: SketchRenderReceiptV1 | null,
): Delivery {
  if (fn.use === "file_only" || fn.use === "missing") return FUNCTION_TEXT[fn.use];
  const row = rendered?.checked ? rendered.functions.find((candidate) => candidate.id === fn.id) : undefined;
  if (row && row.render !== "unverified") {
    if (row.render === "present" && fn.use === "partial") {
      return { text: "Finns på sidan, men bara en del av funktionen används", tone: "warn" };
    }
    return RENDER_TEXT[row.render];
  }
  if (fn.use === "used") return { text: `Används i sajtens kod, ${NOT_CHECKED_ON_PAGE}`, tone: "muted" };
  return FUNCTION_TEXT[fn.use];
}

/** The function needs the customer's own account (the rendered receipt reads the dossier catalogue). */
function needsSetup(fn: Pick<SketchReceiptFunction, "id">, rendered: SketchRenderReceiptV1 | null | undefined): boolean {
  return rendered?.functions.some((candidate) => candidate.id === fn.id && candidate.needsSetup) === true;
}

/** A setup function waits for the customer's account; one no page uses still says so. */
function setupFunctionDelivery(fn: Pick<SketchReceiptFunction, "use">): Delivery {
  if (fn.use === "file_only" || fn.use === "missing") return FUNCTION_TEXT[fn.use];
  return { text: SETUP_TEXT, tone: "muted" };
}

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

/**
 * N4 on #2263: whether the receipt describes the shown version's files.
 * - `current`: the checked files, or a version where only the effect list changed;
 * - `stale`: the files changed after the check (a repair, the customer's or a quick edit, another build);
 * - `unknown`: the receipt does not say which files it checked, or they could not be read;
 * - `checking`: being compared.
 * Only `current` shows the outcomes as valid and the effect switch.
 */
export type SketchReceiptFreshness = "current" | "stale" | "unknown" | "checking";

const FRESHNESS_TEXT: Record<Exclude<SketchReceiptFreshness, "current">, string> = {
  stale: "Sajtens filer har ändrats sedan kvittot gjordes. Utfallen nedan gäller en tidigare version och är inte kontrollerade för den som visas.",
  unknown: "Det går inte att avgöra om kvittot gäller versionen som visas. Utfallen nedan är inte kontrollerade för den.",
  checking: "Kontrollerar att kvittot gäller versionen som visas …",
};

type Props = {
  receipt: SketchBuildReceiptV1;
  /** Whether the receipt describes the shown version's files: only `current` is shown as valid. */
  freshness: SketchReceiptFreshness;
  /** PR H2: the switch for one effect. Rendered only for an effect that can be switched. */
  renderEffectControl?: (effect: SketchReceiptEffect) => ReactNode;
  defaultOpen?: boolean;
  /**
   * A later message carries this build's receipt (an automatic repair replaced
   * the files): this card describes the files before that repair.
   */
  superseded?: boolean;
  /** §5 B: what the browser saw on the built site, from the same message. Null until it has run. */
  rendered?: SketchRenderReceiptV1 | null;
};

export function SketchReceiptCard({
  receipt, freshness, renderEffectControl, defaultOpen = false, superseded = false, rendered: renderedOnMessage = null,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const current = freshness === "current";
  // §5 B on N4: the rendered check counts only for the files this receipt checked
  // (an in-place repair rewrites the receipt before the page is read again).
  const rendered = renderedOnMessage && receipt.basis?.filesRevision === renderedOnMessage.filesRevision
    ? renderedOnMessage : null;
  // An outcome for other files than the shown ones is old: dimmed below, never green.
  const shownTone = (tone: Tone): Tone => (current || tone !== "ok" ? tone : "muted");
  const titleOf = new Map(receipt.parts.map((part) => [part.id, part.title]));
  const built = receipt.parts.filter((part) => part.use !== "deferred");
  const setupParts = receipt.parts.filter((part) => part.use === "deferred" && part.deferredBecause === "connection");
  const later = receipt.parts.filter((part) => part.use === "deferred" && part.deferredBecause !== "connection");
  const setupFunctions = receipt.functions.filter((fn) => needsSetup(fn, rendered));
  const functions = receipt.functions.filter((fn) => !needsSetup(fn, rendered));
  const checkedOnPage = rendered?.checked === true;
  const inPlace = built.filter((part) => part.use === "on_page").length;
  const onPage = built.filter((part) => sketchPartDelivery(part, rendered).tone === "ok").length;
  const effects = receipt.effects.filter((effect) => effect.status !== "deferred");
  const attention = built.length - (checkedOnPage ? onPage : inPlace) +
    functions.filter((fn) => sketchFunctionDelivery(fn, rendered).tone === "warn").length +
    setupFunctions.filter((fn) => setupFunctionDelivery(fn).tone === "warn").length;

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
          {!current ? (
            <Badge variant="outline" className="text-[10px] text-amber-300">
              {freshness === "checking" ? "Kontrollerar …" : "Behöver kontrolleras igen"}
            </Badge>
          ) : receipt.checked && checkedOnPage ? (
            <Badge variant="outline" className={cn("text-[10px]", attention > 0 ? "text-amber-300" : "text-emerald-300")}>
              {onPage} av {built.length} delar {rendered?.parts.some((part) => part.render === "present_placeholder")
                ? "utan anmärkning i sidkontrollen" : "syns på sidan"}
            </Badge>
          ) : receipt.checked ? (
            // Not yet seen on the page: the code's count, never green.
            <Badge variant="outline" className={cn("text-[10px]", attention > 0 ? "text-amber-300" : "text-muted-foreground")}>
              {inPlace} av {built.length} delar i koden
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

      {!current ? (
        <p className="mt-1 text-[11px] text-amber-300" role="status">{FRESHNESS_TEXT[freshness]}</p>
      ) : null}

      {open ? (
        <div className={cn("mt-2 space-y-3", !current && "opacity-50")} data-freshness={freshness}>
          {checkedOnPage ? (
            <p className="text-muted-foreground text-[11px]">Kontrollen visar vilka delar som syns. Kontrollera själv att bilderna stämmer, att knapparna fungerar och att meddelanden kommer fram.</p>
          ) : null}
          {!receipt.checked ? (
            <p className="text-muted-foreground text-[11px]">
              Kontrollen av skissens delar kunde inte göras för den här versionen. Bygget påverkas inte.
            </p>
          ) : null}

          {receipt.checked && !checkedOnPage && (built.length || functions.length) ? (
            <p className="text-muted-foreground text-[11px]">
              {rendered
                ? "Sidan kunde inte kontrolleras den här gången. Bygget påverkas inte och ingenting räknas mot er."
                : "Delarna är inte kontrollerade på sidan ännu."}
            </p>
          ) : null}

          {built.length ? (
            <Group heading="Delar i skissen">
              {built.map((part) => {
                const status = sketchPartDelivery(part, rendered);
                return (
                  <Row key={part.id} title={part.title} detail={`${kindLabel(part.kind)} · ${sketchPageLabel(part.route)}`}
                    status={status.text} tone={shownTone(status.tone)} />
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
                  status={EFFECT_TEXT[effect.status].text} tone={shownTone(EFFECT_TEXT[effect.status].tone)}>
                  {/* PR H2: effektbrytaren sätts in här (inte på ett ersatt kvitto, och bara när kvittot gäller den visade versionen). */}
                  {effect.status === "switchable" && renderEffectControl && !superseded && current ? renderEffectControl(effect) : null}
                </Row>
              ))}
            </Group>
          ) : null}

          {functions.length ? (
            <Group heading="Funktioner ni valde">
              {functions.map((fn) => {
                const status = sketchFunctionDelivery(fn, rendered);
                return <Row key={fn.id} title={fn.label} status={status.text} tone={shownTone(status.tone)} />;
              })}
            </Group>
          ) : null}

          {setupParts.length || setupFunctions.length ? (
            <Group heading="Kräver inställning av dig">
              {setupFunctions.map((fn) => {
                const status = setupFunctionDelivery(fn);
                return <Row key={`fn:${fn.id}`} title={fn.label} status={status.text} tone={status.tone} />;
              })}
              {setupParts.map((part) => (
                <Row key={part.id} title={part.title} detail={`${kindLabel(part.kind)} · ${sketchPageLabel(part.route)}`}
                  status={SETUP_TEXT} tone="muted" />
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
