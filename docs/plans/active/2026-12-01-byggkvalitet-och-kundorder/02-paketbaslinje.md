# Baslinje för valbara paket

Före paketpiloten på Preview commit `597760aa92cbec93ac4b9dc96cd2351ecb286c83` var val från Byggblock och dossierurvalet gemensamma för samtliga scaffolds och varianter. De hade inga egna val som kunde ärvas. Det generella utbudets kunduppgift, paketkrav och möjlighet i design- eller integrationsläget finns fryst i den revisionens genererade dossierregister. Katalogen visar både block som går att välja i designläget och block vars aktiva integration kräver ett senare integrationsbygge. [Dossierregistret före piloten](https://github.com/Jakeminator123/sajtmaskin/blob/597760aa92cbec93ac4b9dc96cd2351ecb286c83/docs/generated/dossiers.generated.md)

Varje variant på en rad hade samma funktionsval som sitt scaffold. Baslinjen omfattar alla 10 scaffold och 41 runtime-varianter.

| Scaffold | Samtliga registrerade varianter | Val för scaffold och variant | Gemensamt valbart utbud |
| --- | --- | --- | --- |
| `app-shell` | `clean-utility`, `immersive-dark`, `quantum-aegis`, `soft-workspace` | Tomt | Hela dossierregistret |
| `auth-pages` | `clean-auth`, `glass-modern`, `split-brand` | Tomt | Hela dossierregistret |
| `base-nextjs` | `fresh-mint`, `playground-mono`, `poster-canvas`, `starter-neutral`, `studio-soft` | Tomt | Hela dossierregistret |
| `blog` | `editorial-serif`, `field-notebook`, `tech-minimal` | Tomt | Hela dossierregistret |
| `dashboard` | `calm-ops`, `dense-terminal`, `glass-frosted` | Tomt | Hela dossierregistret |
| `ecommerce` | `boutique-warm`, `lookbook-runway`, `megastore-clean`, `streetwear-bold` | Tomt | Hela dossierregistret |
| `landing-page` | `asymmetric-stack`, `bold-startup`, `corporate-grid`, `editorial-lux`, `evening-venue`, `futuristic-investment-landing`, `hero-fullbleed-bg`, `minimalist-mag`, `nature-flow`, `warm-editorial`, `warm-local` | Tomt | Hela dossierregistret |
| `portfolio` | `case-study-rail`, `minimal-studio`, `showcase-bold` | Tomt | Hela dossierregistret |
| `projekt-bas-app` | `neutral-core`, `warm-tool` | Tomt | Hela dossierregistret |
| `saas-landing` | `dev-terminal`, `friendly-saas`, `proof-led` | Tomt | Hela dossierregistret |

## Pilot

Använd samma svenska startsida för en fiktiv restaurang i två byggordrar. Den första ber om en interaktiv karta med markör och anger koordinater. Den andra anger att öppettid och besöksadress ska synas under Hitta hit. Ordalydelser och det lokala provet för urval, sammanslagning och export finns i [restaurangprovet](../../../../src/lib/gen/orchestrate/optional-map-dossier.integration.test.ts).

Efter H är Karta (MapLibre) ett val för Landing Page som alla dess varianter ärver. Dossiern var gemensamt beställningsbar redan före H. H tillför rekommendationen för just den sidtypen och kräver stöd i ordern för att välja kartdossiern. [Kartan i dossierregistret](../../../../data/dossiers/soft/maplibre-map/manifest.json) · [Aktuella scaffolds](../../../generated/scaffolds.generated.md) · [Aktuella variantval](../../../generated/variants.generated.md)
