"use client";

/**
 * Effektbrytaren i skisskvittot (L4 PR H2). Slår av eller på en effekt på en
 * del genom `POST …/site-effects` (#2245): en radändring i
 * `lib/site-effects.ts` som sparas som en ny mindre version, utan modellanrop
 * och utan krediter. Byggmotorn och chattens ström får ingenting.
 *
 * Kvittot visar läget vid bygget. Brytaren läser därför effektens läge ur den
 * version som visas, och efter ett byte väljer byggaren den nya versionen
 * genom samma händelse som andra snabbändringar
 * (`dispatchQuickEditAppliedEvent` → `handleFilesSaved`), så förhandsvisningen
 * patchas eller startas om på samma sätt.
 */

import { useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { dispatchQuickEditAppliedEvent } from "@/lib/builder/quick-edit-applied-event";
import { parseSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { SKETCH_EFFECTS, type SketchEffectId } from "@/lib/alina-library/sketch/model";
import type { SketchBuildReceiptV1, SketchReceiptEffect } from "@/lib/gen/verify/sketch-receipt";

type SiteEffectsRead =
  | { ok: true; filesRevision: string | null; entries: { part: string; effect: string; enabled: boolean }[] }
  | { ok: false; reason: "no_file" | "unreadable" };

/** One read per shown version, shared by the card's switches. */
const reads = new Map<string, Promise<SiteEffectsRead>>();

async function fetchSiteEffects(chatId: string, versionId: string): Promise<SiteEffectsRead> {
  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/files?versionId=${encodeURIComponent(versionId)}`, { cache: "no-store" });
    const data = (await response.json().catch(() => null)) as {
      files?: { name?: unknown; content?: unknown }[];
      filesRevision?: unknown;
    } | null;
    if (!response.ok || !Array.isArray(data?.files)) return { ok: false, reason: "unreadable" };
    const file = data.files.find((entry) => typeof entry?.name === "string" && entry.name.replace(/^\.?\/+/, "") === SITE_EFFECTS_PATH);
    const shape = typeof file?.content === "string" ? parseSiteEffectsModule(file.content) : null;
    if (!shape) return { ok: false, reason: "no_file" };
    return {
      ok: true,
      filesRevision: typeof data.filesRevision === "string" ? data.filesRevision : null,
      entries: shape.entries.map(({ part, effect, enabled }) => ({ part, effect, enabled })),
    };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}

function readSiteEffects(chatId: string, versionId: string, fresh = false): Promise<SiteEffectsRead> {
  const key = `${chatId}:${versionId}`;
  const cached = fresh ? undefined : reads.get(key);
  if (cached) return cached;
  const pending = fetchSiteEffects(chatId, versionId).then((read) => {
    // A failed read is not kept: the next switch or remount asks again.
    if (!read.ok && read.reason === "unreadable") reads.delete(key);
    return read;
  });
  reads.set(key, pending);
  return pending;
}

/** @internal */
export function resetSiteEffectReadsForTests(): void {
  reads.clear();
}

type SwitchResponse = {
  ok?: boolean;
  reason?: string;
  versionId?: string;
  previewUrl?: string | null;
  previewSessionId?: string | null;
  lifecycleToken?: string | null;
  previewMode?: string | null;
  previewError?: unknown;
};

const FAILURE_TEXT: Record<string, string> = {
  site_effects_missing: "Den här versionen saknar sajtens effektfil. Be om ändringen i chatten.",
  site_effects_unrecognized: "Sajtens effektfil har ändrats för hand. Be om ändringen i chatten i stället.",
  site_effect_not_found: "Effekten finns inte längre i den här versionen. Be om ändringen i chatten.",
  integrations_base: "Effekter ändras i designläget. Den här versionen är i integrationsläget.",
  stale_base_version: "Sajten har ändrats sedan kvittot visades. Välj den senaste versionen och försök igen.",
  stale_base_revision: "Sajten har ändrats sedan kvittot visades. Försök igen.",
  base_busy: "Versionen kontrolleras just nu. Försök igen om en stund.",
  lease_unavailable: "Versionen kontrolleras just nu. Försök igen om en stund.",
  generation_in_progress: "Ett bygge pågår. Försök igen när det är klart.",
};
const FAILURE_FALLBACK = "Effekten kunde inte ändras. Försök igen.";
const UNREADABLE_TEXT = "Kunde inte läsa sajtens effekter just nu. Försök igen.";
const UNCERTAIN_TEXT = "Kunde inte bekräfta att ändringen sparades. Se versionshistoriken innan du försöker igen.";
const SAVED_TEXT = "Sparad som ny version. Den publicerade sajten ändras när du publicerar igen.";

type Props = {
  chatId: string;
  /** The version the builder shows: the chat's newest. */
  versionId: string;
  effect: SketchReceiptEffect;
  /** The part's title in the receipt, for the switch's name. */
  partTitle: string;
  /** A build or the version's check runs: the switch waits. */
  disabled?: boolean;
};

export function SketchEffectSwitch({ chatId, versionId, effect, partTitle, disabled = false }: Props) {
  const [enabled, setEnabled] = useState(effect.enabled);
  const [available, setAvailable] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);

  // The receipt is the build's state; the shown version may differ (an earlier switch).
  useEffect(() => {
    let live = true;
    void readSiteEffects(chatId, versionId).then((read) => {
      if (!live) return;
      if (!read.ok) {
        setAvailable(read.reason !== "no_file");
        return;
      }
      const entry = read.entries.find((candidate) => candidate.part === effect.part && candidate.effect === effect.effect);
      setAvailable(Boolean(entry));
      if (entry) setEnabled(entry.enabled);
    });
    return () => {
      live = false;
    };
  }, [chatId, versionId, effect.part, effect.effect]);

  const label = `${SKETCH_EFFECTS[effect.effect as SketchEffectId]?.label ?? "Effekt"} på ${partTitle}`;

  if (!available) {
    return <span className="text-muted-foreground text-[10px]">Ändras i chatten</span>;
  }

  const toggle = async (next: boolean) => {
    if (busy || disabled) return;
    setBusy(true);
    setMessage(null);
    try {
      const read = await readSiteEffects(chatId, versionId, true);
      if (!read.ok) {
        if (read.reason === "no_file") setAvailable(false);
        setMessage({ tone: "error", text: read.reason === "no_file" ? FAILURE_TEXT.site_effects_missing : UNREADABLE_TEXT });
        return;
      }
      let response: Response;
      try {
        response = await fetch(`${engineChatBaseUrl(chatId)}/site-effects`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseVersionId: versionId,
            baseFilesRevision: read.filesRevision,
            engineLatestKnownVersionId: versionId,
            change: { kind: "effect", part: effect.part, effect: effect.effect, enabled: next },
          }),
        });
      } catch {
        reads.delete(`${chatId}:${versionId}`);
        setMessage({ tone: "error", text: UNCERTAIN_TEXT });
        return;
      }
      const data = (await response.json().catch(() => null)) as SwitchResponse | null;
      if (!response.ok || data?.ok !== true) {
        reads.delete(`${chatId}:${versionId}`);
        const reason = typeof data?.reason === "string" ? data.reason : "";
        if (reason === "site_effects_missing" || reason === "site_effects_unrecognized" || reason === "site_effect_not_found") {
          setAvailable(false);
        }
        setMessage({ tone: "error", text: (response.status >= 500 && !reason ? UNCERTAIN_TEXT : FAILURE_TEXT[reason]) ?? FAILURE_FALLBACK });
        return;
      }
      setEnabled(next);
      if (data.reason === "no_change" || typeof data.versionId !== "string" || data.versionId === versionId) return;
      setMessage({ tone: "info", text: SAVED_TEXT });
      // Same handoff as every other quick edit: the builder selects the new
      // minor version, refreshes the list and threads the patched preview.
      dispatchQuickEditAppliedEvent({
        chatId,
        versionId: data.versionId,
        previewUrl: data.previewUrl ?? null,
        previewSessionId: data.previewSessionId ?? null,
        lifecycleToken: data.lifecycleToken ?? null,
        previewMode: data.previewMode ?? null,
        ...(typeof data.previewError === "string" && data.previewError.trim() ? { previewError: data.previewError } : {}),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="flex max-w-[14rem] flex-col items-end gap-0.5" data-testid="sketch-effect-switch">
      <span className="flex items-center gap-1.5">
        {busy ? <Loader2 className="text-muted-foreground h-3 w-3 animate-spin" aria-hidden="true" /> : null}
        <span className="text-muted-foreground text-[10px]" aria-hidden="true">{enabled ? "På" : "Av"}</span>
        <Switch
          size="sm"
          checked={enabled}
          disabled={disabled || busy}
          aria-label={label}
          aria-busy={busy || undefined}
          title={disabled ? "Kan ändras när bygget och kontrollen är klara" : undefined}
          onCheckedChange={(next) => void toggle(next)}
        />
      </span>
      {message ? (
        <span role={message.tone === "error" ? "alert" : "status"}
          className={message.tone === "error" ? "text-right text-[10px] text-amber-300" : "text-muted-foreground text-right text-[10px]"}>
          {message.text}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The card's `renderEffectControl` for the newest build's receipt while the
 * builder shows the chat's newest version. Callers decide when that holds.
 */
export function sketchEffectControl(params: {
  chatId: string;
  versionId: string;
  receipt: SketchBuildReceiptV1;
  disabled: boolean;
}): (effect: SketchReceiptEffect) => ReactNode {
  const titles = new Map(params.receipt.parts.map((part) => [part.id, part.title]));
  return function renderSketchEffectSwitch(effect) {
    return (
      <SketchEffectSwitch chatId={params.chatId} versionId={params.versionId} effect={effect}
        partTitle={titles.get(effect.part) ?? "delen"} disabled={params.disabled} />
    );
  };
}
