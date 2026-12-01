# Nya val för appar och e-handel

App Shell, Auth Pages, Dashboard, E-handel och Projekt bas-app får nya byggblock. Varje variant ärver sitt scaffolds val. Den frysta katalogen hade gemensamma dossiers men saknade de fyra funktionerna. [Före-matris och Preview-revision](02-paketbaslinje.md)

| Scaffold | Varianter som ärver valet | Ny kunduppgift | Extra npm-paket i exporten |
| --- | --- | --- | --- |
| App Shell | `clean-utility`, `immersive-dark`, `quantum-aegis`, `soft-workspace` | Ladda ned kö eller valda rader som CSV | `csv-stringify@^6.9.0` |
| Auth Pages | `clean-auth`, `glass-modern`, `split-brand` | Se registreringens lösenordskrav och vilka som uppfylls | Inget |
| Dashboard | `calm-ops`, `dense-terminal`, `glass-frosted` | Exportera de filtrerade rapportraderna som CSV | `csv-stringify@^6.9.0` |
| E-handel | `boutique-warm`, `lookbook-runway`, `megastore-clean`, `streetwear-bold` | Välj två katalogprodukter och jämför deras egenskaper | Inget |
| Projekt bas-app | `neutral-core`, `warm-tool` | Spara, läs om och ta bort ett textutkast i webbläsaren | Inget |

## Order och besökarprov

[Orderprovet](../../../../src/lib/gen/orchestrate/optional-app-dossiers.integration.test.ts) kör beställningarna genom dossierurval, sammanslagning och export med fast kodmodellutfall. Det kontrollerar både fria order och det befintliga Byggblocksvalet. Proven täcker också omskrivna beställningar där kundavsiktens citat måste finnas i aktuell order. En ny rubrikändring bevarar redan levererade byggblock. Den negativa ordern ber om en vanlig tabell och väljer bort CSV. Varken CSV-komponenten eller paketet följer med, även när briefen föreslår export.

De fyra monterade sidorna typkontrollerades från den materialiserade exporten. Ett lokalt Edge-prov vid 1280 × 900 och 375 × 667 återanvände samma komponenter och Tailwind-stilar.

- CSV laddades ned i de två vyerna. Filen innehöll rätt svenska tecken, radbrytningar, citerat kommatecken och textbehandlad formelcell. [CSV Stringifys formelskydd](https://csv.js.org/stringify/options/escape_formulas/)
- Registreringsfältet visade status för samma krav medan besökaren skrev. Inloggningsleverantören äger själva autentiseringen.
- Besökaren valde två olika produkter, läste deras material i tabellen och öppnade en produktlänk med Enter. Produktuppgifterna kom från provets katalog.
- Textutkastet överlevde omladdning och kunde tas bort. Alla åtta kontrollerade vyer saknade horisontellt överflöd.

De fyra monterade komponenterna passerade installation, typkontroll och nyckelfria Next.js-produktionsbyggen i GitHub Actions. Dossiernas verifieringsdatum dokumenteras i deras manifest. [Dossieracceptans för J:s kod](https://github.com/Jakeminator123/sajtmaskin/actions/runs/46766928493)
