"use client";

import { useMemo, useState, type ComponentProps } from "react";
import dynamic from "next/dynamic";
import {
  CircleAlert,
  ExternalLink,
  MapPin,
  Monitor,
  Moon,
  Plus,
  Save,
  Smartphone,
  Sun,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import type { LibraryItemFacts, LibraryItemSource, LibraryProposal } from "@/lib/alina-library/contract";
import type {
  LibrarySketch,
  SketchEffectState,
  SketchOp,
  SketchPart,
  SketchPartKind,
  SketchPhase,
  SketchRadius,
} from "@/lib/alina-library/sketch/model";
import {
  SKETCH_EFFECTS,
  SKETCH_EFFECT_IDS,
  SKETCH_PART_KIND_LABEL,
  SKETCH_RADII,
  SKETCH_SITE_ROUTE,
} from "@/lib/alina-library/sketch/model";
import { detectSourceEffects, suggestPartKind } from "@/lib/alina-library/sketch/effects";
import { sketchPart, sketchRouteSections } from "@/lib/alina-library/sketch/operations";
import { sketchPreviewEffects, sketchPreviewTokens } from "@/lib/alina-library/sketch/tokens";
import { cn } from "@/lib/utils";
import { AlinaFace, CompatBadge, FieldLabel, KIND_ICON, NoPreviewNotice, OpRefusal, RadiusGlyph, SourceChip } from "./lab-bits";
import type { LabOpError } from "./lab-state";
import { plural, RADIUS_LABEL, registryTypeLabel, routeLabel, SKETCH_LOCKED_TEXT } from "./lab-text";
import {
  NEW_SECTION,
  PROPOSAL_PART_KINDS,
  buildAddPartOps,
  defaultPlacement,
  effectsAreSiteScoped,
  guessKindFromFacts,
  kindMayBeSiteWide,
  kindNeedsSection,
  mayStandOutsideSections,
  partEditOps,
  placementRoutes,
  type PlacementChoice,
} from "./placement";
import { ColorField, Segmented } from "./StylePanel";
import type { ApplyResult } from "./use-library-lab";
import { useItemSource } from "./use-item-source";
import { SketchSection } from "./SketchSite";
import { REGISTRY_CHOICES } from "@/lib/openclaw/registry-choice";
import { libraryItemId } from "@/lib/alina-library/contract";
import { blockRef } from "@/lib/builder/preparation/sketch-sections";

const LibraryPreviewFrame = dynamic(
  () => import("./LibraryPreviewFrame").then((m) => m.LibraryPreviewFrame),
  { ssr: false, loading: () => <Skeleton className="h-full min-h-[320px] w-full rounded-lg" /> },
);

export const OVERLAY_TARGET = "overlay";

const SECTION_BLOCKS = {
  ...REGISTRY_CHOICES,
  "@shadcn/card": { title: "shadcn · Kort" },
  "@shadcn/accordion": { title: "shadcn · Utfällbara rader" },
  "@shadcn/button": { title: "shadcn · Knapp" },
};

export type OverlaySubject =
  | { kind: "proposal"; questionId: string; proposal: LibraryProposal }
  | { kind: "part"; partId: string };

export interface PartOverlayProps {
  localPreview?: Pick<ComponentProps<typeof SketchSection>, "photos" | "business" | "galleryExcluded">;
  subject: OverlaySubject | null;
  sketch: LibrarySketch;
  /** Alina is answering: the overlay shows and models, but does not save. */
  locked: boolean;
  activeRoute: string;
  apply(ops: SketchOp[], target: string): ApplyResult;
  opError: LabOpError | null;
  onJump(phase: SketchPhase): void;
  onClose(): void;
  /** After "Lägg in på skissen": the new part and its page. */
  onAdded(partId: string | null, route: string): void;
}

const PARALLAX = new Set(["scroll-parallax", "pointer-parallax"]);

function subjectKey(subject: OverlaySubject): string {
  return subject.kind === "part" ? `part:${subject.partId}` : `proposal:${subject.questionId}:${subject.proposal.id}`;
}

export function PartOverlay(props: PartOverlayProps) {
  const { subject } = props;
  const part = subject?.kind === "part" ? sketchPart(props.sketch, subject.partId) : null;
  const open = Boolean(subject && (subject.kind === "proposal" || part));
  return (
    <Dialog open={open} onOpenChange={(next) => !next && props.onClose()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(880px,94dvh)] w-[min(1240px,96vw)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      >
        {subject && open ? <OverlayBody key={subjectKey(subject)} {...props} subject={subject} part={part} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function FactsList({ facts, source }: { facts: LibraryItemFacts; source: LibraryItemSource | null }) {
  const rows: [string, React.ReactNode][] = [
    ["Typ", registryTypeLabel(facts.type)],
    ["Licens", facts.license ?? "Inte angiven"],
    [
      "Paket",
      facts.dependencies.length ? (
        <span className="font-mono text-[11.5px]">{facts.dependencies.join(", ")}</span>
      ) : (
        "Inga"
      ),
    ],
    [
      "Andra byggblock",
      facts.registryDependencies.length ? (
        <span className="font-mono text-[11.5px]">{facts.registryDependencies.join(", ")}</span>
      ) : (
        "Inga"
      ),
    ],
  ];
  if (source) {
    rows.push(["Alla paket som behövs", source.npm.length ? <span className="font-mono text-[11.5px]">{source.npm.join(", ")}</span> : "Inga"]);
    rows.push(["Filer från andra byggblock", plural(source.dependencyFiles.length, "fil", "filer")]);
  }
  return (
    <div className="space-y-5">
      <dl className="divide-border/60 divide-y text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[180px_minmax(0,1fr)] gap-4 py-2.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
        {facts.sourceUrl ? (
          <div className="grid grid-cols-[180px_minmax(0,1fr)] gap-4 py-2.5">
            <dt className="text-muted-foreground">Källa</dt>
            <dd className="min-w-0">
              <a
                href={facts.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary inline-flex items-center gap-1 break-all underline-offset-2 hover:underline"
              >
                {facts.sourceUrl}
                <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
              </a>
            </dd>
          </div>
        ) : null}
      </dl>
      {source?.warnings.length ? (
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Att känna till</p>
          <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
            {source.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function CodeView({ source }: { source: LibraryItemSource }) {
  const files = source.files;
  const [index, setIndex] = useState(0);
  const file = files[Math.min(index, files.length - 1)];
  if (!file) return <p className="text-muted-foreground text-sm">Byggblocket har inga egna filer.</p>;
  return (
    <div className="grid h-full min-h-0 grid-cols-[200px_minmax(0,1fr)] gap-3">
      <ul className="scrollbar-thin min-h-0 space-y-0.5 overflow-y-auto" aria-label="Filer">
        {files.map((f, i) => (
          <li key={f.path}>
            <button
              type="button"
              aria-pressed={i === index}
              onClick={() => setIndex(i)}
              title={f.path}
              className={cn(
                "focus-visible:ring-ring w-full truncate rounded-md px-2 py-1 text-left font-mono text-[11.5px] focus-visible:ring-2 focus-visible:outline-none",
                i === index ? "bg-foreground/[0.07] text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04]",
              )}
            >
              {f.path.split("/").pop()}
            </button>
          </li>
        ))}
      </ul>
      <div className="flex min-h-0 flex-col gap-1.5">
        <p className="text-muted-foreground truncate font-mono text-[11px]">{file.path}</p>
        <pre
          tabIndex={0}
          aria-label={`Koden i ${file.path}`}
          className="bg-muted/40 scrollbar-thin min-h-0 flex-1 overflow-auto rounded-md p-3 font-mono text-xs leading-5"
        >
          {file.content}
        </pre>
      </div>
    </div>
  );
}

function OverlayBody(props: PartOverlayProps & { subject: OverlaySubject; part: SketchPart | null }) {
  const { subject, part, sketch } = props;
  const proposal = subject.kind === "proposal" ? subject.proposal : null;
  const ref = proposal ? proposal.ref : (part?.source ?? null);
  const item = useItemSource(props.localPreview ? null : ref);
  const originalBlock = ref ? libraryItemId(ref) : "";
  const [block, setBlock] = useState(originalBlock);
  const source = item.state === "ready" ? item.source : null;
  const facts = proposal?.facts ?? source?.facts ?? null;
  const title = proposal?.title ?? part?.title ?? "";

  // Look: start from the site, with the part's own overrides on top.
  const sitePreview = sketchPreviewTokens(sketch.tokens);
  const startEffects = sketchPreviewEffects(sketch, part);
  const [dark, setDark] = useState(sitePreview.dark);
  const [primary, setPrimary] = useState<string | null>(part?.tokens.primary ?? sketch.tokens.primary);
  const [accent, setAccent] = useState<string | null>(part?.tokens.accent ?? sketch.tokens.accent);
  const [radius, setRadius] = useState<SketchRadius | null>(part?.tokens.radius ?? sketch.tokens.radius);
  const [motion, setMotion] = useState(startEffects.motion);
  const [parallax, setParallax] = useState(startEffects.parallax);
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [tab, setTab] = useState<"view" | "code" | "facts">("view");

  // Effects: a part's own; a proposal's as found in the code once it has arrived.
  const [effects, setEffects] = useState<SketchEffectState[] | null>(part ? part.effects : null);
  const [kindChoice, setKindChoice] = useState<SketchPartKind | null>(null);
  if (proposal && source && effects === null) setEffects(detectSourceEffects(source));
  const suggestedKind: SketchPartKind = part
    ? part.kind
    : source
      ? suggestPartKind(source)
      : proposal
        ? guessKindFromFacts(proposal.ref, proposal.facts)
        : "component";
  const kind = kindChoice ?? suggestedKind;

  // Placement (new parts only).
  const [routeChoice, setRouteChoice] = useState<string | null>(null);
  const [parentChoice, setParentChoice] = useState<string | null | undefined>(undefined);
  const [afterChoice, setAfterChoice] = useState<string | null>(null);
  const baseRoute = props.activeRoute;
  const sectionsOf = (route: string) => (route === SKETCH_SITE_ROUTE ? [] : sketchRouteSections(sketch, route));
  const defaults = defaultPlacement({
    kind,
    placementText: proposal?.placement ?? null,
    activeRoute: routeChoice && routeChoice !== SKETCH_SITE_ROUTE ? routeChoice : baseRoute,
    sections: sectionsOf(routeChoice && routeChoice !== SKETCH_SITE_ROUTE ? routeChoice : baseRoute),
    siteScoped: effectsAreSiteScoped(effects ?? []),
  });
  const choice: PlacementChoice = {
    kind,
    route: routeChoice ?? defaults.route,
    parentId: parentChoice === undefined ? defaults.parentId : parentChoice,
    after: afterChoice ?? defaults.after,
  };
  const where = placementRoutes(kind, effects ?? []);
  if (choice.route === SKETCH_SITE_ROUTE && !where.site) {
    choice.route = baseRoute === SKETCH_SITE_ROUTE ? "/" : baseRoute;
  }
  if (choice.route !== SKETCH_SITE_ROUTE && !where.pages) {
    choice.route = SKETCH_SITE_ROUTE;
    choice.parentId = null;
  }
  const choiceSections = sectionsOf(choice.route);
  // On a page, a part that may not stand outside the sections always gets one (the list has no "outside" choice then).
  if (choice.route !== SKETCH_SITE_ROUTE && kind !== "section" && choice.parentId === null && !mayStandOutsideSections(kind)) {
    choice.parentId = choiceSections.at(-1)?.id ?? NEW_SECTION;
  }

  const [titleDraft, setTitleDraft] = useState(part?.title ?? "");
  const [noteDraft, setNoteDraft] = useState(part?.note ?? "");
  // What the drafts started from. Saving compares against this, so what Alina
  // changed on the part while the overlay stood open is not written back.
  const [opened] = useState(() => ({ part, site: sketch.tokens }));

  const frameTokens = useMemo(
    () => sketchPreviewTokens(sketch.tokens, { primary, accent, radius }).tokens,
    [sketch.tokens, primary, accent, radius],
  );
  const parallaxEffects = (effects ?? []).filter((e) => PARALLAX.has(e.id));
  const parallaxOn = parallax && (parallaxEffects.length === 0 || parallaxEffects.some((e) => e.enabled));
  const error = props.opError?.target === OVERLAY_TARGET ? props.opError : null;
  const KindIcon = KIND_ICON[kind];

  const submit = () => {
    const chosen = { primary, accent, radius };
    if (proposal) {
      const ops = buildAddPartOps({
        proposal,
        choice,
        effects: effects ?? [],
        tokens: chosen,
        site: sketch.tokens,
        nextPartNumber: sketch.nextPartNumber,
      });
      const result = props.apply(ops, OVERLAY_TARGET);
      if (result.ok) props.onAdded(result.addedId, choice.route === SKETCH_SITE_ROUTE ? baseRoute : choice.route);
      return;
    }
    if (!part || !opened.part) return;
    const ops = partEditOps({
      part: opened.part,
      site: opened.site,
      title: titleDraft,
      note: noteDraft,
      tokens: chosen,
      effects: effects ?? opened.part.effects,
    });
    if (block !== originalBlock) ops.push({ op: "update_part", id: part.id, source: block ? blockRef(block) : null });
    for (const effect of effects ?? []) {
      if (effect.enabled && !opened.part.effects.some((e) => e.id === effect.id)) {
        ops.push({ op: "set_effect", partId: part.id, effect: effect.id, enabled: true });
      }
    }
    if (ops.length === 0) {
      props.onClose();
      return;
    }
    const result = props.apply(ops, OVERLAY_TARGET);
    if (result.ok) props.onClose();
  };

  return (
    <>
      {/* Top bar: what it is, and the three views */}
      <div className="border-border/70 flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-5 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="bg-foreground/[0.06] text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-lg">
            <KindIcon className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <DialogTitle className="truncate font-[family-name:var(--font-heading)] text-lg leading-tight font-semibold tracking-tight">
              {title}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs">
                <span className="text-muted-foreground shrink-0">
                  {part ? `${SKETCH_PART_KIND_LABEL[part.kind]} på skissen` : "Förslag från Alina"}
                </span>
                {ref ? <SourceChip source={ref} /> : null}
              </div>
            </DialogDescription>
          </div>
        </div>
        {!props.localPreview && <div role="tablist" aria-label="Visa" className="bg-foreground/[0.05] flex rounded-lg p-0.5">
          {(
            [
              ["view", "Visning"],
              ["code", "Kod"],
              ["facts", "Underlag"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => setTab(value)}
              className={cn(
                "focus-visible:ring-ring rounded-md px-3 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none",
                tab === value ? "bg-background text-foreground ring-border shadow-xs ring-1" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>}
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Stäng" onClick={props.onClose} className="dark:hover:bg-foreground/[0.07]">
          <X aria-hidden="true" />
        </Button>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_380px]">
        {/* Left: the thing itself */}
        <div className="relative flex min-h-0 flex-col bg-[radial-gradient(hsl(var(--border))_1px,transparent_1px)] [background-size:16px_16px]">
          {tab === "view" ? (
            <div className="flex items-center justify-end gap-2 px-4 pt-3">
              <Segmented<"desktop" | "mobile">
                label="Bredd"
                value={viewport}
                options={["desktop", "mobile"]}
                onChange={(v) => setViewport(v)}
                className="w-auto"
                render={(v) =>
                  v === "desktop" ? (
                    <>
                      <Monitor className="size-3.5" aria-hidden="true" />
                      Dator
                    </>
                  ) : (
                    <>
                      <Smartphone className="size-3.5" aria-hidden="true" />
                      Mobil
                    </>
                  )
                }
              />
            </div>
          ) : null}
          <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-4">
            {props.localPreview && part ? (
              <div className={cn("mx-auto", viewport === "mobile" && "max-w-[390px]")}>
                <SketchSection {...props.localPreview} sketch={{ ...sketch, tokens: { ...sketch.tokens, mode: dark ? "dark" : "light",
                    motion: motion ? "moderate" : "off" } }}
                  part={{ ...part, title: titleDraft, note: noteDraft, effects: effects ?? [],
                    source: block ? blockRef(block) : null, tokens: { ...part.tokens, primary, accent, radius } }} />
              </div>
            ) : !ref ? (
              <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
                Delen har inget byggblock ännu. Be Alina om förslag på hur den kan se ut.
              </div>
            ) : item.state === "error" ? (
              <div className="border-brand-warm/40 bg-brand-warm/[0.06] flex items-start gap-2 rounded-lg border p-4 text-sm">
                <CircleAlert className="text-brand-warm mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <p>Byggblocket gick inte att hämta: {item.message}</p>
              </div>
            ) : !source ? (
              <div className="space-y-3" aria-live="polite">
                <span className="sr-only">Hämtar byggblocket …</span>
                <Skeleton className="h-7 w-1/3" />
                <Skeleton className="h-[420px] w-full rounded-lg" />
              </div>
            ) : tab === "view" ? (
              <div className={cn("mx-auto transition-[max-width] duration-300 motion-reduce:transition-none", viewport === "mobile" ? "max-w-[390px]" : "max-w-none")}>
                {source.files.length === 0 ? (
                  <NoPreviewNotice warnings={source.warnings} className="bg-background/90" />
                ) : (
                  <LibraryPreviewFrame
                    source={source}
                    tokens={frameTokens}
                    dark={dark}
                    effects={{ motion, parallax: parallaxOn }}
                  />
                )}
              </div>
            ) : tab === "code" ? (
              <div className="h-full min-h-[420px]">
                <CodeView source={source} />
              </div>
            ) : facts ? (
              <div className="bg-background/90 rounded-lg p-4">
                <FactsList facts={facts} source={source} />
              </div>
            ) : null}
          </div>
        </div>

        {/* Right: why, model, place */}
        <aside className="border-border/70 bg-card/50 flex min-h-0 flex-col border-t md:border-t-0 md:border-l">
          <div className="scrollbar-thin min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
            {proposal ? (
              <section aria-label="Alinas skäl" className="space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlinaFace size={28} className="mt-0.5" />
                  <p className="text-[14.5px] leading-[1.65]">{proposal.why}</p>
                </div>
                {proposal.placement ? (
                  <p className="text-muted-foreground flex items-start gap-1.5 pl-[38px] text-xs leading-5">
                    <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    {proposal.placement}
                  </p>
                ) : null}
                {proposal.adaptations.length ? (
                  <ul className="flex flex-wrap gap-1 pl-[38px]" aria-label="Anpassningar">
                    {proposal.adaptations.map((a) => (
                      <li key={a} className="bg-foreground/[0.06] text-foreground/85 rounded-md px-1.5 py-0.5 text-[11.5px]">
                        {a}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : part ? (
              <section aria-label="Delen" className="space-y-3">
                {part.kind === "section" && <label className="block space-y-1.5 text-sm">
                  Byggblock
                  <select className="bg-background block w-full rounded-md border p-2" value={block}
                    disabled={props.locked} onChange={(event) => setBlock(event.target.value)}>
                    <option value="">Anpassa efter innehållet (shadcn)</option>
                    {originalBlock && !Object.hasOwn(SECTION_BLOCKS, originalBlock) && <option value={originalBlock}>{originalBlock}</option>}
                    {Object.entries(SECTION_BLOCKS).map(([id, choice]) => <option key={id} value={id}>{choice.title}</option>)}
                  </select>
                </label>}
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="overlay-title">Namn</FieldLabel>
                  <input
                    id="overlay-title"
                    value={titleDraft}
                    maxLength={80}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    className="border-input focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 h-8 w-full rounded-md border bg-transparent px-2.5 text-sm outline-none focus-visible:ring-[3px]"
                  />
                </div>
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="overlay-note">Anteckning</FieldLabel>
                  <textarea
                    id="overlay-note"
                    value={noteDraft}
                    maxLength={600}
                    rows={3}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    className="border-input focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 w-full resize-y rounded-md border bg-transparent px-2.5 py-1.5 text-sm leading-5 outline-none focus-visible:ring-[3px]"
                  />
                </div>
                <p className="text-muted-foreground text-xs">
                  Ligger på {routeLabel(sketch, part.route)}
                  {part.parentId ? `, i ${sketchPart(sketch, part.parentId)?.title ?? "en sektion"}` : ""}.
                </p>
              </section>
            ) : null}

            {facts ? (
              <section aria-label="Passform" className="space-y-2">
                <CompatBadge compatibility={facts.compatibility} className="text-sm" />
                {facts.compatibilityReasons.length ? (
                  <ul className="text-muted-foreground list-disc space-y-0.5 pl-5 text-xs leading-5">
                    {facts.compatibilityReasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                ) : null}
                <p className="text-muted-foreground text-xs">
                  {plural(facts.fileCount, "fil", "filer")}, {plural(facts.dependencies.length, "paket", "paket")}
                  {facts.license ? `, licens ${facts.license}` : ""}
                </p>
              </section>
            ) : null}

            <section aria-labelledby="overlay-effects" className="space-y-2">
              <h3 id="overlay-effects" className="text-sm font-medium">
                  Effekter
              </h3>
                {part?.kind === "section" && <select aria-label="Lägg till effekt" value="" disabled={props.locked}
                  className="bg-background block w-full rounded-md border p-2 text-sm"
                  onChange={(event) => {
                    const id = SKETCH_EFFECT_IDS.find((key) => key === event.target.value);
                    if (id) setEffects((list) => [...(list ?? []), { id, enabled: true, level: null, origin: "added" }]);
                  }}>
                  <option value="">Lägg till effekt…</option>
                  {SKETCH_EFFECT_IDS.filter((id) => SKETCH_EFFECTS[id].scope !== "site" && !effects?.some((e) => e.id === id))
                    .map((id) => <option key={id} value={id}>{SKETCH_EFFECTS[id].label}</option>)}
                </select>}
              {effects === null ? (
                <p className="text-muted-foreground text-xs">Läser koden …</p>
              ) : effects.length === 0 ? (
                <p className="text-muted-foreground text-xs">Inga effekter hittades. Delen står still.</p>
              ) : (
                <ul className="space-y-2">
                  {effects.map((effect) => (
                    <li key={effect.id} className="flex items-start gap-3">
                      <Switch
                        id={`overlay-fx-${effect.id}`}
                        checked={effect.enabled}
                        onCheckedChange={(enabled) =>
                          setEffects((list) => (list ?? []).map((e) => (e.id === effect.id ? { ...e, enabled } : e)))
                        }
                        className="mt-0.5"
                      />
                      <label htmlFor={`overlay-fx-${effect.id}`} className="min-w-0 cursor-pointer">
                        <span className="block text-sm">{SKETCH_EFFECTS[effect.id].label}</span>
                        <span className="text-muted-foreground block text-xs leading-5">
                          {SKETCH_EFFECTS[effect.id].about}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="overlay-model" className="space-y-4">
              <div>
                <h3 id="overlay-model" className="text-sm font-medium">
                  Modellera
                </h3>
                <p className="text-muted-foreground text-xs leading-5">
                  Färger och hörn som skiljer sig från sajten sparas på delen. Läge och rörelse gäller bara visningen.
                </p>
              </div>
              <div className="space-y-3">
                <Segmented
                  label="Ljust eller mörkt"
                  value={dark ? "dark" : "light"}
                  options={["light", "dark"] as const}
                  onChange={(v) => setDark(v === "dark")}
                  render={(v) =>
                    v === "light" ? (
                      <>
                        <Sun className="size-3.5" aria-hidden="true" />
                        Ljust
                      </>
                    ) : (
                      <>
                        <Moon className="size-3.5" aria-hidden="true" />
                        Mörkt
                      </>
                    )
                  }
                />
                <div className="flex items-center gap-5 text-sm">
                  <label className="flex cursor-pointer items-center gap-2">
                    <Switch checked={motion} onCheckedChange={setMotion} />
                    Rörelse
                  </label>
                  {!props.localPreview && <label className="flex cursor-pointer items-center gap-2">
                    <Switch checked={parallax} onCheckedChange={setParallax} />
                    Parallax
                  </label>}
                </div>
              </div>
              <ColorField id="overlay-primary" label="Huvudfärg" value={primary} onCommit={setPrimary} />
              <ColorField id="overlay-accent" label="Accentfärg" value={accent} onCommit={setAccent} />
              <div className="space-y-1.5">
                <FieldLabel>Hörn</FieldLabel>
                <Segmented
                  label="Rundade hörn"
                  value={radius}
                  options={SKETCH_RADII}
                  onChange={(r) => setRadius(r === radius ? null : r)}
                  render={(r) => (
                    <span className="flex flex-col items-center gap-1 py-0.5">
                      <RadiusGlyph radius={r} className="size-3.5" />
                      {RADIUS_LABEL[r]}
                    </span>
                  )}
                />
              </div>
            </section>

            {proposal ? (
              <section aria-labelledby="overlay-place" className="space-y-3">
                <h3 id="overlay-place" className="text-sm font-medium">
                  Placering
                </h3>
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="overlay-kind">Slag</FieldLabel>
                  <select
                    id="overlay-kind"
                    value={kind}
                    onChange={(e) => {
                      setKindChoice(e.target.value as SketchPartKind);
                      setParentChoice(undefined);
                      setAfterChoice(null);
                    }}
                    className={selectClass}
                  >
                    {PROPOSAL_PART_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {SKETCH_PART_KIND_LABEL[k]}
                        {k === suggestedKind ? " (föreslaget)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="overlay-route">Sida</FieldLabel>
                  <select
                    id="overlay-route"
                    value={choice.route}
                    onChange={(e) => {
                      setRouteChoice(e.target.value);
                      setParentChoice(undefined);
                      setAfterChoice(null);
                    }}
                    className={selectClass}
                  >
                    {where.pages
                      ? sketch.routes.map((r) => (
                          <option key={r.path} value={r.path}>
                            {r.title} ({r.path})
                          </option>
                        ))
                      : null}
                    {where.site ? <option value={SKETCH_SITE_ROUTE}>Hela sajten</option> : null}
                  </select>
                </div>
                {kind === "section" ? (
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="overlay-after">Plats bland sektionerna</FieldLabel>
                    <select
                      id="overlay-after"
                      value={choice.after}
                      onChange={(e) => setAfterChoice(e.target.value)}
                      className={selectClass}
                    >
                      <option value="start">Först</option>
                      {choiceSections.map((s, i) => (
                        <option key={s.id} value={s.id}>
                          Efter {i + 1}. {s.title}
                        </option>
                      ))}
                      <option value="end">Sist</option>
                    </select>
                  </div>
                ) : choice.route !== SKETCH_SITE_ROUTE && (kindNeedsSection(kind) || kindMayBeSiteWide(kind)) ? (
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="overlay-parent">I sektionen</FieldLabel>
                    <select
                      id="overlay-parent"
                      value={choice.parentId ?? ""}
                      onChange={(e) => setParentChoice(e.target.value || null)}
                      className={selectClass}
                    >
                      {choiceSections.map((s, i) => (
                        <option key={s.id} value={s.id}>
                          {i + 1}. {s.title}
                        </option>
                      ))}
                      <option value={NEW_SECTION}>En ny sektion för den här delen</option>
                      {mayStandOutsideSections(kind) ? <option value="">På sidan, utanför sektionerna</option> : null}
                    </select>
                    {choice.parentId === NEW_SECTION ? (
                      <p className="text-muted-foreground text-xs leading-5">
                        Sektionen läggs sist på sidan och får samma namn som delen. Du kan byta namn och flytta den efteråt.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : null}
          </div>

          <div className="border-border/70 bg-card space-y-2 border-t px-5 py-3">
            <OpRefusal error={error} onJump={props.onJump} />
            {props.locked ? <p className="text-muted-foreground text-xs leading-5">{SKETCH_LOCKED_TEXT}</p> : null}
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" onClick={props.onClose} className="dark:hover:bg-foreground/[0.07]">
                Avbryt
              </Button>
              <Button type="button" className="ml-auto gap-1.5" onClick={submit} disabled={props.locked || (Boolean(proposal) && !facts?.exists)}>
                {part ? <Save aria-hidden="true" /> : <Plus aria-hidden="true" />}
                {part ? "Spara ändringar" : "Lägg in på skissen"}
              </Button>
            </div>
          </div>
        </aside>
      </div>
    </>
  );
}

const selectClass =
  "border-input focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 h-8 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus-visible:ring-[3px]";
