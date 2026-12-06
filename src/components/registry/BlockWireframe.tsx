import type { CSSProperties, ReactNode } from "react";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";

/**
 * Schematisk förhandsvisning av en sektion (hero, prislista, FAQ …) ritad med
 * divs och temats tokens. Används när ett block saknar bild och live-preview,
 * så att kortet visar *vilken sorts* sektion det är i stället för en generisk
 * ikon. Ren komponent utan hooks eller beroenden: fungerar i server- och
 * klientkomponenter och skalar till behållaren (`h-full w-full`).
 */

export const WIREFRAME_KINDS = [
  "hero",
  "pricing",
  "faq",
  "testimonials",
  "contact",
  "gallery",
  "cta",
  "navigation",
  "footer",
  "menu",
  "features",
  "stats",
  "team",
  "logos",
  "blog",
  "form",
  "chart",
  "generic",
] as const;

export type WireframeKind = (typeof WIREFRAME_KINDS)[number];

export type WireframeSize = "thumb" | "card";

/** Ledtrådar för `wireframeKindFor`; starkast först: section, category, name, title. */
export interface WireframeHints {
  name?: string;
  title?: string;
  category?: string;
  section?: string;
}

export const WIREFRAME_KIND_LABELS: Record<WireframeKind, string> = {
  hero: "Hero",
  pricing: "Prislista",
  faq: "Vanliga frågor",
  testimonials: "Omdömen",
  contact: "Kontakt",
  gallery: "Galleri",
  cta: "Uppmaning",
  navigation: "Navigering",
  footer: "Sidfot",
  menu: "Meny",
  features: "Funktioner",
  stats: "Nyckeltal",
  team: "Team",
  logos: "Logotyper",
  blog: "Blogg",
  form: "Formulär",
  chart: "Diagram",
  generic: "Sektion",
};

/**
 * Ordningen avgör vid flera träffar i samma ledtråd (t.ex. "footer menu" →
 * sidfot, "restaurant menu tabs" → meny). Svenska sammansättningar matchas
 * med ett valfritt bokstavsprefix (`\p{L}*sidfot`, `\p{L}*meny`).
 * "header" är svag och prövas sist.
 */
const KIND_PATTERNS: ReadonlyArray<readonly [WireframeKind, RegExp]> = [
  ["footer", uWordRegex(String.raw`footer|\p{L}*sidfot(?:en)?`, "iu")],
  [
    "navigation",
    uWordRegex(
      String.raw`nav|navbar|navigation|navigering(?:en)?|mega\s+menu|megameny|sidhuvud(?:et)?|topbar|menyrad(?:en)?`,
      "iu",
    ),
  ],
  [
    "menu",
    uWordRegex(
      String.raw`menu|food|dish(?:es)?|restaurant|restaurang\p{L}*|\p{L}*meny(?:n|er)?|matsedel(?:n)?|lunch\p{L}*|rätter(?:na)?`,
      "iu",
    ),
  ],
  [
    "pricing",
    uWordRegex(
      String.raw`pricing|prices?|plans?|priser(?:na)?|pris|\p{L}*prislista(?:n)?|prisplan(?:er)?|abonnemang|paket`,
      "iu",
    ),
  ],
  [
    "faq",
    uWordRegex(
      String.raw`faqs?|frequently\s+asked|questions|accordion|vanliga\s+frågor|frågor(?:\s+och\s+svar)?`,
      "iu",
    ),
  ],
  [
    "testimonials",
    uWordRegex(
      String.raw`testimonials?|reviews?|quotes?|\p{L}*omdömen(?:a)?|omdöme|recensioner|recension|kundcitat`,
      "iu",
    ),
  ],
  ["contact", uWordRegex(String.raw`contact|kontakt\p{L}*|\p{L}*kontakt`, "iu")],
  [
    "gallery",
    uWordRegex(
      String.raw`gallery|galleri(?:et)?|\p{L}*galleri(?:et)?|portfolio|photos?|images|bilder(?:na)?|foton`,
      "iu",
    ),
  ],
  [
    "cta",
    uWordRegex(String.raw`cta|call\s+to\s+action|uppmaning|newsletter|nyhetsbrev(?:et)?`, "iu"),
  ],
  ["hero", uWordRegex(String.raw`hero|banner|jumbotron|landing|startsektion|huvudbild`, "iu")],
  [
    "features",
    uWordRegex(
      String.raw`features?|benefits|services|funktioner(?:na)?|egenskaper|fördelar(?:na)?|tjänster(?:na)?`,
      "iu",
    ),
  ],
  [
    "chart",
    uWordRegex(
      String.raw`charts?|graphs?|diagram(?:met)?|\p{L}+diagram(?:met)?|graf(?:en|er)?|staplar(?:na)?`,
      "iu",
    ),
  ],
  [
    "stats",
    uWordRegex(String.raw`stats|statistics|metrics|numbers|kpis?|statistik|nyckeltal|siffror`, "iu"),
  ],
  ["team", uWordRegex(String.raw`team|teamet|staff|people|medarbetare|personal(?:en)?`, "iu")],
  [
    "logos",
    uWordRegex(String.raw`logos?|logo\s+cloud|logotyper|partners|sponsors|clients|samarbetspartners`, "iu"),
  ],
  [
    "blog",
    uWordRegex(String.raw`blog|blogg(?:en)?|articles?|artiklar(?:na)?|news|nyheter(?:na)?|posts|inlägg(?:en)?`, "iu"),
  ],
  [
    "form",
    uWordRegex(
      String.raw`forms?|\p{L}*formulär(?:et)?|signup|sign\s+up|login|log\s+in|registrering|inloggning`,
      "iu",
    ),
  ],
  ["navigation", uWordRegex(String.raw`header`, "iu")],
];

/** Delar kebab/snake/camelCase och bokstav+siffra ("hero1" → "hero 1"). */
function normalizeHint(value: string): string {
  return value
    .replace(/^@[^/\s]+\//u, "")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{L})(\p{N})/gu, "$1 $2")
    .replace(/(\p{N})(\p{L})/gu, "$1 $2")
    .replace(/[-_./:]+/gu, " ");
}

/**
 * Väljer wireframe-sort ur engelska/svenska ledtrådar. Den starkaste ledtråd
 * som ger träff vinner (section → category → name → title), så en uttrycklig
 * sektion slår ett tvetydigt namn. Ingen träff → `generic`.
 */
export function wireframeKindFor(input: WireframeHints): WireframeKind {
  const hints = [input.section, input.category, input.name, input.title];
  for (const hint of hints) {
    if (!hint?.trim()) continue;
    const text = normalizeHint(hint);
    for (const [kind, pattern] of KIND_PATTERNS) {
      if (pattern.test(text)) return kind;
    }
  }
  return "generic";
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

type Tone = "strong" | "muted" | "accent" | "surface";

const TONE_CLASS: Record<Tone, string> = {
  strong: "bg-foreground/55",
  muted: "bg-muted-foreground/30",
  accent: "bg-primary/70",
  surface: "border border-border bg-card/70",
};

interface Scale {
  line: string;
  heading: string;
  gap: string;
  pad: string;
  radius: string;
}

const SCALES: Record<WireframeSize, Scale> = {
  thumb: { line: "h-[3px]", heading: "h-[5px]", gap: "gap-[3px]", pad: "p-[7%]", radius: "rounded-[2px]" },
  card: { line: "h-1.5", heading: "h-3", gap: "gap-2", pad: "p-[6%]", radius: "rounded-md" },
};

function Bar({ s, w, tone = "muted", heading = false, style }: {
  s: Scale;
  w: string;
  tone?: Tone;
  heading?: boolean;
  style?: CSSProperties;
}) {
  return (
    <div
      className={`${heading ? s.heading : s.line} shrink-0 rounded-full ${TONE_CLASS[tone]}`}
      style={{ width: w, ...style }}
    />
  );
}

function Box({ s, tone = "surface", className = "", children, style }: {
  s: Scale;
  tone?: Tone;
  className?: string;
  children?: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div className={`${s.radius} ${TONE_CLASS[tone]} ${className}`} style={style}>
      {children}
    </div>
  );
}

function Heading({ s, center = false }: { s: Scale; center?: boolean }) {
  return (
    <div className={`flex flex-col ${s.gap} ${center ? "items-center" : ""}`}>
      <Bar s={s} w="45%" tone="strong" heading />
      <Bar s={s} w="65%" />
    </div>
  );
}

function Repeat({ count, children }: { count: number; children: (index: number) => ReactNode }) {
  return <>{Array.from({ length: count }, (_, index) => children(index))}</>;
}

function Columns({ s, count, children, className = "" }: {
  s: Scale;
  count: number;
  children: (index: number) => ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`grid min-h-0 flex-1 ${s.gap} ${className}`}
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
    >
      <Repeat count={count}>{children}</Repeat>
    </div>
  );
}

function Lines({ s, widths }: { s: Scale; widths: string[] }) {
  return (
    <div className={`flex flex-col ${s.gap}`}>
      {widths.map((w, index) => <Bar key={index} s={s} w={w} />)}
    </div>
  );
}

function renderKind(kind: WireframeKind, s: Scale): ReactNode {
  switch (kind) {
    case "hero":
      return (
        <div className={`grid flex-1 grid-cols-[1.1fr_0.9fr] items-center ${s.gap}`}>
          <div className={`flex flex-col ${s.gap}`}>
            <Bar s={s} w="30%" tone="accent" />
            <Bar s={s} w="90%" tone="strong" heading />
            <Bar s={s} w="70%" tone="strong" heading />
            <Lines s={s} widths={["85%", "60%"]} />
            <div className={`flex ${s.gap} pt-[4%]`}>
              <Bar s={s} w="30%" tone="accent" heading />
              <Bar s={s} w="25%" heading />
            </div>
          </div>
          <Box s={s} className="h-[80%]" />
        </div>
      );
    case "pricing":
      return (
        <>
          <Heading s={s} center />
          <Columns s={s} count={3}>
            {(index) => (
              <Box
                key={index}
                s={s}
                tone="surface"
                className={`flex flex-col ${s.gap} p-[8%] ${index === 1 ? "border-primary/60" : ""}`}
              >
                <Bar s={s} w="50%" />
                <Bar s={s} w="65%" tone="strong" heading />
                <Lines s={s} widths={["80%", "70%", "75%"]} />
                <div className="mt-auto" />
                <Bar s={s} w="100%" tone={index === 1 ? "accent" : "muted"} heading />
              </Box>
            )}
          </Columns>
        </>
      );
    case "faq":
      return (
        <div className={`grid flex-1 grid-cols-[0.8fr_1.2fr] ${s.gap}`}>
          <Heading s={s} />
          <div className={`flex flex-col ${s.gap}`}>
            <Repeat count={4}>
              {(index) => (
                <Box key={index} s={s} className={`flex items-center justify-between ${s.gap} px-[5%] py-[3%]`}>
                  <Bar s={s} w={index % 2 ? "60%" : "75%"} tone="strong" />
                  <Bar s={s} w="6%" />
                </Box>
              )}
            </Repeat>
          </div>
        </div>
      );
    case "testimonials":
      return (
        <>
          <Heading s={s} center />
          <Columns s={s} count={3}>
            {(index) => (
              <Box key={index} s={s} className={`flex flex-col ${s.gap} p-[8%]`}>
                <Bar s={s} w="20%" tone="accent" heading />
                <Lines s={s} widths={["95%", "85%", "60%"]} />
                <div className={`mt-auto flex items-center ${s.gap}`}>
                  <div className="aspect-square w-[18%] rounded-full bg-muted-foreground/40" />
                  <Bar s={s} w="45%" />
                </div>
              </Box>
            )}
          </Columns>
        </>
      );
    case "contact":
      return (
        <div className={`grid flex-1 grid-cols-2 ${s.gap}`}>
          <div className={`flex flex-col ${s.gap}`}>
            <Heading s={s} />
            <Lines s={s} widths={["55%", "50%", "60%"]} />
          </div>
          <Box s={s} className={`flex flex-col ${s.gap} p-[6%]`}>
            <Bar s={s} w="100%" heading />
            <Bar s={s} w="100%" heading />
            <Box s={s} tone="muted" className="min-h-0 flex-1" />
            <Bar s={s} w="40%" tone="accent" heading />
          </Box>
        </div>
      );
    case "gallery":
      return (
        <>
          <Heading s={s} />
          <div className={`grid min-h-0 flex-1 grid-cols-4 grid-rows-2 ${s.gap}`}>
            <Box s={s} tone="muted" className="col-span-2 row-span-2" />
            <Box s={s} tone="muted" />
            <Box s={s} tone="muted" />
            <Box s={s} tone="muted" />
            <Box s={s} tone="muted" />
          </div>
        </>
      );
    case "cta":
      return (
        <Box s={s} className={`flex flex-1 flex-col items-center justify-center ${s.gap} border-primary/40`}>
          <Bar s={s} w="55%" tone="strong" heading />
          <Bar s={s} w="40%" />
          <div className={`flex w-full justify-center ${s.gap} pt-[3%]`}>
            <Bar s={s} w="22%" tone="accent" heading />
            <Bar s={s} w="18%" heading />
          </div>
        </Box>
      );
    case "navigation":
      return (
        <>
          <Box s={s} className={`flex items-center justify-between ${s.gap} px-[4%] py-[3%]`}>
            <Bar s={s} w="14%" tone="strong" heading />
            <div className={`flex flex-1 justify-center ${s.gap}`}>
              <Repeat count={4}>{(index) => <Bar key={index} s={s} w="10%" />}</Repeat>
            </div>
            <Bar s={s} w="14%" tone="accent" heading />
          </Box>
          <div className={`flex flex-1 flex-col ${s.gap} opacity-40`}>
            <Bar s={s} w="50%" tone="strong" heading />
            <Lines s={s} widths={["70%", "55%"]} />
          </div>
        </>
      );
    case "footer":
      return (
        <>
          <div className="flex-1" />
          <Box s={s} className={`flex flex-col ${s.gap} p-[4%]`}>
            <div className={`grid grid-cols-4 ${s.gap}`}>
              <div className={`flex flex-col ${s.gap}`}>
                <Bar s={s} w="70%" tone="strong" heading />
                <Bar s={s} w="90%" />
              </div>
              <Repeat count={3}>
                {(index) => <Lines key={index} s={s} widths={["50%", "70%", "60%", "40%"]} />}
              </Repeat>
            </div>
            <div className="border-t border-border pt-[2%]">
              <Bar s={s} w="35%" />
            </div>
          </Box>
        </>
      );
    case "menu":
      return (
        <>
          <Bar s={s} w="35%" tone="strong" heading />
          <div className={`flex ${s.gap}`}>
            <Bar s={s} w="14%" tone="accent" heading />
            <Bar s={s} w="14%" heading />
            <Bar s={s} w="14%" heading />
          </div>
          <Columns s={s} count={2}>
            {(index) => (
              <div key={index} className={`flex flex-col ${s.gap}`}>
                <Repeat count={4}>
                  {(row) => (
                    <div key={row} className={`flex items-center justify-between ${s.gap} border-b border-border pb-[3%]`}>
                      <div className={`flex flex-1 flex-col ${s.gap}`}>
                        <Bar s={s} w="60%" tone="strong" />
                        <Bar s={s} w="80%" />
                      </div>
                      <Bar s={s} w="12%" tone="strong" />
                    </div>
                  )}
                </Repeat>
              </div>
            )}
          </Columns>
        </>
      );
    case "features":
      return (
        <>
          <Heading s={s} center />
          <div className={`grid min-h-0 flex-1 grid-cols-3 grid-rows-2 ${s.gap}`}>
            <Repeat count={6}>
              {(index) => (
                <div key={index} className={`flex flex-col ${s.gap}`}>
                  <Box s={s} tone="accent" className="aspect-square w-[16%]" />
                  <Bar s={s} w="60%" tone="strong" />
                  <Bar s={s} w="85%" />
                </div>
              )}
            </Repeat>
          </div>
        </>
      );
    case "stats":
      return (
        <>
          <Heading s={s} center />
          <Columns s={s} count={4} className="items-center">
            {(index) => (
              <div key={index} className={`flex flex-col items-center ${s.gap}`}>
                <Bar s={s} w="60%" tone="accent" heading style={{ transform: "scaleY(1.8)" }} />
                <Bar s={s} w="75%" />
              </div>
            )}
          </Columns>
        </>
      );
    case "team":
      return (
        <>
          <Heading s={s} center />
          <Columns s={s} count={4} className="items-start">
            {(index) => (
              <div key={index} className={`flex flex-col items-center ${s.gap}`}>
                <div className="aspect-square w-[55%] rounded-full bg-muted-foreground/35" />
                <Bar s={s} w="70%" tone="strong" />
                <Bar s={s} w="50%" />
              </div>
            )}
          </Columns>
        </>
      );
    case "logos":
      return (
        <div className={`flex flex-1 flex-col justify-center ${s.gap}`}>
          <div className="flex justify-center">
            <Bar s={s} w="40%" />
          </div>
          <Columns s={s} count={5} className="flex-none items-center">
            {(index) => <Box key={index} s={s} tone="muted" className="h-[10px] w-full opacity-70" />}
          </Columns>
        </div>
      );
    case "blog":
      return (
        <>
          <Heading s={s} />
          <Columns s={s} count={3}>
            {(index) => (
              <div key={index} className={`flex flex-col ${s.gap}`}>
                <Box s={s} tone="muted" className="aspect-video w-full" />
                <Bar s={s} w="30%" tone="accent" />
                <Bar s={s} w="90%" tone="strong" />
                <Bar s={s} w="70%" />
              </div>
            )}
          </Columns>
        </>
      );
    case "form":
      return (
        <div className="flex flex-1 items-center justify-center">
          <Box s={s} className={`flex w-[55%] flex-col ${s.gap} p-[5%]`}>
            <Bar s={s} w="50%" tone="strong" heading />
            <Repeat count={3}>
              {(index) => (
                <div key={index} className={`flex flex-col ${s.gap}`}>
                  <Bar s={s} w="30%" />
                  <Bar s={s} w="100%" heading />
                </div>
              )}
            </Repeat>
            <Bar s={s} w="100%" tone="accent" heading />
          </Box>
        </div>
      );
    case "chart":
      return (
        <>
          <Heading s={s} />
          <Box s={s} className={`flex min-h-0 flex-1 items-end ${s.gap} p-[5%]`}>
            {[45, 80, 60, 95, 70].map((height, index) => (
              <div
                key={index}
                className={`${s.radius} min-w-0 flex-1 ${index % 2 === 1 ? "bg-primary/70" : "bg-muted-foreground/35"}`}
                style={{ height: `${height}%` }}
              />
            ))}
          </Box>
        </>
      );
    case "generic":
      return (
        <>
          <Heading s={s} />
          <div className={`grid min-h-0 flex-1 grid-cols-[1.2fr_0.8fr] ${s.gap}`}>
            <Lines s={s} widths={["95%", "88%", "92%", "70%", "80%"]} />
            <Box s={s} tone="muted" />
          </div>
        </>
      );
  }
}

export interface BlockWireframeProps {
  kind: WireframeKind;
  size?: WireframeSize;
  /** Tillgänglig etikett; standard "Schematisk förhandsvisning: <sort>". */
  label?: string;
  /** Dold för skärmläsare när omgivningen redan namnger blocket (t.ex. kortets titel). */
  decorative?: boolean;
  className?: string;
}

export function BlockWireframe({ kind, size = "thumb", label, decorative = false, className = "" }: BlockWireframeProps) {
  const s = SCALES[size];
  return (
    <div
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": label ?? `Schematisk förhandsvisning: ${WIREFRAME_KIND_LABELS[kind]}` })}
      data-wireframe-kind={kind}
      className={`flex h-full w-full flex-col overflow-hidden bg-background/60 ${s.gap} ${s.pad} ${className}`}
    >
      {renderKind(kind, s)}
    </div>
  );
}
