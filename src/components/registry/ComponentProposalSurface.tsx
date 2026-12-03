"use client";

/**
 * Förslagsytan: två till fyra stora kort med förhandsvisning som kunden väljer
 * mellan. Samma yta används av Sajtagentens `propose_components` och av
 * plusknappen, så ett val ger samma order oavsett ingång.
 *
 * Ren presentation. Ytan hämtar inget och skickar inget själv; att öppna,
 * bläddra eller avstå ändrar ingenting i projektet.
 */
import { BadgeCheck, Layers } from "lucide-react";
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
import { BlockPreview } from "@/components/registry/BlockPreview";
import {
  describeComponentPlacement,
  type ComponentProposal,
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

function registryLabel(id: string): string {
  return id.slice(0, id.indexOf("/"));
}

export function proposalHeading(proposal: Pick<ComponentProposal, "section">): string {
  return proposal.section === "Annat" ? "Välj block" : `Välj block för ${proposal.section.toLowerCase()}`;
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
  onAccept: (item: ComponentProposalItem) => void;
  onDecline: () => void;
}

export function ComponentProposalSurface({
  open, onOpenChange, proposal, routes, route, onRouteChange,
  busy = false, pendingItemId = null, error = null, onAccept, onDecline,
}: ComponentProposalSurfaceProps) {
  const many = proposal.items.length > 1;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92dvh] w-[min(96vw,72rem)] max-w-none flex-col gap-4 overflow-hidden sm:max-w-none">
        <DialogHeader className="shrink-0 text-left">
          <DialogTitle>{proposalHeading(proposal)}</DialogTitle>
          <DialogDescription>
            {proposal.need} Blocket hamnar {describeComponentPlacement(proposal.placement)}. Inget ändras förrän du väljer.
          </DialogDescription>
          {routes.length > 1 ? (
            <label className="flex w-fit items-center gap-2 pt-1 text-sm">
              Sida
              <select
                className="border-input bg-background rounded-md border px-2 py-1 text-sm"
                value={route}
                disabled={busy}
                onChange={(event) => {
                  const next = routes.find((option) => option === event.target.value);
                  if (next) onRouteChange(next);
                }}
              >
                {routes.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
          ) : (
            <p className="text-muted-foreground pt-1 text-sm">Sida {route}</p>
          )}
        </DialogHeader>

        <ul
          className={cn(
            "grid min-h-0 flex-1 list-none gap-4 overflow-y-auto p-0 pr-1",
            many ? "md:grid-cols-2" : "md:grid-cols-1",
          )}
        >
          {proposal.items.map((item) => {
            const verified = item.installMode === "verified";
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
                    <Badge variant={verified ? "default" : "secondary"} className="gap-1" title={INSTALL_MODE_HINTS[item.installMode]}>
                      {verified ? <BadgeCheck className="size-3" aria-hidden /> : <Layers className="size-3" aria-hidden />}
                      {INSTALL_MODE_LABELS[item.installMode]}
                    </Badge>
                  </div>
                  {item.reason ? <p className="text-sm">{item.reason}</p> : null}
                  {item.description ? (
                    <p className="text-muted-foreground line-clamp-3 text-sm">{item.description}</p>
                  ) : null}
                  <p className="text-muted-foreground text-xs">{INSTALL_MODE_HINTS[item.installMode]}</p>
                  <div className="mt-auto flex items-center justify-between gap-2 pt-2">
                    <span className="text-muted-foreground truncate text-xs">{registryLabel(item.id)}</span>
                    <Button type="button" size="sm" disabled={busy} onClick={() => onAccept(item)}>
                      {pendingItemId === item.id ? "Skickar…" : "Välj det här"}
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>

        {error ? <p role="alert" className="text-destructive shrink-0 text-sm">{error}</p> : null}

        <DialogFooter className="shrink-0 items-center gap-2 sm:justify-between">
          <p className="text-muted-foreground text-xs">
            Ett val skickas som en beställning till byggmotorn och ger en ny version som går att ångra.
          </p>
          <Button type="button" variant="outline" disabled={busy} onClick={onDecline}>
            {many ? "Inget av dem" : "Avstå"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
