# Valbara byggblock för webbscaffolderna

De fem webbscaffoldernas rekommendationer i Byggblock motiveras av uppgifterna nedan. Varianten ärver scaffoldets val. [Fryst förematris](02-paketbaslinje.md)

| Scaffold | Varianter som ärver valet | Ny kunduppgift |
| --- | --- | --- |
| `landing-page` | `asymmetric-stack`, `bold-startup`, `corporate-grid`, `editorial-lux`, `evening-venue`, `futuristic-investment-landing`, `hero-fullbleed-bg`, `minimalist-mag`, `nature-flow`, `warm-editorial`, `warm-local` | Markera och jämför två tjänster i samma matris. |
| `saas-landing` | `dev-terminal`, `friendly-saas`, `proof-led` | Jämför två planer och se bådas villkor på mobil. |
| `portfolio` | `case-study-rail`, `minimal-studio`, `showcase-bold` | Jämför ett arbetsprovs skiss och slutresultat på samma punkter. |
| `blog` | `editorial-serif`, `field-notebook`, `tech-minimal` | Se läsläget i en längre artikel. |
| `base-nextjs` | `fresh-mint`, `playground-mono`, `poster-canvas`, `starter-neutral`, `studio-soft` | Jämför två konfigureringar eller andra val med egna uppgifter. |

`landing-page` rekommenderar även karta för besökare som ska hitta till en kundangiven plats. `futuristic-investment-landing` rekommenderar en 3D-scen för att visa ett rörligt 3D-motiv i sidans öppning. Det spelbara pianot finns i den gemensamma katalogen och kan beställas uttryckligen. Jämförelse, läsförlopp och piano använder React och webbläsarens egna gränssnitt. 3D-provet använder `three@0.185.1`, `@react-three/fiber@9.8.2` och `@react-three/drei@10.7.9`. [Jämförelse](../../../../data/dossiers/soft/content-comparison/manifest.json) · [Läsförlopp](../../../../data/dossiers/soft/reading-progress/manifest.json) · [Piano](../../../../data/dossiers/soft/playable-piano/manifest.json) · [3D](../../../../data/dossiers/soft/three-fiber-canvas/manifest.json)

## Prov av byggvägen

Integrationsprovet läser alla berörda scaffold- och variantägare, beställer via byggblocks-ID och fritext, kör filsammanfogningen och kontrollerar exporterade filer och paket. Gnaltens rekonstruerade order ber om flygande 3D och ett spelbart piano. Testets fasta kodmodellutdata kombinerar de två faktiska dossierkomponenterna och använder Drei för flygrörelsen. Den fristående pianoordern har inga 3D-paket. Den vanliga verkstadsordern lämnar även kart- och 3D-tilläggen oanvända. [Integrationsprov](../../../../src/lib/gen/orchestrate/optional-web-dossiers.integration.test.ts)

## Lokalt besökarprov

Edge öppnade tre prov vid 1280 × 900 och 375 × 667. Jämförelsen behöll båda kolumnerna synliga och markerade vald kolumn med tangentbord. Läsförloppet visade 0, 50 och 100 procent vid start, mitten och slutet av artikeln.

Gnaltens WebGL-yta ändrade bildpunkter i båda vyer. När datorprovet simulerade förlorad kontext ersattes ytan av den statiska kristallen. Reducerad rörelse gav samma reserv i båda bredderna. Klick, bokstavstangent, Enter och emulerad touch startade olika frekvenser i den inbyggda ljudkontexten. Pianot spelade även med stillbild. Provet använde de faktiska dossierkomponenterna i en lokal React-bundling med adapter för Nexts dynamiska import. Ett nytt genererat Fly-bygge och det parade orsaksprovet återstår.
