"use client";

import { useEffect, useState } from "react";
import { generatedVercelProjectName } from "@/lib/vercel/project-name";
import { usePublicPricing } from "@/lib/credits/use-public-pricing";
import type { PublishNotice } from "@/lib/builder/deploy-readiness-ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Loader2 } from "lucide-react";
import { SeoOptInPanel, type SeoFormValue } from "./SeoOptInPanel";

type DeployNameDialogProps = {
  open: boolean;
  deployName: string;
  deployNameError: string | null;
  isDeploying: boolean;
  isSaving: boolean;
  /**
   * Project id used by the SEO panel to read/seed persisted preferences.
   * Optional — if absent the SEO panel still renders but won't preload
   * a persisted value.
   */
  projectId?: string | null;
  /**
   * Vercel project name when the site is already published. The address then
   * stays the same whatever name is typed here.
   */
  existingHostingName?: string | null;
  /**
   * H02: what visitors will meet on the published site (demo forms, ordered
   * integrations not built, missing keys), from the readiness the builder
   * already polls. A notice with `confirmLabel` must be ticked before
   * Publicera is enabled. Advisory: the owner can always confirm and publish.
   */
  publishNotices?: readonly PublishNotice[];
  /**
   * H02: readiness is missing or its latest poll failed, so the notices above
   * may be absent or stale. The dialog says so in one neutral line and never
   * blocks Publicera because of it.
   */
  publishCheckUnavailable?: boolean;
  onDeployNameChange: (value: string) => void;
  onCancel: () => void;
  /**
   * Called with the form values when the user clicks Publicera.
   *
   * `seo` is the (optional) SEO preferences for this single deploy.
   * It's only set when the user actually interacted with the SEO
   * panel; if they left it untouched, `seo` is `undefined` and the
   * server falls back to persisted `project_data.meta.seo`. This
   * avoids a race where a fast Publicera-click before the panel's
   * persisted-fetch returns would overwrite a saved opt-in with the
   * default (false) state.
   *
   * The deploy handler is responsible for persisting `seo` (when
   * present) before triggering the deploy.
   */
  onConfirm: (payload: { seo?: SeoFormValue }) => void;
};

export function DeployNameDialog({
  open,
  deployName,
  deployNameError,
  isDeploying,
  isSaving,
  projectId,
  existingHostingName,
  publishNotices,
  publishCheckUnavailable,
  onDeployNameChange,
  onCancel,
  onConfirm,
}: DeployNameDialogProps) {
  const disabled = isDeploying || isSaving;

  return (
    <Dialog open={open} onOpenChange={(open) => { if (!open) onCancel(); }}>
      {open ? (
        <DeployNameDialogForm
          deployName={deployName}
          deployNameError={deployNameError}
          disabled={disabled}
          isSaving={isSaving}
          projectId={projectId}
          existingHostingName={existingHostingName}
          publishNotices={publishNotices}
          publishCheckUnavailable={publishCheckUnavailable}
          onDeployNameChange={onDeployNameChange}
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      ) : null}
    </Dialog>
  );
}

/**
 * Same 8-char suffix as the deploy route (`sha256(projectId)`), so the
 * address shown here is the one a first publish creates.
 */
function useProjectAddressSuffix(projectId: string | null): string | null {
  const [suffix, setSuffix] = useState<{ projectId: string; value: string } | null>(null);
  useEffect(() => {
    if (!projectId || typeof crypto === "undefined" || !crypto.subtle) return;
    let cancelled = false;
    void crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(projectId))
      .then((buffer) => {
        if (cancelled) return;
        const hex = Array.from(new Uint8Array(buffer))
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
        setSuffix({ projectId, value: hex.slice(0, 8) });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  return suffix && suffix.projectId === projectId ? suffix.value : null;
}

function DeployNameDialogForm({
  deployName,
  deployNameError,
  disabled,
  isSaving,
  projectId,
  existingHostingName,
  publishNotices = [],
  publishCheckUnavailable = false,
  onDeployNameChange,
  onCancel,
  onConfirm,
}: Pick<
  DeployNameDialogProps,
  | "deployName"
  | "deployNameError"
  | "isSaving"
  | "projectId"
  | "existingHostingName"
  | "publishNotices"
  | "publishCheckUnavailable"
  | "onDeployNameChange"
  | "onCancel"
  | "onConfirm"
> & {
  disabled: boolean;
}) {
  const [seoValue, setSeoValue] = useState<SeoFormValue>({
    optIn: false,
    siteUrl: "",
  });
  const [seoValid, setSeoValid] = useState<boolean>(true);
  // Track whether the user actually interacted with the SEO panel.
  // Stays false during fetch-seed of persisted preferences. Only
  // included in the deploy payload when true.
  const [seoDirty, setSeoDirty] = useState<boolean>(false);
  // Keyed by sentence: a notice that appears while the dialog is open
  // (readiness poll) starts unticked. The form remounts on every open.
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(() => new Set());
  const { pricing } = usePublicPricing();
  const deployCredits = pricing.credits.deployProduction;

  const confirmLabels = Array.from(
    new Set(publishNotices.flatMap((notice) => (notice.confirmLabel ? [notice.confirmLabel] : []))),
  );
  const allConfirmed = confirmLabels.every((label) => confirmed.has(label));
  const canConfirm = !disabled && seoValid && allConfirmed;
  const setLabelConfirmed = (label: string, checked: boolean) =>
    setConfirmed((previous) => {
      const next = new Set(previous);
      if (checked) next.add(label);
      else next.delete(label);
      return next;
    });
  const addressSuffix = useProjectAddressSuffix(existingHostingName ? null : projectId ?? null);
  const existingHost = existingHostingName?.trim() || null;
  const previewHost = existingHost
    ? `${existingHost}.vercel.app`
    : addressSuffix && deployName.trim()
      ? `${generatedVercelProjectName(deployName, addressSuffix)}.vercel.app`
      : null;

  return (
    <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Publicera din sajt</DialogTitle>
        <DialogDescription>
          Namnet används för din publiceringsadress och normaliseras automatiskt.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div className="space-y-2">
          <label htmlFor="deploy-name-input" className="text-sm font-medium">
            Sajtens namn
          </label>
          <Input
            id="deploy-name-input"
            value={deployName}
            onChange={(event) => onDeployNameChange(event.target.value)}
            placeholder="t.ex. palma-livsstil"
            disabled={disabled}
            aria-invalid={deployNameError ? true : undefined}
            aria-describedby={deployNameError ? "deploy-name-error" : undefined}
          />
          {deployNameError && (
            <div id="deploy-name-error" className="text-xs text-red-400">
              {deployNameError}
            </div>
          )}
          {previewHost ? (
            <p className="text-muted-foreground text-xs" data-testid="deploy-address-preview">
              {existingHost ? "Adressen är kvar: " : "Sajten får adressen "}
              <span className="text-foreground font-mono break-all">{previewHost}</span>
              {existingHost ? "" : ". Egen domän kan du koppla efter publiceringen."}
            </p>
          ) : null}
        </div>
        <SeoOptInPanel
          projectId={projectId ?? null}
          value={seoValue}
          onChange={setSeoValue}
          onValidityChange={setSeoValid}
          onDirtyChange={setSeoDirty}
          disabled={disabled}
        />
        {publishCheckUnavailable ? (
          <p
            className="text-muted-foreground rounded-md border border-border px-3 py-2 text-xs"
            data-testid="deploy-publish-check-unavailable"
          >
            Det gick inte att kontrollera vad besökarna möter på sajten just nu. Du kan publicera ändå.
          </p>
        ) : null}
        {publishNotices.length > 0 ? (
          <div
            className="space-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2.5"
            data-testid="deploy-publish-notices"
          >
            <p className="text-foreground text-xs font-medium">Innan du publicerar</p>
            <ul className="space-y-1.5">
              {publishNotices.map((notice) => (
                <li key={notice.id} className="text-xs">
                  <span className="text-foreground font-medium">{notice.title}</span>
                  {notice.detail ? (
                    <span className="text-muted-foreground"> {notice.detail}</span>
                  ) : null}
                </li>
              ))}
            </ul>
            {confirmLabels.map((label, index) => (
              <div key={label} className="flex items-start gap-2">
                <Checkbox
                  id={`deploy-publish-confirm-${index}`}
                  checked={confirmed.has(label)}
                  onCheckedChange={(checked) => setLabelConfirmed(label, checked === true)}
                  disabled={disabled}
                  className="mt-0.5"
                />
                <label
                  htmlFor={`deploy-publish-confirm-${index}`}
                  className="text-foreground text-xs leading-5"
                >
                  {label}
                </label>
              </div>
            ))}
          </div>
        ) : null}
        <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5 space-y-1">
          <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Kostnad:</span> {deployCredits} credits för publicering
          </p>
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" onClick={onCancel} disabled={disabled}>
            Avbryt
          </Button>
          <Button
            onClick={() => onConfirm({ seo: seoDirty ? seoValue : undefined })}
            disabled={!canConfirm}
          >
            {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Publicera"}
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}
