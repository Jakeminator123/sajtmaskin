import { isAffirmativeEnvValue, sanitizeEnvString } from "@/lib/env-affirmative";

/**
 * Inspector "bridge"-engine (instrumenterad preview + postMessage).
 *
 * Default AV — opt-in via `NEXT_PUBLIC_SAJTMASKIN_INSPECT_BRIDGE`. Reversibel:
 * flagga av = exakt dagens beteende (map/ai/playwright orörda, ingen injektion,
 * ingen `?inspect`-param). Designunderlag:
 * `docs/plans/avklarat/2026-06-19-inspector-rendering-arkitektur.md`.
 */

/** Query-param som buildern lägger på preview-URL:en för att be om injektion. */
export const INSPECT_BRIDGE_QUERY_PARAM = "inspect";

/** App-route som serverar det injicerade bridge-scriptet (single source of truth). */
export const INSPECT_BRIDGE_SCRIPT_ROUTE = "/api/inspect-bridge";

/** postMessage-kontrakt mellan builder (parent) och injicerad preview (child). */
export const INSPECT_BRIDGE_MESSAGE = {
  /** parent → child: slå på/av inspektionsläget */
  setMode: "sajtmaskin:inspect:set-mode",
  /** child → parent: element under muspekaren */
  hover: "sajtmaskin:inspect:hover",
  /** child → parent: element valt (klick) */
  pick: "sajtmaskin:inspect:pick",
  /** child → parent: scriptet är laddat och redo */
  ready: "sajtmaskin:inspect:ready",
  /** parent → child: be den redan laddade previewn bekräfta att den är redo. */
  requestReady: "sajtmaskin:inspect:request-ready",
  /**
   * child → parent: ny rect för det senast valda elementet (scroll/resize i
   * previewen). Utan den skulle menyn och redigeringsrutan bli kvar på
   * klickpunkten och glida ifrån elementet så fort sidan scrollas.
   */
  rect: "sajtmaskin:inspect:rect",
  /** child → parent: elementen som en uppdragen rektangel täcker */
  region: "sajtmaskin:inspect:region",
  /**
   * parent → child: be om sektionsrektanglar för placement-overlay.
   * Oberoende av inspect set-mode — placering stänger inspect men behöver zoner.
   */
  requestSections: "sajtmaskin:inspect:request-sections",
  /** child → parent: sektionskandidater (tag/id/class + vpPercent) */
  sections: "sajtmaskin:inspect:sections",
  /**
   * child → parent: browser-runtime-fel (uncaught / unhandledrejection /
   * hydration via console.error). Aktiv utan inspect-läge — scriptet finns
   * bara i builder-previews.
   */
  clientError: "sajtmaskin:inspect:client-error",
} as const;

export function isInspectBridgeEnabled(): boolean {
  const raw = sanitizeEnvString(process.env.NEXT_PUBLIC_SAJTMASKIN_INSPECT_BRIDGE)?.toLowerCase();
  return raw ? isAffirmativeEnvValue(raw) : false;
}
