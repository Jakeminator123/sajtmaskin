# H14: Dossiers: bevis bundet till innehållet, liveprov och smalare katalog

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 3 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Dossierkatalogen, freshness-skriptet och `dossier-acceptance.yml` |
| Ägarbeslut | Liveprov kräver ägarens testkonton (beslut D1). Workflow-ändringar är CI-behörighet: registrerat ägarbeslut på PR:en. Borttagningen av `playable-piano` är beslutad (D2). Parkering av övriga fem i grupp IV är ett förslag som väntar på ägarens OK (D2). Grupp III parkeras inte utan nytt ägarbeslut. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1965, mergad till `preview` (`cf48a491e`) 2026-12-06 15:21Z. Produktionen fick ändringen i promoten #1995 (2026-12-07). Enligt orkestratorn granskad med MERGE; GitHub visar inga reviews på PR:en.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Beviset bundet till innehållet | Byggd | sha256 över manifest, `instructions.md` och filer; bevispost i `data/dossiers/_evidence/<id>.json`. `validate-all` kräver `verificationStatus` och nekar `accepted` utan bevispost. Alla 40 sätts till `unverified`; inga bevisposter skapas. |
| 2. Freshness skilt från byggsignalen | Återstår | Ändrar `.github/workflows`: CI-behörighet och registrerat ägarbeslut. |
| 3. Webbläsarprov för karta och samtycke | Återstår | Som ovan. |
| 4. Månatligt liveprov i CI | Delvis (2026-12-09) | Miljön `provider-live` finns med nio testhemligheter. Provjobbet `.github/workflows/provider-live.yml` (manuell start; mergat i #2069 efter Jakobs ja) provar blocken genom deras egna routes. Månatlig schemaläggning och körning vid promote återstår. |
| 5. Katalogen | Delvis | `playable-piano` är borttagen (D2); katalogen har gått från 41 till 40. Parkering av grupp IV väntar på ägarens OK, sammanslagning av grupp III är inte gjord. |
| 6. Liveprov av grupp I | Delvis (2026-12-09) | Körning [48245896256](https://github.com/Jakeminator123/sajtmaskin/actions/runs/48245896256) på `ab00301a4`: alla fyra block gröna i varje läge. `stripe-checkout` och `resend-contact-form` är `accepted` med bevispost (build, demo, live); att provmejlet kom fram i inkorgen är inte kontrollerat. `calcom-booking` står kvar som `unverified`: provet visar bara att händelsen finns, inget demoläge och ingen genomförd bokning. `visitor-counter` står kvar som `unverified`: räknaren ökade i Upstash, men från `next start` på CI-runnern; manifestets krav är en deployad preview. `maplibre-map` och `cookie-consent` ingår inte. |
| 7. `clerk-auth` till `proxy.ts` | Återstår | Next 16 avbryter bygget när både `middleware.ts` och `proxy.ts` finns, och äldre kundversioner har `middleware.ts`. Kräver migrering; ägaren beslutar. |

**Uppföljning ur granskningarna:**

- Sedan #1965 är alla dossiers `unverified`. H13:s märke läser `verificationStatus` (`describeDossierVerification` i `src/lib/builder/dossier-overview.ts`), så Byggblock visar "Obekräftad koppling" på varje kopplad dossier i fliken "På sajten". Fristående block bär inget märke, och katalogfliken har aldrig visat det.
- Veckokörningen förblir röd, nu med 40 `unverified`, tills åtgärd 2 är gjord.

## Ägarbeslut 2026-12-06

- **`playable-piano` tas bort (D2).** Ägarens ord: «playable-piano är en
  felaktig dossier. Det är bara en genererad 3d-grej som felaktigt blev en
  dossier».
- **Leverantörskonton (D1).** Ägarens ord: «Detta får du sätta en bra standard
  för». Standardval (orkestratorn): kunden äger sina egna produktionskonton och
  nycklar (Resend, Stripe, Cal.com, Upstash). Sajtmaskin håller en uppsättning
  testkonton enbart för liveprov, i en GitHub Environment som bara
  provjobbet når. Ägaren skapar kontona; agenten kan inte registrera dem.

## Mål

De sex affärskritiska dossiererna ska ha ett aktuellt liveprov, beviset ska bli ogiltigt när koden ändras, och katalogen ska krympa från 41 till 32 (om ägaren godkänner parkeringen av grupp IV).

## Klart när

- Freshness räknar en dossier som ändrad efter prov när innehållets hash skiljer sig.
- Veckokörningen failar bara på grupp I; byggsignalen är skild från freshness-larmet.
- Grupp I har en bevispost med datum, commit och nivå (build, demo, live).
- D1 och D2 har var sin rad i `docs/decisions/README.md`, tillagd i den PR som genomför beslutet.

## Åtgärder

### 1. Bind beviset till dossierns innehåll och kräv explicit verificationStatus

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Datumet överlever kodändringar (SM-028), och 13 nya manifest blir accepterade bara genom att fältet saknas.
- **Hur:** I scripts/dossiers/check-verification-freshness.mjs: räkna en sha256 över manifestet (utom lastVerified och verificationStatus) och över files[]. Jämför med ett nytt fält, verifiedContentHash, eller med data/dossiers/_evidence/<id>.json som innehåller {date, commit, hash, nivåer: build/demo/live, runUrl}. Avvikelse ger 'changed-after-verification'. I validate-all.ts: kräv verificationStatus och neka 'accepted' utan bevispost. Sätt i samma PR verificationStatus till unverified på alla dossiers som saknar bevispost: de 17 som skapades i december och de 16 som i dag är accepted eller saknar fältet (bland dem dashboard-charts, openai-chat, maplibre-map och gallery-lightbox). Skapa inga bevisposter här. En bevispost (_evidence/<id>.json) får bara skrivas efter ett faktiskt prov enligt åtgärd 6 och dossier-system.md:698-711, med runUrl eller länk till provet (dossier-system.md:698: 'Do not bump lastVerified just to make CI green'). Uppdatera dossier.schema.json och dossier-system.md och kör dossiers:capability-map:write.
- **Risk:** Freshness blir rödare på kort sikt, vilket är ärligt.

### 2. Skilj freshness-larmet från byggsignalen i veckokörningen

- **Insats:** S. **Påverkan:** 3.
- **Varför:** 18 av 18 röda körningar: ett riktigt byggfel i en dossier skulle inte synas.
- **Hur:** I .github/workflows/dossier-acceptance.yml:294-297: låt aggregatet vid schemalagd och manuell körning bara kräva discover, registry och keyless-build. Behåll verification-evidence som ett eget jobb. Skriv en GITHUB_STEP_SUMMARY-tabell (grupp I röd, övriga gula) och låt jobbet faila bara när en grupp I-dossier är stale eller unverified. Uppdatera scripts/dossiers/dossier-acceptance-workflow.test.ts.
- **Risk:** Testerna av workflow-kontraktet måste ändras i samma diff.

### 3. Lägg ett webbläsarprov för karta och cookie-samtycke i den keyless-matris som redan finns

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Båda kräver inga nycklar, så de kan provas fullt ut gratis. Ett lyckat bygge bevisar varken att kartan visas eller att samtycket blockerar.
- **Hur:** I dossier-acceptance.yml, keyless-production-build och bara för maplibre-map och cookie-consent: starta next start och kör ett kort playwright-core-skript. Kartan: kontrollera att .pbf-anrop returnerar 200. Samtycket: kontrollera att inget anrop från gated innehåll görs före 'Godkänn'. Kör vid promote och veckovis.
- **Beror på:** Skilj freshness-larmet från byggsignalen i veckokörningen
- **Risk:** Ett beroende av OpenFreeMap kan ge flaky körningar. Försök igen en gång och varna i stället för att faila efter det.

### 4. Månatligt CI-jobb som provar leverantörerna i grupp I live

- **Insats:** M. **Påverkan:** 4.
- **Varför:** Leverantörernas API:er och SDK:er ändras; ett engångsprov åldras. Det kostar lite: veckokörningen tar i dag cirka 22 minuter totalt.
- **Hur:** Ett nytt jobb, provider-live, i dossier-acceptance.yml (eller en egen workflow) i en GitHub Environment med testnycklar som bara det jobbet når. Environment och hemligheter skapas av ägaren (ägaruppgift i masterplanen); agenten skapar inga hemligheter. Det körs månatligt, manuellt och vid promote när grupp I-filer har ändrats. Jobbet ska: skapa en Stripe-checkout-session i testläge och kontrollera mode=payment; skicka ett mejl via Resend med testnyckel; GET mot Cal.com-test-eventet och kontrollera att embeden visar tider; göra INCR/GET mot Upstash. Resultatet skrivs till bevisposten från åtgärd 1. Ett hoppat prov får aldrig räknas som grönt (dossier-system.md:734).
- **Beror på:** Prova grupp I live en gång och spara beviset
- **Risk:** Hemligheter i CI. Använd bara testnycklar, aldrig på PR från forkar, och sätt persist-credentials false.

### 5. Ta bort playable-piano, parkera grupp IV efter ägarens OK och slå ihop grupp III

- **Insats:** M. **Påverkan:** 2.
- **Varför:** Katalogen har gått från 23 till 41 dossiers på fyra månader. Provtiden ska gå till grupp I.
- **Hur:** Följ prejudikaten #831, #832, #833, #835 och #1266. Ta bort playable-piano (ägarbeslut D2 2026-12-06). Valfrekvensen per dossier ur produktionens källkvitton (finalize-prompts.ts:448) levereras av ägaren (ägaruppgift i masterplanen); agenten läser inte produktionsdata. Parkera cmdk-command-palette, interactive-game-loop, matter-physics-2d, scroll-story-orchestrator och xyflow-spatial-canvas först efter mätningen och ägarens OK (D2 är öppen för dem). Slå ihop animated-logo-lottie och -rive med svg-dossiern. Gör three-fiber-physics till ett avsnitt i three-fiber-canvas. Förenkla supabase-auth och vercel-analytics, men parkera dem inte: vercel-analytics är uttryckligt syskon enligt ägarbeslutet 2026-09-02 (data/dossiers/hard/visitor-counter/manifest.json:88), och parkering kräver ett nytt ägarbeslut, registrerat som D-rad i masterplanen. Gå igenom capability, defaultForCapability, envVars, beroenden, capability-map, dep-completer-pins och vokabulären enligt dossier-rules.
- **Risk:** Ett äldre kundprojekt som använder en parkerad dossier måste fortfarande kunna återställas. Kontrollera dep-completer-testerna för parkerade SDK:er.

### 6. Prova grupp I live en gång och spara beviset

- **Insats:** M. **Påverkan:** 5.
- **Varför:** 10/11 hard saknar giltigt prov, och openai-chat blir för gammal 2026-12-10. Kontakt/offert, bokning och betalning är det kunden betalar för, och #1941 skickar fler beställningar till Resend.
- **Hur:** Ägaren skapar testkonton: Stripe i testläge med ett testpris, Resend med testnyckel och testinkorg, Cal.com med en test-event-typ och Upstash på gratisnivån. Kör checklistan i dossier-system.md:698-711 för resend-contact-form, stripe-checkout, calcom-booking och visitor-counter. Materialisera med npm run dossiers:acceptance:materialize, sätt riktiga nycklar lokalt, gör ett riktigt utskick, en bokning och en checkout, och prova fel nyckel. Lägg till maplibre-map och cookie-consent (keyless, nätverkskontroll i webbläsaren). Uppdatera lastVerified och sätt verificationStatus till accepted först när punkterna är gjorda. Länka beviset.
- **Risk:** Kräver ägarens konton. Inga produktionsnycklar får användas.

### 7. Byt clerk-auth från middleware.ts till proxy.ts (Next 16)

- **Insats:** S. **Påverkan:** 2.
- **Varför:** data/dossiers/hard/clerk-auth/components/middleware.ts är deprecated i Next 16 (se fyndet "clerk-auth levererar middleware.ts").
- **Hur:** Byt middleware.ts mot proxy.ts och lägg till proxy.ts bland rotfilerna i output-path.ts:16. Kontrollera med det nyckellösa bygget. clerk-auth ligger i grupp II, så inget liveprov och inget Clerk-konto ingår här. Liveprovet av grupp I görs i åtgärd 6 och schemaläggs i åtgärd 4.
- **Risk:** Låg. Ingen leverantörsnyckel behövs.

## Fynd och bevis

### Inventering av alla 41 dossiers med bevisläge och förslag på grupp

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** Källa: manifest.json för alla 41 dossiers plus freshness-körning vid HEAD. B = keyless-bygge i promote-körning 47612804911 (2026-12-06). St = bara schemakontroll (inga filer). C = Chrome-prov enligt manifestets notes. född = datumet är samma som dossierns skapande. HARD: calcom-booking booking|08-24 UNVERIFIED|B+demoprov|NEXT_PUBLIC_CALCOM_LINK (Cal.com-konto)|ingen livebokning; tid≠bord|I · resend-contact-form contact-form|04-21 STALE|B|RESEND_API_KEY, EMAIL_FROM (verifierad domän), CONTACT_EMAIL_TO|inget spamskydd, ingen bilaga|I · stripe-checkout payments|04-20 STALE|B|STRIPE_SECRET_KEY + price-id|engångsköp, ingen webhook|I · visitor-counter analytics(default)|09-02 UNVERIFIED|B|UPSTASH_REDIS_REST_URL/TOKEN (Upstash)|I · clerk-auth auth|04-21 STALE|B|CLERK_SECRET_KEY, PUBLISHABLE|II · mailchimp-newsletter|04-21 STALE|B|MAILCHIMP_API_KEY, AUDIENCE_ID|II · openai-chat|08-11 ok, 3 dagar kvar|B|OPENAI_API_KEY|II · postgres-drizzle database|04-17 UNVERIFIED|B|DATABASE_URL|II · vercel-blob-media|09-02 UNVERIFIED|B+enhetstest|BLOB_READ_WRITE_TOKEN|II · supabase-auth (ej default)|07-08 STALE|B|SUPABASE_URL/ANON|III · vercel-analytics (ej default)|04-21 STALE|B|inga nycklar|osynlig för sajtägaren|III. SOFT (inga nycklar): maplibre-map|08-24 ok|B|OpenFreeMap; kräver lat/lng|I · cookie-consent|12-03 (född 12-05)|B|I · gallery-lightbox|06-25, 16 dagar kvar|II · embla-carousel|04-21 STALE|II · before-after-slider, content-comparison, data-table, markdown-content, motion-reveal, qr-code, reading-progress, theme-toggle|12-02/03 född|B|II · local-text-draft, password-requirements, product-comparison, record-csv-export|12-01 'accepted' född|B|II · dashboard-charts|12-03 accepted (flyttad från 08-24)|B|II · local-site-search|07-22|B|II · native-video-embed|11-27 UNVERIFIED|St|II · animated-logo-svg|12-03 (född 12-05)|II · animated-logo-lottie/rive|12-03 (född 12-05)|kräver egen fil|III · three-fiber-canvas|04-22 STALE|B|III · three-fiber-physics|04-30 STALE|St|III · cmdk-command-palette|04-21 STALE|IV · interactive-game-loop|05-01 STALE|St|IV · matter-physics-2d, scroll-story-orchestrator, xyflow-spatial-canvas|09-02 UNVERIFIED|B+C|IV · playable-piano|12-02 född|IV/ägarfråga. Summa: I=6, II=23, III=6, IV=6.
- **Scenario:** Utan en sådan översikt behandlas alla 41 som lika levererbara. Kunden kan få en karusell som provats lika lite som betalningen. Ägaren ser inte att de 6 affärskritiska saknar liveprov.

### 10 av 11 hard-dossierer saknar ett aktuellt, godkänt prov (openai-chat blir för gammal 2026-12-10), och ingen leverantörskoppling har provats live

- **Allvar:** medel efter motgranskning (delvis). **Typ:** lucka.
- **Bevis:** Freshness vid HEAD: hard = 0 current, 1 due soon (openai-chat 3 dagar), 6 stale, 4 unverified. docs/contracts/dossier-system.md:698-711: checklistans punkt 3 kräver ett riktigt flöde mot testkonto hos leverantören. Raderna 732-735: 'This is build acceptance, not proof that ... Stripe checkout ... actually completed ... stays explicit until the repository has isolated sandbox accounts'. package.json saknar skript för liveprov (dossiers:* = curate/validate/check/materialize).
- **Scenario:** En frisör beställer bokning och en hantverkare beställer offertformulär. Båda dossiererna har bara byggts utan nycklar. Ett fel i Cal.com-embed eller Resend-anropet (till exempel ett ändrat SDK-kontrakt) upptäcks först när kundens besökare inte når fram och leads tappas.
- **Motgranskning:** Det här håller: `node scripts/dossiers/check-verification-freshness.mjs` vid 54423dc72 ger för hard 0 current, 1 due soon (openai-chat, 3 dagar kvar), 6 stale och 4 unverified. Citaten ur docs/contracts/dossier-system.md:698-711 och 732-736 stämmer, och package.json:122-130 saknar ett liveprovsskript. ee61e4f51 (SM-028) säger att Stripe-felet fanns redan från kurationen och bara syntes med riktig nyckel. Det tyder på att provet 04-20 aldrig gjorde ett riktigt köp. Det här stämmer inte: luckan är inte dold. Det schemalagda jobbet .github/workflows/dossier-acceptance.yml:118-149 är rött varje vecka (gh run list: failure 11-03, 11-10, 11-17, 11-24 och 12-01, manuella körningar också failure). Kontraktet säger själv att liveskiktet saknas (rad 732-736). Checklistans steg 1, nyckellöst bygge, är bevisat: promote-PR #1942 körde hela matrisen grönt 2026-12-06 05:23. 'Ingen har provats live' är också ett absolut historiskt påstående som inte går att bevisa, eftersom 6 hard står som accepted med datum från april. Mellan master och preview finns ingen dossierändring (`git diff origin/master HEAD -- data/dossiers scripts/dossiers` är tom), så de sex PR:erna ändrar inte läget. Slutsats: luckan är verklig och kunden riskerar ett trasigt Cal.com- eller Resend-flöde. Allvaret sänks till medel eftersom luckan redan syns och är dokumenterad.

### Freshness räknar 18 dossiers som aktuella utan dokumenterat prov, och regeln om 'unverified' för nya utkast kontrolleras inte

- **Allvar:** låg efter motgranskning (delvis). **Typ:** false-green.
- **Bevis:** Av de 20 aktuella skapades 17 i PR #1882, #1886, #1901 och #1916 (2–5 dec), och dashboard-charts flyttades i #1901 från 08-24 till 12-03 (git log --diff-filter=A och -S lastVerified). Inget av commitmeddelandena nämner något prov enligt checklistan. 13 nya manifest saknar verificationStatus och räknas därför som accepterade (check-verification-freshness.mjs:46-58; regenerate-capability-map.ts:267 ?? "accepted"). docs/llm/dossier-author-template.md:144 säger: 'New drafts must use unverified ... Omission is backward compatibility ..., not an authoring default'. validate-all.ts läser inte verificationStatus (grep). animated-logo-* och cookie-consent har lastVerified 2026-12-03 men skapades först 2026-12-05 (f2cdd33a0).
- **Scenario:** Ägaren ser '20 current' och tror att hälften av katalogen är provad. Ett trasigt demoläge eller en felaktig setupUrl i en ny dossier räknas ändå som godkänd i ett halvår.
- **Motgranskning:** Kärnan håller. Av de 20 som räknas som current är alla soft och 17 skapades i #1882, #1886, #1901 och #1916. 13 av dem saknar verificationStatus och räknas som accepted (check-verification-freshness.mjs:46-58, regenerate-capability-map.ts:267). docs/llm/dossier-author-template.md:144 säger att nya utkast ska vara unverified, och ingen validator kontrollerar det: grep visar inget verificationStatus i validate-all.ts. Flera delar faller: - Felscenariot med 'felaktig setupUrl' eller 'trasigt demoläge' går inte att få för dessa. Alla 20 är soft med envVars=0 och utan demoDescription, och mallen tillåter envVars bara för hard. - Alla 20 har files och ingår därför i den nyckellösa matrisen (list-acceptance-matrix.mjs:23). Den byggde dem grönt i promote #1942 (2026-12-06), så checklistans steg 1 är bevisat. - 'Inget commitmeddelande nämner prov' är för hårt. #1886 skriver 'Prova kundorderns positiva och negativa väg, monterade funktioner och export' och #1882 skriver 'Verifiera ärvda val och export för fem scaffolds'. - Datumet 12-03 före 'skapandet' 12-05 förklaras: PR #1916 öppnades 2026-12-03T07:34 och squash-mergades 12-05 (gh pr view 1916). Kvar finns ett glapp mellan rapporten och kontraktet för leverantörsfria block. Ingen kund riskerar något, så allvaret är lågt.

### lastVerified är inte bundet till innehållet: koden kan ändras efter provet utan att datumet blir ogiltigt

- **Allvar:** låg efter motgranskning (delvis). **Typ:** false-green.
- **Bevis:** check-verification-freshness.mjs:53-75 jämför bara datum och ålder. stripe-checkout har lastVerified 2026-04-20, men 15 commits rör dossiern efter det datumet, varav 6 i koden, bland annat ee61e4f51 2026-08-08 'stripe-checkout skapade alla köp som prenumerationer (SM-028)'. openai-chat räknas som accepterad (08-11) trots 2 kodcommits efteråt. resend-contact-form har 4 kodcommits efter 04-21.
- **Scenario:** En PR ändrar betal- eller mejlroutens logik. Dossiern står kvar som 'accepted' med ett datum som gäller en tidigare kod. SM-028 visar att ett betalfel kan gå igenom på precis det sättet.
- **Motgranskning:** Mekanismen håller. check-verification-freshness.mjs:53-75 jämför bara datum mot hardMaxAgeDays=120 och softMaxAgeDays=180 (config/dossier-verification-policy.json). Siffrorna stämmer: stripe-checkout har 15 commits och 6 kodcommits efter 04-20, openai-chat har 2 kodcommits efter 08-11 (97ed5fd5c, d6120200c) och resend-contact-form har 4. Huvudexemplet faller. ee61e4f51 säger uttryckligen 'Föreexisterande sedan dossierns kuratering (raden orörd sedan #429)'. SM-028 kom alltså inte av en ändring efter provet. Det visar att själva provet var tunt, vilket hör till fynd 1. I praktiken är skadan begränsad: - stripe-checkout och resend-contact-form är redan stale, så freshness visar dem inte som gröna. - Bland hard är openai-chat den enda som inte är röd, och den går ut om 3 dagar. - Varje promote-PR bygger om ändrade dossiers nyckellöst (dossier-acceptance.yml:277-281). Designluckan finns, men det finns inget konkret falskt grönt i dag.

### Veckokörningen är röd 18 av 18 gånger, så ett riktigt byggfel skulle inte synas

- **Allvar:** medel, inte motgranskat. **Typ:** false-green.
- **Bevis:** gh run list --event schedule: 18 failure, 0 success. De senaste har failure enbart i verification-evidence och aggregatet, keyless-byggena gick igenom. dossier-acceptance.yml:145-149 är avsiktligt röd. Raderna 294-297 fäller aggregatet vid schemalagd körning om freshness inte är success. Manuella körningar: 5 av 5 failure.
- **Scenario:** En uppströmsrelease (till exempel maplibre-gl eller @calcom/embed-react inom tillåtet versionsintervall) bryter ett dossierbygge en tisdag. Veckokörningen är röd som vanligt och ingen reagerar. Felet syns först vid nästa promote eller hos kund.

### Kunden kan inte se om en koppling faktiskt har provats; 'Live' betyder bara 'konfigurerad'

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** dossier-overview.ts:171 och 221-227: built-live = 'nycklar + kodevidens; inget provat anrop', med kundtexten 'Ett anrop till leverantören är inte liveverifierat'. lastVerified skickas i API:t (src/app/api/engine/chats/[chatId]/dossiers/route.ts:416) men renderas ingenstans; grep i src/components ger bara träffar i tester. verificationStatus lämnar aldrig registret (registry.ts:128).
- **Scenario:** Kunden kopplar Cal.com och ser 'Live'. Tjänsten har aldrig provat en riktig bokning, och kunden får ingen signal om att själv göra en provbokning före lansering.

### Antalet dossiers har vuxit från 23 till 41 sedan augusti; 6 knappt efterfrågade dossiers står för en stor del av skulden i freshness

- **Allvar:** låg, inte motgranskat. **Typ:** möjlighet.
- **Bevis:** 159541960 (#831, 2026-08-06) 'banta poolen 27->23'. Parkeringar följde i #832, #833, #835 och #1266. Nu finns 41. Grupp IV (cmdk, interactive-game-loop, matter-physics-2d, playable-piano, scroll-story, xyflow) är explicit-ask-only eller app-nisch, och 5 av 6 är stale eller unverified. three-fiber-physics och interactive-game-loop har files=0 och byggs aldrig (dossier-system.md:714-716).
- **Scenario:** Varje nischdossier kräver en egen checklista och fäller freshness. Provtiden går åt till pianon och fysik i stället för betalning och bokning.

### Körningen ignorerar verifieringsstatus; 10 av 11 hårda dossierer saknar aktuell acceptans

- **Allvar:** medel efter motgranskning (delvis). **Typ:** false-green.
- **Bevis:** Freshness-körning 2026-12-06: clerk, mailchimp, resend, stripe, supabase och vercel-analytics är för gamla (151–230 dagar); calcom, postgres, blob och visitor-counter är obekräftade. verificationStatus läses bara vidare i registry.ts:128 och används inte i select.ts:391-433 eller i UI (grep). Freshness-kontrollen i dossier-acceptance.yml:115-149 körs bara schemalagt och är permanent röd.
- **Scenario:** Standardvalen för contact-form (resend, 229 dagar), booking (calcom, obekräftad), payments (stripe, 230 dagar) och analytics (visitor-counter, obekräftad) väljs tyst. När nycklarna är sparade visas de som 'Live'.
- **Motgranskning:** Siffrorna stämmer. Jag körde node scripts/dossiers/check-verification-freshness.mjs med utfallet 'Dossier freshness failed'. För gamla: clerk, mailchimp, resend, stripe, supabase och vercel-analytics (151–230 dagar). Obekräftade: calcom, postgres, blob och visitor-counter. Bara openai-chat är aktuell. verificationStatus förs bara vidare i registry.ts:128. I src/lib/gen/dossiers använder ingen kod utanför testerna fältet, och select.ts:391-433 filtrerar inte på det. Två saker gör att 'false-green' och 'hög' är överdrivet. Den röda freshness-kontrollen är avsiktlig och syns öppet (dossier-acceptance.yml:115-117 och 145-147), alltså inte dold grönt. Varje promote-PR till master kör dessutom en obligatorisk matris som typkontrollerar och produktionsbygger varje dossierprojekt utan nycklar (dossier-acceptance.yml:237-246 samt den krävda kontrollen dossier-acceptance-master på :312-332). Kod som inte kompilerar kan alltså inte nå produktion. Det som saknas är acceptans mot riktiga leverantörer. Att UI:t visar 'Live' när nycklar är sparade har jag inte verifierat. Jag hittade bara texten 'gå live' i dossiers-shared.tsx:136-147.

### clerk-auth levererar middleware.ts, som är deprecated i Next 16

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** data/dossiers/hard/clerk-auth/components/middleware.ts; output-path.ts:16; project-scaffold.ts:50 (next 16.4.6); node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/middleware.md:11 ('deprecated in Next.js 16 and renamed to proxy.js')
- **Scenario:** Filen fungerar i dag men ger deprecationsvarning och riskerar att sluta fungera vid nästa major.
