import type { ChatReadinessItem } from "@/lib/chat-readiness";
import type { SelectedDossier } from "@/lib/gen/dossiers/types";

/**
 * H02: readiness items the publish dialog shows before deploy. All of them are
 * advisory. A demo site stays publishable; the owner is told what visitors
 * will meet, and confirms the two cases where something is lost or exposed.
 */

/** Keys whose middleware degrades to open routes instead of a banner when missing. */
export const OPEN_ROUTES_WITHOUT_KEY: ReadonlySet<string> = new Set([
  "CLERK_SECRET_KEY",
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
]);

export const DEMO_FORM_PUBLISH_CONFIRM =
  "Jag förstår att formuläret inte skickar besökarnas meddelanden.";

export const OPEN_ROUTES_PUBLISH_CONFIRM =
  "Jag förstår att skyddade sidor blir öppna för alla.";

/**
 * `data-demo-only` forms in the version (`findDemoMarkedFormLocations`).
 * `dossiers` are the site's selected and pending dossiers. Bygg integrationer
 * only mails form messages when a contact-form dossier is among them; since H05
 * a generic form in the fallback path gets none, so the text names it only then.
 */
export function buildDemoFormPublishNotice(
  locations: readonly string[],
  dossiers: readonly SelectedDossier[],
): ChatReadinessItem | null {
  if (locations.length === 0) return null;
  const contactFormDossier = dossiers.some(
    ({ entry }) => entry.capability.trim().toLowerCase() === "contact-form",
  );
  return {
    id: "demo-form",
    title:
      locations.length === 1
        ? "Formuläret på sajten skickar inget."
        : `${locations.length} formulär på sajten skickar inget.`,
    detail: contactFormDossier
      ? "Besökare kan fylla i och skicka, men inget sparas och inget mejlas till dig. Koppla e-post med Bygg integrationer, eller be i chatten att formuläret byts mot din telefon och e-post."
      : "Besökare kan fylla i och skicka, men inget sparas och inget mejlas till dig. Be i chatten att formuläret byts mot din telefon och e-post.",
    severity: "warning",
    category: "advisory",
    action: "preview",
    publish: { confirmLabel: DEMO_FORM_PUBLISH_CONFIRM },
  };
}

/** Ordered integrations the version does not contain yet (`resolvePendingIntegrationDossiers`). */
export function buildPlannedIntegrationsPublishNotice(
  pending: readonly SelectedDossier[],
): ChatReadinessItem | null {
  const labels = Array.from(
    new Set(pending.map(({ entry }) => entry.label.trim()).filter(Boolean)),
  );
  if (labels.length === 0) return null;
  const one = labels.length === 1;
  return {
    id: "planned-integrations",
    title: one
      ? `Beställd funktion är inte inkopplad: ${labels[0]}.`
      : `Beställda funktioner är inte inkopplade: ${labels.join(", ")}.`,
    detail: `Sajten kan publiceras, men ${one ? "funktionen" : "de"} fungerar inte på riktigt förrän du väljer Bygg integrationer.`,
    severity: "warning",
    category: "advisory",
    action: "preview",
    publish: {},
  };
}

/**
 * One item per dossier whose `feature-runtime` keys are unset. The text is the
 * manifest's `demoDescription` (what the dossier does without keys), so the
 * Resend form says the message is not sent and Clerk says protected pages
 * open. Keys no selected dossier declares get one generic item.
 */
export function buildFeatureRuntimePublishNotices(params: {
  featureRuntimeKeys: readonly string[];
  selectedDossiers: readonly SelectedDossier[];
}): ChatReadinessItem[] {
  const remaining = new Set(params.featureRuntimeKeys);
  const items: ChatReadinessItem[] = [];
  const seen = new Set<string>();
  for (const { entry } of params.selectedDossiers) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const keys = (entry.envVars ?? [])
      .map((envVar) => envVar.key)
      .filter((key) => remaining.has(key));
    if (keys.length === 0) continue;
    for (const key of keys) remaining.delete(key);
    items.push(
      featureRuntimeItem({
        id: `feature-runtime-env-${entry.id}`,
        title: `${entry.label}: nycklar saknas.`,
        description: entry.demoDescription?.trim() || null,
        keys,
      }),
    );
  }
  if (remaining.size > 0) {
    const keys = Array.from(remaining);
    items.push(
      featureRuntimeItem({
        id: "feature-runtime-env",
        title:
          keys.length === 1
            ? "En funktion på sajten saknar nyckel."
            : "Funktioner på sajten saknar nycklar.",
        description: "De fungerar inte på riktigt förrän nycklarna finns.",
        keys,
      }),
    );
  }
  return items;
}

function featureRuntimeItem(params: {
  id: string;
  title: string;
  description: string | null;
  keys: string[];
}): ChatReadinessItem {
  const opensRoutes = params.keys.some((key) => OPEN_ROUTES_WITHOUT_KEY.has(key));
  const detail = [
    params.description,
    opensRoutes ? "Skyddade sidor blir öppna för alla tills nycklarna är sparade." : null,
    `Lägg in ${params.keys.join(", ")} under Byggblock.`,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    id: params.id,
    title: params.title,
    detail,
    severity: "warning",
    category: "advisory",
    action: "env",
    envKeys: params.keys,
    publish: opensRoutes ? { confirmLabel: OPEN_ROUTES_PUBLISH_CONFIRM } : {},
  };
}
