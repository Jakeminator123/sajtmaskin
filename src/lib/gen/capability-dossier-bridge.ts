import type { InferredCapabilities } from "./capability-inference";

type CapabilityDossierBridgeEntry = {
  flag: keyof InferredCapabilities;
  dossierCapabilities: readonly string[];
};

export const INFERRED_CAPABILITY_DOSSIER_BRIDGE = [
  { flag: "needs3D", dossierCapabilities: ["visual-3d"] },
  { flag: "needsPhysics", dossierCapabilities: ["physics-3d"] },
  // Explicit Matter.js / DOM physics (2026-09-02). `inferCapabilities` clears
  // `needsPhysics`/`needs3D` for a 2D ask without a 3D-stack token, so the two
  // physics bridges never fire together by accident.
  { flag: "needsPhysics2D", dossierCapabilities: ["physics-2d"] },
  // `needsParallax` no longer bridges to dossiers — the parallax pair was
  // parked (taxonomy 2026-07-22: trivial CSS/transform patterns the codegen
  // LLM writes better freehand). The flag still drives the freehand parallax
  // guidance block in `capability-inference.ts`.
  { flag: "needsPayments", dossierCapabilities: ["payments"] },
  // (`needsSubscriptions` → `subscriptions` left the bridge 2026-08-06 with
  // the parked paddle-billing dossier. Recurring vocabulary is deliberately
  // NOT routed to `payments` — see the interface note in
  // `capability-inference.ts`.)
  { flag: "needsAuth", dossierCapabilities: ["auth"] },
  // Codex P1 (#445): without this bridge a no-brief init ("booking app that
  // saves bookings in Postgres") sets needsDatabase but selects no database
  // dossier at all — unlike the auth/payments fallback path.
  { flag: "needsDatabase", dossierCapabilities: ["database"] },
  { flag: "needsForms", dossierCapabilities: ["contact-form"] },
  { flag: "needsCarousel", dossierCapabilities: ["carousel"] },
  { flag: "needsCommandSearch", dossierCapabilities: ["command-palette"] },
  // `needsGame` is distinct from `needs3D` / `needsPhysics` — a game requires
  // state + loop + controls + collision + score + restart, not just
  // decorative motion or rigid bodies. When the prompt is both a game AND
  // asks for WebGL/physics, all three capabilities light up simultaneously
  // so the codegen LLM sees the compact Game contract + the ThreeCanvasShell
  // verbatim file + the physics guidance without competing instructions.
  { flag: "needsGame", dossierCapabilities: ["interactive-game"] },
] as const satisfies readonly CapabilityDossierBridgeEntry[];

export function resolveDossierCapabilitiesFromInferredCapabilities(
  capabilities: InferredCapabilities,
  options?: { formsAreAuthOnly: boolean },
): string[] {
  const dossierCapabilities: string[] = [];

  for (const entry of INFERRED_CAPABILITY_DOSSIER_BRIDGE) {
    // Auth forms still need validation, while mail delivery follows an
    // independently requested contact capability. Older callers keep the bridge.
    if (entry.flag === "needsForms" && capabilities.needsAuth && options?.formsAreAuthOnly === true) {
      continue;
    }
    // H05 (B2-T1): a generic form keeps its form hint but only a contact,
    // quote or enquiry form selects the Resend dossier. Absent (older
    // fixtures, stored capabilities) keeps the bridge.
    if (entry.flag === "needsForms" && capabilities.needsContactForm === false) continue;
    if (capabilities[entry.flag]) {
      dossierCapabilities.push(...entry.dossierCapabilities);
    }
  }

  return dossierCapabilities;
}
