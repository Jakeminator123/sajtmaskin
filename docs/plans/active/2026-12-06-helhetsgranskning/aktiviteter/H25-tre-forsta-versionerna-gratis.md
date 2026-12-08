# H25: Tre första versionerna gratis

Del av [masterplanen](../00-master-plan.md). Underlag: ägarbeslutet 2026-12-07
om kontots tre första färdiga versioner, och den kända följden i
[H19](H19-hog-som-forval-och-importgrind.md) att ändringen efter gratisbygget
krävde 30 credits.

| | |
|---|---|
| Våg | 3 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Avräkningen av gratisversioner, kreditgrinden, kontosvaret, byggarens köpväg vid 402, kundtexter om gratis och `/admin/anvandare` |
| Ägarbeslut | 2026-12-07. Ägarens ord, ordagrant: «Altså kostnad för användargenereringar är inte å otroligt kinkigt kostnadsmässigt. Huvudsaken är att vi får in kunder som genererar [...] Om det är så at faktist bara 30 krediter kvar efter första generering s ska kanske det bli så at de åtminstonde får två editerngar som minimm». På frågan «Tre gratis versioner: ja eller nej till förslaget i punkt 3?» svarade ägaren samma dag, ordagrant: «1) ja.» Registrerat i [`docs/decisions/README.md`](../../../../decisions/README.md) (raden Prissättning / tre första versionerna gratis). |

Ägaren sa ja till två saker: kontots tre första färdiga versioner är gratis
upp till Hög (Extra hög förblir betald), och byggaren visar en väg till att
köpa credits när de är slut. Två val är orkestratorns, och ägaren har inte
uttalat sig om dem: ett konto som redan förbrukat sin gratisrätt får inga nya
gratisversioner (ingen dataändring), och undantagen är desamma som förut.

## Mål

Ett nytt konto bygger och ändrar två gånger utan att betala, på Hög som
förval. Fler än tre gratisversioner går inte att få, inte heller med
samtidiga byggen, och när krediterna är slut leder byggaren kunden till köp
utan att texten i rutan försvinner.

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Regeln | `FREE_GENERATION_VERSIONS = 3` i `src/lib/credits/pricing.ts`. `settleGenerationBilling` i `src/lib/db/services/generation-billing.ts` räknar kontots rader med `free_generation_applied` efter att användarens rad låsts och ger versionen en plats bara när färre än tre är använda. `users.free_generation_available` stängs först när den tredje avräknas. `free_generation_claimed_version_id` och `_at` pekar på den senast gratisavräknade versionen, efter stängningen alltså den som tog sista platsen; ingen kod läser dem, de finns för spårbarhet. Ett bygge utan färdig version har ingen markör och förbrukar inget. Ingen migration och inga nya kolumner. | `generation-billing.test.ts`, `generation-billing.free-versions.test.ts`, `scripts/db/generation-billing-settlement.postgres.test.ts` (CI:s Postgres-lane) |
| D2. Grinden och förvalet | Grinden (`evaluateCredits`) läser fortfarande bara flaggan, som nu står kvar efter gratisbygget; en ändring direkt efter går igenom på nollsaldo på Hög men aldrig på Extra hög eller på en undantagen väg. `resolveNewBuildDefaultTier` är oförändrad. `/api/auth/me` svarar med `freeGenerationsRemaining` (`getRemainingFreeGenerationVersions`), utan ny endpoint. Rutten läser in avräkningens modul, och med den databasklienten, först när kontots flagga är öppen; ett konto med stängd flagga får 0 utan någon läsning. | `server.test.ts`, `pricing.test.ts`, `me/route.test.ts`, `me/route.no-database.test.ts` |
| D3. Köpväg | En 402 med `insufficientCredits` i byggaren (`isInsufficientCreditsRefusal`) sparar kundens text, visar beskedet och öppnar `RequireAuthModal` med skälet `credits`, vars knapp «Köp credits» leder till `/buy-credits`. Gäller nytt bygge (`useCreateChat`) och ändring (`useSendMessage`), på dator och mobil. Gäller inte i ett kampanjprojekt: grindens 402 bär då `campaignProject: true` (`prepareCredits`), och klienten visar bara felbeskedet som före H25, utan köpmodal och utan sparad text. Det gäller även planläget, som inte prövas mot kampanjen: de två strömvägarna skickar då projektet som `campaignRefusalProjectId`, och grinden läser bara för avslaget om projektet är ett kampanjprojekt (`isKostnadsfriCampaignProject`, en ren läsning). Prövningen och det fasta priset i planläget är oförändrade. | `useCreateChat.test.ts`, `useSendMessage.test.ts`, `server.test.ts`, `kostnadsfri-campaign-project.test.ts`, de två `stream/route.test.ts`, `require-auth-modal.test.tsx`, `shell-content.mobile.test.tsx` |
| D4. Texter | `FREE_GENERATION_ACCOUNT_PROMISE` i `pricing.ts` används i 401-beskeden, `/api/credits/check` och `RequireAuthModal`; registreringsrutan säger detsamma. Prissidan, kostnadstabellen, kredit-FAQ:n, `llms.txt`, landningschatten, bloggen och jämförelsesidorna säger tre första versionerna, till exempel ett bygge och två ändringar, upp till Hög. Metabeskrivningarna för prissidan och landningssidorna `hemsideprogram`, `wordpress-alternativ` och `one-com-alternativ` säger samma sak utan exemplet, för att hålla sökträffens teckenbudget (`public-seo-metadata.test.ts`, `seo-landing-pages/registry.test.ts`). JSON-LD läser FAQ-datan. `/admin/anvandare` visar antalet kvar; delfrågan som räknar pekar uttryckligen på kontots rad (`"generation_billings"."user_id" = "users"."id"`), eftersom Drizzle annars skriver kolumnerna utan tabellnamn och räkningen blir 0 för alla; kolumnen Projekt (`projectCount`) hade samma fel sedan #1685 och är rättad på samma sätt. Trattens rad på `/admin` heter «Fått minst en version gratis», eftersom en gratisversion kan vara en ändring. Registreringsrutan (`AuthModal`) visar raden och märket från före H25, ordagrant «Få din första generering gratis» och «En kostnadsfri första generering», när den öppnas för ett kampanjprojekt från inbjudans inloggningskrav (`RequireAuthModal` med skälet `kostnadsfri`). Öppnar Ladda ner, Exportera eller Publicera i byggaren rutan för ett kampanjkonto visar den åtgärdens rubrik och text och inget märke, eftersom kunden redan har byggt (ägarbeslut 2026-12-08); övriga ser «tre första versionerna». | `server.test.ts`, `CreditCostTable.test.tsx`, `llms.txt/route.test.ts`, `landing-chat-data.test.ts`, `users-section.test.tsx`, `admin-users.test.ts` (skriver ut båda delfrågorna med riktiga Drizzle), `growth-funnel-card.test.tsx`, `auth-modal.test.tsx`, `require-auth-modal.test.tsx`, `campaign-account-banner.test.tsx` |
| D5. Tester | Tre gratis och den fjärde debiterad med samma belopp som utan gratisrätt, fyra samtidiga avräkningar och två samtidiga om sista platsen, ej berättigad markör, stängd flagga, misslyckat bygge, idempotent återförsök, grindens undantag och köpvägen. | Se D1–D4 |
| D6. Dokumentation | Beslutsraden 2026-12-07, hänvisningar i raderna 2026-12-06 och 2026-08-12, `docs/contracts/data-layer.md`, `docs/architecture/llm-pipeline.md`, H03, H19 och den här filen. | `registry.test.ts`, `docs:check` |

## Kostnad för ägaren

Uppskattning ur `TYPICAL_GENERATION_CREDITS` (1 kr per credit, påslag 2,
USD/SEK 10,50), inte uppmätt: modellkostnaden är ungefär halva
kreditbeloppet. Det är det högsta ett nytt konto kan kosta, om kunden
använder alla tre versionerna.

| Tre gratisversioner (bygge och två ändringar) | Typiska credits | Modellkostnad för ägaren |
|---|---|---|
| Låg (bygge 9–15, ändring 6–11) | 21–37 | cirka 11–19 kr |
| Mellan (bygge 10–21, ändring 6–13) | 22–47 | cirka 11–24 kr |
| Hög (bygge 30–67, ändring 18–39) | 66–145 | cirka 33–73 kr |
| Merkostnad mot ett gratisbygge på Hög (två ändringar) | 36–78 | cirka 18–39 kr |

## Risk

- Det verkliga beviset för samtidigheten är Postgres-testet, som bara körs i
  CI. Lokalt bevisas ordningen lås, räkna, skriv mot en databasattrapp.
- Antalet kvar finns i kontosvaret och på `/admin/anvandare` men visas inte i
  byggaren än.
- Köpvägen gäller nytt bygge och ändring. En 402 vid ZIP- eller GitHub-import,
  publicering eller analys visar fortfarande bara beskedet.
- Ett konto som fått sin gratisversion före beslutet har flaggan `false` och
  får inga fler. Ska det ändras krävs en dataändring och ett nytt ägarbeslut.
- En plats följer en sparad version, precis som en debitering gör. En version
  som sparas efter en bruten ström eller underkänns i kontrollen tar alltså en
  plats, och reparationen av den är gratis. Körningar som inte sparar någon
  version (motfråga, tomt svar) tar ingen plats och kostar inget medan
  flaggan står kvar.
- I ett kampanjprojekt gäller inbjudans egna steg, inte kontots tre
  gratisversioner; kampanjens regler är orörda. Registreringsrutan för ett
  kampanjprojekt är densamma som före H25, eftersom mejlkampanjen är
  jämförelsegrupp i en mätning och första bygget fortfarande är kostnadsfritt
  där; vid en åtgärd i byggaren visas inget märke (ägarbeslut 2026-12-08).
  En utloggad kampanjkund kan
  ändå få löftet om tre versioner: i byggarens inloggningskrav
  (`RequireAuthModal` med skälen `builder`, `generation` och `refine`) och i
  serverns 401-besked, där varken klienten eller servern vet att projektet är
  ett kampanjprojekt innan kunden loggat in.
- Köpvägen är avstängd i ett kampanjprojekt, där avslaget ser ut som före
  H25, även i planläget. Går läsningen av om projektet är ett kampanjprojekt
  inte att göra (databasfel) står avslaget kvar utan `campaignProject`, och
  köpmodalen öppnas då för den turen. Ett osparat kampanjkonto som går
  vidare till köpsidan nekas i kassan med «Spara kontot … innan du köper
  credits».
- Platserna delas ut i den ordning versionerna avräknas, inte i den ordning
  de byggdes. Om avräkningen av en tidig version skjuts upp och en senare
  version hinner före, tar den senare platsen och den tidiga debiteras. Det
  är sällsynt, och kunden kan som mest hamna 10 credits under noll; resten
  skrivs av.
- Kopplingen från 402 till modalen (`onCreditsRequired` i
  `useBuilderPageController`) har inget eget test. Krokarnas tester visar att
  402 anropar `onCreditsRequired`, och `shell-content.mobile.test.tsx` visar
  att skälet `credits` öppnar modalen.
