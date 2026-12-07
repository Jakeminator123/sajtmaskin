"use client";

/**
 * Förslagsytan: två till fyra stora kort med förhandsvisning som kunden väljer
 * mellan. Samma yta används av Sajtagentens `propose_components` och av
 * plusknappen, så ett val ger samma order oavsett ingång.
 *
 * Kunden kan göra fyra saker här:
 * - **anpassa** blocket med egna ord ("tre staplar i blått, gult och vitt"),
 * - **välja plats**: sida, läge i listan eller peka i förhandsvisningen,
 * - **be om andra förslag** med en kort beskrivning, eller **avstå**,
 * - **välja** ett alternativ, vilket är det enda som blir en byggorder.
 *
 * Ytan hämtar inget och skickar inget själv. Att öppna, anpassa, peka eller
 * avstå ändrar ingenting i projektet.
 *
 * I byggkuben är ytan en egen sida över sidan som står fram (`cube-sheet.tsx`,
 * H29), med «Visa större» till dialogen. Annars är den en dialog.
 */
import { useState } from "react";
import { flushSync } from "react-dom";
import { BadgeCheck, Layers, LayoutTemplate, Minimize2, MousePointerClick } from "lucide-react";
import { CubeSheet, useCubeSheetHost } from "@/components/builder/cube/cube-sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { usePreviewPageNavigator } from "@/components/builder/preview-panel/pages/preview-page-navigator";
import {
  componentPlacementFromPick,
  usePreviewPlacementPicker,
} from "@/components/builder/preview-panel/composer/preview-placement-picker";
import { BlockPreview } from "@/components/registry/BlockPreview";
import {
  COMPONENT_CUSTOMIZATION_MAX_CHARS,
  describeComponentPlacement,
  effectiveInstallMode,
  normalizeComponentCustomization,
  type ComponentPlacement,
  type ComponentProposal,
  type ComponentProposalAdjustments,
  type ComponentProposalItem,
} from "@/lib/openclaw/component-proposal";
import { cn } from "@/lib/utils";

export const INSTALL_MODE_LABELS = {
  verified: "Verifierad installation",
  reference: "Förlaga som byggs om",
} as const satisfies Record<ComponentProposalItem["installMode"], string>;

const INSTALL_MODE_HINTS = {
  verified: "Sajtmaskins eget block. Motorn lägger in exakt de här filerna och fyller dem med dina uppgifter.",
  reference: "Blocket används som förlaga. Motorn bygger om det med din sajts typografi, färger och innehåll.",
} as const satisfies Record<ComponentProposalItem["installMode"], string>;

const REFINE_MAX_CHARS = 240;
const AUTO_PLACEMENT = "auto";

function registryLabel(id: string): string {
  return id.slice(0, id.indexOf("/"));
}

export function proposalHeading(proposal: Pick<ComponentProposal, "section">): string {
  return proposal.section === "Annat" ? "Välj block" : `Välj block för ${proposal.section.toLowerCase()}`;
}

function placementKey(placement: ComponentPlacement | undefined): string {
  if (!placement) return AUTO_PLACEMENT;
  return placement.anchor ? `${placement.mode}:${placement.anchor}` : placement.mode;
}

function withoutAnchor(placement: ComponentPlacement | undefined): ComponentPlacement | undefined {
  return placement?.anchor ? { mode: placement.mode } : placement;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Platserna kunden kan välja i listan: alltid automatiskt, överst och längst
 * ner, plus de sektioner ytan känner till (agentens förslag och det kunden
 * pekat ut i förhandsvisningen). När förslaget gäller en bestämd sorts sektion
 * går den också alltid att ersätta, även utan utpekat sektionsnamn.
 */
export function componentPlacementOptions(
  proposed: ComponentPlacement | undefined,
  selected: ComponentPlacement | undefined,
  sectionKnown = false,
): Array<{ key: string; label: string; placement: ComponentPlacement | undefined }> {
  const anchors = [...new Set([proposed?.anchor, selected?.anchor].filter((anchor): anchor is string => Boolean(anchor)))];
  const placements: Array<ComponentPlacement | undefined> = [
    undefined,
    { mode: "top" },
    ...anchors.flatMap((anchor): ComponentPlacement[] => [{ mode: "after", anchor }, { mode: "replace", anchor }]),
    { mode: "bottom" },
    ...(sectionKnown ? [{ mode: "replace" } satisfies ComponentPlacement] : []),
    ...[proposed, selected].filter((placement) => placement && !placement.anchor &&
      (placement.mode === "after" || placement.mode === "replace")),
  ];
  const seen = new Set<string>();
  return placements.flatMap((placement) => {
    const key = placementKey(placement);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ key, label: capitalized(describeComponentPlacement(placement)), placement }];
  });
}

export interface ComponentProposalSurfaceProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  proposal: ComponentProposal;
  /** Sidor blocket kan läggas på. Minst en. */
  routes: readonly string[];
  route: string;
  onRouteChange: (route: string) => void;
  busy?: boolean;
  /** Id för alternativet som håller på att skickas. */
  pendingItemId?: string | null;
  error?: string | null;
  /** Kundens val, med platsen och anpassningen som stod i ytan vid klicket. Sidan är `route`. */
  onAccept: (item: ComponentProposalItem, adjustments: ComponentProposalAdjustments) => void;
  onDecline: () => void;
  /** Be om andra förslag med kundens beskrivning. Utelämnad = ingen sådan rad. */
  onRefine?: (description: string) => void;
}

export function ComponentProposalSurface(props: ComponentProposalSurfaceProps) {
  // Anpassning och plats hör till ett bestämt förslag: ett nytt förslag börjar om.
  return <ProposalSurface key={props.proposal.proposalId} {...props} />;
}

function ProposalSurface({
  open, onOpenChange, proposal, routes, route, onRouteChange,
  busy = false, pendingItemId = null, error = null, onAccept, onDecline, onRefine,
}: ComponentProposalSurfaceProps) {
  const picker = usePreviewPlacementPicker();
  const navigator = usePreviewPageNavigator();
  const sheetHost = useCubeSheetHost();
  const [expanded, setExpanded] = useState(false);
  const [customization, setCustomization] = useState(proposal.customization ?? "");
  const [placement, setPlacement] = useState<ComponentPlacement | undefined>(proposal.placement);
  const [picking, setPicking] = useState(false);
  const [refine, setRefine] = useState("");
  // Sidan förslagets placering gäller: den som stod när ytan öppnades.
  const [proposedRoute] = useState(route);

  const many = proposal.items.length > 1;
  const adjustments: ComponentProposalAdjustments = {
    placement,
    customization: normalizeComponentCustomization(customization),
  };
  // Ett sektionsnamn hör till sidan det kom ifrån. På en annan sida erbjuds
  // bara lägena, inte den första sidans sektioner.
  const proposedHere = route === proposedRoute ? proposal.placement : withoutAnchor(proposal.placement);
  const options = componentPlacementOptions(proposedHere, placement, proposal.section !== "Annat");

  const changeRoute = (next: string) => {
    if (next === route) return;
    // Läget ("i stället för", "efter") följer med till den nya sidan, men
    // sektionsnamnet gör det inte: det pekades ut på en annan sida.
    setPlacement(withoutAnchor(placement));
    onRouteChange(next);
  };
  const hasVerified = proposal.items.some((item) => item.installMode === "verified");
  const adjusted = proposal.items.some((item) =>
    item.installMode === "verified" && effectiveInstallMode(item, proposal, adjustments) === "reference");
  // An exact installation keeps the site's existing content and does not read the customization.
  const exactOffered = proposal.items.some((item) => effectiveInstallMode(item, proposal, adjustments) === "verified");

  const pickInPreview = async () => {
    if (!picker || busy || picking) return;
    // Förhandsvisningen ska visa sidan blocket gäller innan kunden pekar.
    if (navigator && navigator.activeRoute !== route) navigator.navigate(route);
    // Synkron stängning: dialogen får inte ligga över förhandsvisningen när
    // placeringsläget börjar lyssna efter klick.
    flushSync(() => setPicking(true));
    try {
      const picked = componentPlacementFromPick(await picker({ title: proposalHeading(proposal) }));
      if (picked) setPlacement(picked);
    } finally {
      setPicking(false);
    }
  };

  const submitRefine = () => {
    const description = refine.replace(/\s+/g, " ").trim();
    if (!onRefine || busy || description.length < 3) return;
    onRefine(description.slice(0, REFINE_MAX_CHARS));
  };

  const visible = open && !picking;
  const heading = proposalHeading(proposal);
  const intro = `${proposal.need} Inget ändras förrän du väljer.`;

  // Kolumnerna följer ytans egen bredd (`@container`), inte skärmens: samma
  // innehåll står i en smal kubsida och i en bred dialog.
  const controls = (
    <>
        <div className="grid shrink-0 gap-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="proposal-customization" className="text-sm font-medium">Anpassa blocket</label>
            <Textarea
              id="proposal-customization"
              value={customization}
              onChange={(event) => setCustomization(event.target.value)}
              maxLength={COMPONENT_CUSTOMIZATION_MAX_CHARS}
              disabled={busy}
              rows={2}
              placeholder="T.ex. tre staplar i blått, gult och vitt"
              className="min-h-14 resize-none"
            />
            <p className="text-muted-foreground text-xs">
              {exactOffered
                ? "Exakt installation använder sajtens befintliga innehåll; skriv om texten för att få blocket ombyggt efter dina ord."
                : "Skriv antal, färger och texter med egna ord. Det följer med blocket du väljer."}
            </p>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-sm font-medium">Var ska det hamna?</span>
            <div className="flex flex-wrap items-center gap-2">
              {routes.length > 1 ? (
                <label className="flex items-center gap-2 text-sm">
                  Sida
                  <select
                    className="border-input bg-background rounded-md border px-2 py-1 text-sm"
                    value={route}
                    disabled={busy}
                    onChange={(event) => {
                      const next = routes.find((option) => option === event.target.value);
                      if (next) changeRoute(next);
                    }}
                  >
                    {routes.map((option) => <option key={option} value={option}>{option}</option>)}
                  </select>
                </label>
              ) : (
                <span className="text-muted-foreground text-sm">Sida {route}</span>
              )}
              <label className="flex min-w-0 items-center gap-2 text-sm">
                Plats
                <select
                  className="border-input bg-background max-w-56 min-w-0 rounded-md border px-2 py-1 text-sm"
                  value={placementKey(placement)}
                  disabled={busy}
                  onChange={(event) => {
                    const next = options.find((option) => option.key === event.target.value);
                    if (next) setPlacement(next.placement);
                  }}
                >
                  {options.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                </select>
              </label>
              {picker ? (
                <Button type="button" size="sm" variant="outline" className="max-sm:h-11" disabled={busy} onClick={() => void pickInPreview()}>
                  <MousePointerClick className="size-3.5" aria-hidden />
                  Peka på sajten
                </Button>
              ) : null}
            </div>
            <p className="text-muted-foreground text-xs">
              Sida {route}: blocket hamnar {describeComponentPlacement(placement)}.
              {picker ? " Peka på sajten stänger rutan tills du har klickat i förhandsvisningen." : ""}
            </p>
          </div>
        </div>

        {hasVerified && adjusted ? (
          <p role="status" className="text-muted-foreground shrink-0 text-xs">
            Med den här anpassningen eller platsen byggs också Sajtmaskins egna block om som förlaga.
            En exakt installation finns bara för platsen ”I stället för den befintliga sektionen”.
          </p>
        ) : null}

        <ul className={cn("grid list-none gap-4 p-0", many && "@2xl:grid-cols-2")}>
          {proposal.items.map((item) => {
            const mode = effectiveInstallMode(item, proposal, adjustments);
            const verified = mode === "verified";
            return (
              <li
                key={item.id}
                className="border-border bg-card text-card-foreground flex min-w-0 flex-col overflow-hidden rounded-xl border"
              >
                <div className="bg-muted relative aspect-[16/10] w-full overflow-hidden border-b">
                  <BlockPreview
                    preview={item.preview}
                    size="card"
                    label={item.title}
                    hints={{ name: item.id, title: item.title, category: item.category, section: proposal.section }}
                  />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 text-base leading-tight font-semibold wrap-break-word">{item.title}</h3>
                    <Badge variant={verified ? "default" : "secondary"} className="gap-1" title={INSTALL_MODE_HINTS[mode]}>
                      {verified ? <BadgeCheck className="size-3" aria-hidden /> : <Layers className="size-3" aria-hidden />}
                      {INSTALL_MODE_LABELS[mode]}
                    </Badge>
                  </div>
                  {item.reason ? <p className="text-sm">{item.reason}</p> : null}
                  {item.description ? (
                    <p className="text-muted-foreground line-clamp-3 text-sm">{item.description}</p>
                  ) : null}
                  <p className="text-muted-foreground text-xs">{INSTALL_MODE_HINTS[mode]}</p>
                  <div className="mt-auto flex items-center justify-between gap-2 pt-2">
                    <span className="text-muted-foreground truncate text-xs">{registryLabel(item.id)}</span>
                    <Button type="button" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => onAccept(item, adjustments)}>
                      {pendingItemId === item.id ? "Skickar…" : "Lägg in det här"}
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>

        {error ? <p role="alert" className="text-destructive shrink-0 text-sm">{error}</p> : null}
    </>
  );

  const footer = (
    <>
          {onRefine ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                submitRefine();
              }}
            >
              <label htmlFor="proposal-refine" className="text-sm font-medium">Inte rätt?</label>
              <Input
                id="proposal-refine"
                value={refine}
                onChange={(event) => setRefine(event.target.value)}
                maxLength={REFINE_MAX_CHARS}
                disabled={busy}
                placeholder="Beskriv vad som ska vara annorlunda"
                className="h-8 min-w-40 flex-1 max-sm:h-11"
              />
              <Button type="submit" size="sm" variant="outline" className="max-sm:h-11" disabled={busy || refine.trim().length < 3}>
                Visa andra förslag
              </Button>
            </form>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-muted-foreground text-xs">
              Ett val skickas som en beställning till byggmotorn och ger en ny version som går att ångra.
            </p>
            <Button type="button" variant="outline" className="max-sm:h-11" disabled={busy} onClick={onDecline}>
              {many ? "Inget av dem" : "Avstå"}
            </Button>
          </div>
    </>
  );

  // I byggkuben är ytan en egen sida som vrids fram (H29). «Visa större»
  // öppnar samma innehåll som dialog; att stänga dialogen börjar om i kuben.
  if (sheetHost && !expanded) {
    return visible ? (
      <CubeSheet
        title={heading}
        subtitle={intro}
        icon={<LayoutTemplate />}
        onClose={() => onOpenChange(false)}
        onExpand={() => setExpanded(true)}
      >
        <div className="flex flex-col gap-4 p-3">
          {controls}
          <div className="border-border/60 flex flex-col gap-3 border-t pt-3">{footer}</div>
        </div>
      </CubeSheet>
    ) : null;
  }

  return (
    <Dialog
      open={visible}
      onOpenChange={(next) => {
        if (!next) setExpanded(false);
        onOpenChange(next);
      }}
    >
      <DialogContent className="@container flex max-h-[92dvh] w-[min(96vw,72rem)] max-w-none flex-col gap-4 overflow-hidden sm:max-w-none">
        <DialogHeader className="shrink-0 text-left">
          <DialogTitle>{heading}</DialogTitle>
          <DialogDescription>{intro}</DialogDescription>
          {sheetHost ? (
            <Button type="button" size="sm" variant="ghost" className="-ml-2 w-fit max-sm:h-11" onClick={() => setExpanded(false)}>
              <Minimize2 className="size-3.5" aria-hidden />
              Visa i kuben
            </Button>
          ) : null}
        </DialogHeader>

        {/* En rullning för allt mellan rubrik och fot: på mobil fick korten
            annars bara den höjd som blev över. */}
        <div className="-mr-2 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-2">{controls}</div>

        <DialogFooter className="shrink-0 flex-col items-stretch gap-3 sm:flex-col sm:justify-start">
          {footer}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
