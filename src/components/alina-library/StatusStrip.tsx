"use client";

import { Maximize2, Minimize2, MessageSquarePlus, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { LibraryLane } from "@/lib/alina-library/contract";
import { LIBRARY_LANES } from "@/lib/alina-library/contract";
import { cn } from "@/lib/utils";
import { LANE_HINT, LANE_LABEL, plural } from "./lab-text";
import type { LibraryStatusState } from "./use-library-status";

export type LabTab = "chat" | "sketch" | "proposals";

function LibraryHealth({ status }: { status: LibraryStatusState }) {
  let tone: "ok" | "warn" | "bad" | "wait" = "wait";
  let text = "Kollar biblioteket …";
  let detail: string | null = null;
  if (!status.loading) {
    if (status.error) {
      tone = "bad";
      text = "Kunde inte läsa bibliotekets läge";
      detail = status.error;
    } else if (status.status && !status.status.configured) {
      tone = "warn";
      text = "Biblioteket är inte inställt";
      detail = status.status.problem;
    } else if (status.status && !status.status.reachable) {
      tone = "bad";
      text = "Biblioteket svarar inte";
      detail = status.status.problem;
    } else if (status.status) {
      tone = "ok";
      text = "Biblioteket svarar";
    }
  }
  const s = status.status;
  return (
    <div className="flex min-w-0 items-center gap-3 text-xs" aria-live="polite">
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className={cn(
            "size-2 shrink-0 rounded-full",
            tone === "ok" && "bg-brand-teal shadow-[0_0_0_3px_hsl(var(--brand-teal)/0.18)]",
            tone === "warn" && "bg-brand-amber",
            tone === "bad" && "bg-brand-warm",
            tone === "wait" && "bg-muted-foreground/50 animate-pulse motion-reduce:animate-none",
          )}
        />
        <span className="text-foreground/90 shrink-0 font-medium">{text}</span>
        {detail ? (
          <span className="text-muted-foreground truncate" title={detail}>
            {detail}
          </span>
        ) : null}
      </span>
      {tone === "ok" && s ? (
        <>
          <span className="bg-border h-3.5 w-px shrink-0" aria-hidden="true" />
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="text-muted-foreground shrink-0 cursor-default rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                {plural(s.tools.length, "verktyg", "verktyg")}
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-80">
              {s.tools.map((t) => t.title ?? t.name).join(", ")}
            </TooltipContent>
          </Tooltip>
          {s.serverVersion ? (
            <span className="text-muted-foreground hidden shrink-0 @2xl:inline">version {s.serverVersion}</span>
          ) : null}
        </>
      ) : null}
      {tone === "bad" || tone === "warn" ? (
        <Button type="button" variant="ghost" size="xs" onClick={status.refresh} className="shrink-0 gap-1 dark:hover:bg-foreground/[0.07]">
          <RotateCw aria-hidden="true" />
          Försök igen
        </Button>
      ) : null}
    </div>
  );
}

export function StatusStrip({
  status,
  lane,
  onLane,
  traceOn,
  onTrace,
  onOpenTrace,
  canReset,
  onNewConversation,
  wide,
  onWide,
  tab,
  onTab,
  proposalCount,
}: {
  status: LibraryStatusState;
  lane: LibraryLane;
  onLane(lane: LibraryLane): void;
  traceOn: boolean;
  onTrace(on: boolean): void;
  onOpenTrace(): void;
  canReset: boolean;
  onNewConversation(): void;
  wide: boolean;
  onWide(wide: boolean): void;
  tab: LabTab;
  onTab(tab: LabTab): void;
  proposalCount: number;
}) {
  const tabs: [LabTab, string][] = [
    ["chat", "Samtal"],
    ["sketch", "Skiss"],
    ["proposals", proposalCount ? `Förslag ${proposalCount}` : "Förslag"],
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3">
      <LibraryHealth status={status} />
      <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="group" aria-label="Visa" className="bg-foreground/[0.05] flex rounded-lg p-0.5 @6xl:hidden">
          {tabs.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={tab === value}
              onClick={() => onTab(value)}
              className={cn(
                "focus-visible:ring-ring rounded-md px-2.5 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none",
                value === "chat" && "@3xl:hidden",
                tab === value ? "bg-background text-foreground ring-border shadow-xs ring-1" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground text-xs" id="lab-lane-label">
            Nivå
          </span>
          <div role="group" aria-labelledby="lab-lane-label" className="bg-foreground/[0.05] flex rounded-lg p-0.5">
            {LIBRARY_LANES.map((value) => (
              <Tooltip key={value}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={lane === value}
                    onClick={() => onLane(value)}
                    className={cn(
                      "focus-visible:ring-ring rounded-md px-2.5 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none",
                      lane === value
                        ? "bg-background text-foreground ring-border shadow-xs ring-1"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {LANE_LABEL[value]}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{LANE_HINT[value]}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="lab-trace" checked={traceOn} onCheckedChange={onTrace} />
          <label htmlFor="lab-trace" className="cursor-pointer text-xs">
            Visa vad som hände
          </label>
          {traceOn ? (
            <Button type="button" variant="link" size="xs" onClick={onOpenTrace} className="h-auto px-0 text-xs">
              Öppna
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onNewConversation}
            disabled={!canReset}
            className="gap-1.5"
          >
            <MessageSquarePlus aria-hidden="true" />
            Nytt samtal
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={wide ? "Lämna helskärm" : "Helskärm"}
                aria-pressed={wide}
                onClick={() => onWide(!wide)}
                className="dark:hover:bg-foreground/[0.07]"
              >
                {wide ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{wide ? "Lämna helskärm" : "Helskärm: alla tre kolumner sida vid sida"}</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
