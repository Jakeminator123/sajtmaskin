> **GENERATED FILE — DO NOT EDIT MANUALLY**
>
> Source: `data/dossiers/{hard,soft}/*/manifest.json`
> Source: `src/lib/gen/dossiers/types.ts#dossierRequiresF3`
> Source: `src/lib/builder/dossier-groups.ts#resolveDossierGroup`
> Source: `src/lib/gen/dossiers/f2-mute.ts#getF2MutedIntegrationCapabilities`
> Generator: `scripts/docs/generate-contract-docs.mjs`

<!-- source-fingerprint: validated dossier registry sha256:45c4c440bc023c8f -->
<!-- source-fingerprint: src/lib/gen/dossiers/f2-mute.ts#getF2MutedIntegrationCapabilities sha256:4c270839b579be81 -->
<!-- source-fingerprint: src/lib/builder/dossier-groups.ts#resolveDossierGroup sha256:77fa4dcb2f04a3a7 -->

# Capabilities

This index contains 37 capabilities derived from 41 validated dossier manifests.
Capability is the selection key. Dossier groups are presentation only. Designläge disposition and the integrationsbygge/build-server contract are independent: Analytics is currently planned in designläge while having no build/server requirement.
Canonical owners: dossier manifest `capability`; `resolveDossierGroup()` for presentation groups; `getF2MutedIntegrationCapabilities()` for designläge disposition; `dossierRequiresF3()` for the build/server contract.

| Group                            | Capability              | Designläge         | Dossiers                                                          | Default dossier             | Classes | Build/server-required dossiers |
| -------------------------------- | ----------------------- | ------------------ | ----------------------------------------------------------------- | --------------------------- | ------- | ------------------------------ |
| `ai` (AI)                        | `ai-chat`               | Planned (deferred) | `openai-chat`                                                     | `openai-chat`               | `hard`  | `openai-chat`                  |
| `ops` (Drift & mätning)          | `analytics`             | Planned (deferred) | `vercel-analytics`, `visitor-counter`                             | `visitor-counter`           | `hard`  | `visitor-counter`              |
| `interactive` (Interaktivt & 3D) | `animated-logo`         | Available          | `animated-logo-lottie`, `animated-logo-rive`, `animated-logo-svg` | `animated-logo-svg`         | `soft`  | —                              |
| `auth` (Inloggning & konton)     | `auth`                  | Planned (deferred) | `clerk-auth`, `supabase-auth`                                     | `clerk-auth`                | `hard`  | `clerk-auth`, `supabase-auth`  |
| `media` (Media & galleri)        | `before-after-slider`   | Available          | `before-after-slider`                                             | `before-after-slider`       | `soft`  | —                              |
| `contact` (Kontakt & utskick)    | `booking`               | Available          | `calcom-booking`                                                  | `calcom-booking`            | `hard`  | —                              |
| `media` (Media & galleri)        | `carousel`              | Available          | `embla-carousel`                                                  | `embla-carousel`            | `soft`  | —                              |
| `search-maps` (Sök & karta)      | `command-palette`       | Available          | `cmdk-command-palette`                                            | `cmdk-command-palette`      | `soft`  | —                              |
| `contact` (Kontakt & utskick)    | `contact-form`          | Planned (deferred) | `resend-contact-form`                                             | `resend-contact-form`       | `hard`  | `resend-contact-form`          |
| `data-content` (Data & innehåll) | `content-comparison`    | Available          | `content-comparison`                                              | `content-comparison`        | `soft`  | —                              |
| `ops` (Drift & mätning)          | `cookie-consent`        | Available          | `cookie-consent`                                                  | `cookie-consent`            | `soft`  | —                              |
| `interactive` (Interaktivt & 3D) | `dashboard-charts`      | Available          | `dashboard-charts`                                                | `dashboard-charts`          | `soft`  | —                              |
| `data-content` (Data & innehåll) | `data-table`            | Available          | `data-table`                                                      | `data-table`                | `soft`  | —                              |
| `data-content` (Data & innehåll) | `database`              | Planned (deferred) | `postgres-drizzle`                                                | `postgres-drizzle`          | `hard`  | `postgres-drizzle`             |
| `media` (Media & galleri)        | `gallery-lightbox`      | Available          | `gallery-lightbox`                                                | `gallery-lightbox`          | `soft`  | —                              |
| `interactive` (Interaktivt & 3D) | `interactive-game`      | Available          | `interactive-game-loop`                                           | `interactive-game-loop`     | `soft`  | —                              |
| `data-content` (Data & innehåll) | `local-text-draft`      | Available          | `local-text-draft`                                                | `local-text-draft`          | `soft`  | —                              |
| `search-maps` (Sök & karta)      | `map-display`           | Available          | `maplibre-map`                                                    | `maplibre-map`              | `soft`  | —                              |
| `data-content` (Data & innehåll) | `markdown-content`      | Available          | `markdown-content`                                                | `markdown-content`          | `soft`  | —                              |
| `media` (Media & galleri)        | `media-storage`         | Planned (deferred) | `vercel-blob-media`                                               | `vercel-blob-media`         | `hard`  | `vercel-blob-media`            |
| `interactive` (Interaktivt & 3D) | `motion`                | Available          | `motion-reveal`                                                   | `motion-reveal`             | `soft`  | —                              |
| `contact` (Kontakt & utskick)    | `newsletter-subscribe`  | Planned (deferred) | `mailchimp-newsletter`                                            | `mailchimp-newsletter`      | `hard`  | `mailchimp-newsletter`         |
| `auth` (Inloggning & konton)     | `password-requirements` | Available          | `password-requirements`                                           | `password-requirements`     | `soft`  | —                              |
| `commerce` (Betalning & handel)  | `payments`              | Planned (deferred) | `stripe-checkout`                                                 | `stripe-checkout`           | `hard`  | `stripe-checkout`              |
| `interactive` (Interaktivt & 3D) | `physics-2d`            | Available          | `matter-physics-2d`                                               | `matter-physics-2d`         | `soft`  | —                              |
| `interactive` (Interaktivt & 3D) | `physics-3d`            | Available          | `three-fiber-physics`                                             | `three-fiber-physics`       | `soft`  | —                              |
| `interactive` (Interaktivt & 3D) | `playable-piano`        | Available          | `playable-piano`                                                  | `playable-piano`            | `soft`  | —                              |
| `commerce` (Betalning & handel)  | `product-comparison`    | Available          | `product-comparison`                                              | `product-comparison`        | `soft`  | —                              |
| `contact` (Kontakt & utskick)    | `qr-code`               | Available          | `qr-code`                                                         | `qr-code`                   | `soft`  | —                              |
| `data-content` (Data & innehåll) | `reading-progress`      | Available          | `reading-progress`                                                | `reading-progress`          | `soft`  | —                              |
| `data-content` (Data & innehåll) | `record-csv-export`     | Available          | `record-csv-export`                                               | `record-csv-export`         | `soft`  | —                              |
| `interactive` (Interaktivt & 3D) | `scroll-story`          | Available          | `scroll-story-orchestrator`                                       | `scroll-story-orchestrator` | `soft`  | —                              |
| `search-maps` (Sök & karta)      | `site-search`           | Available          | `local-site-search`                                               | `local-site-search`         | `soft`  | —                              |
| `interactive` (Interaktivt & 3D) | `spatial-canvas`        | Available          | `xyflow-spatial-canvas`                                           | `xyflow-spatial-canvas`     | `soft`  | —                              |
| `interactive` (Interaktivt & 3D) | `theme-toggle`          | Available          | `theme-toggle`                                                    | `theme-toggle`              | `soft`  | —                              |
| `media` (Media & galleri)        | `video-embed`           | Available          | `native-video-embed`                                              | `native-video-embed`        | `soft`  | —                              |
| `interactive` (Interaktivt & 3D) | `visual-3d`             | Available          | `three-fiber-canvas`                                              | `three-fiber-canvas`        | `soft`  | —                              |
