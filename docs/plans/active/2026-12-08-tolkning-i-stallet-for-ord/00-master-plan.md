# Tolkning i stället för ordmatchning: masterplan

Status: aktiv. Ersätter planen från 2026-12-03 ("resonerande capability-val",
K1/K2, issue #1908), som aldrig committades. Flaggorna
`SAJTMASKIN_CAPABILITY_PLAN` och `SAJTMASKIN_PROMPT_EXPANSION` och fältet
`capabilityPlan` därifrån finns inte och ska inte byggas; växeln är
`matching` i `config/ai_models/manifest.json` (§5.9).

Utredningen gjordes 2026-12-08 mot `preview` @ `a5d8d5cf3`. Fil:rad i
§3–§5 gäller den committen. Kontrollera mot aktuell HEAD innan du ändrar.
Raderna 23–65 i §4 kommer från två läsande delagenter med stickprov och kan
avvika med några rader (§9).

## Läge

| Etapp | PR | Läge |
|---|---|---|
| 1 | PR-0: två bevisade felträffar bort (rad 23 och 25) | Mergad, #2031 |
| 1 | PR-1: växeln får `shadow` och `interpretation`, `SAJTMASKIN_MATCH_<PUNKT>` och diff-loggaren `[interpretation] diff` | Mergad, #2032 |
| 1 | PR-2: `config/capability-policy.json` (R1–R7, när/inte när per kapabilitet), schema, renderare och täckningstest | Mergad, #2035. Renderas inte i någon prompt vid `keyword`. Rättar också F1 från #2031: en böjd kassa lägger till betalning bara som kassasteget ("gå (vidare) till kassan", "fortsätt till kassan"); negation och borttagning läser alla former |
| 1 | PR-3: schema v2 med validerare och skugga | Mergad, #2040. Staging (`SAJTMASKIN_MATCH_CAPABILITY_DETECTION`, Vercel Preview, gren `preview`): `shadow` sedan 2026-12-09, `interpretation` 2026-12-10, och tillbaka till `shadow` 2026-12-10 17:28 på ägarens ord, eftersom tolkningen slog i tidsgränsen (8 s) i 6 av 8 beslut och då valdes inga förmågor eller byggblock (stagingloggarna 2026-12-10: 6 `Interpretation unavailable: TimeoutError`) |
| 2 | PR-4: tolkningen styr kapabiliteter vid `interpretation`, plus den betalda live-evalen (`npm run eval -- --interpretation-live`) | Mergad, #2068. Live-evalen (43 fall × 3) uppfyller nivå L i §7. Manifestets standard är fortfarande `keyword`, så produktion ändras inte. Växlingen på staging kräver också nivå S (skugga från 30 riktiga byggen) |
| 2 | PR-5: kontrakt och `dataMode` ur tolkningen (`integrationContracts`), sajtanalysens frön blir förslag (`auditCapabilities`) | Mergad, #2073. Båda punkterna står på `keyword`. Uppföljning (skuggan för `auditCapabilities`, `persisted` för en befintlig databas, `data-mode` i loggen) i PR-5b |
| 2 | PR-4b: kampanjens första bygge lämnar briefens tolkning vidare (inget eget tolkningsanrop i handlern), kampanjvägen i live-evalen och nivå S mätt med skuggkörning (§7) | Mergad, #2097. `capabilityDetection` klarar §7 S i skuggkörningen (latensen för punkten ensam på 5 par); alla punkter samtidigt klarar inte latensen |
| 2 | PR-6 | Väntar |
| 3 | PR-9, PR-11 | Väntar |
| 3 | PR-7: briefens `starter` väljer mall och variant, branschen ur briefen | Mergad, #2062. `scaffoldSelection` och `variantSelection` tar emot `embedding`, `shadow` och `interpretation`; `domainInference` `keyword`, `shadow` och `interpretation`. Manifestet oförändrat. Scaffoldlanen räknar `selectedTop1Accuracy` |
| 3 | PR-8: sidor, kvalitet, rörelse och säsong ur brieffälten | Mergad, #2072. Ny punkt `routePlan` (`keyword`, `shadow`, `interpretation`; standard `keyword`); rörelse och säsong under `domainInference` |
| 3 | PR-10: Alinas verktyg och kontext/modell | Mergad, #2067. `alinaTools` tar emot `shadow` och `interpretation`, `alinaContextModel` bara `shadow`; standard `keyword`, ingen beteendeändring |

**PR-4 (avvikelser och gränser):**

- Vid `interpretation` är den prövade tolkningen (`validateInterpretation`) enda källan till kapabilitets-id i `resolve-base.ts`. Första byggets brief och uppföljningens tolkning får schema v2 och policykatalogen; uppföljningen gör ett enda anrop (v2, 8 s som skuggan) i stället för v1. Briefens råa tolkning följer med som kandidat (`interpretationCandidate`, källa `brief`), även från delta-briefen.
- Borta ur beslutet vid `interpretation`: ordkandidaterna (rad 2), vokabulärens tillägg och borttagning (rad 1, 15), init-detektionen och `inferCapabilities` som anropare skickar (rad 4, 5), ordbaserad 3D-uppföljning (rad 14), ordgrinden för 3D vid första bygget och spelordet (rad 13), leverantör ur `relevanceKeywords` (rad 9), formulärordet för inloggning (rad 20), negationsordet för en bifogad video (rad 19) och verbet som öppnar receptkatalogen (rad 8). Spekulativa dossiers (rad 7) räknas ur beslutet, klicken och filerna.
- Kvar som säkerhetsnät (D3): de bokstavliga uteslutningarna (rad 16) och galleriets nej vid första bygget. De kan bara ta bort.
- Citatkravet (S3): hela ord och minst tre bokstäver eller siffror (`isGroundedCustomerQuote`), både i valideraren och i den per anspråk grundade ordern (`readCustomerIntentPerClaim`).
- Leverantörsbyte (F8): ett uteslutet leverantörs-id (`clerk-auth`) är ett veto mot det syskonet, inte mot kapabiliteten. Urvalet nålar det nya syskonet. Kontraktet följer projektets filer tills `integrationContracts` står på `interpretation` (PR-5).
- Säker standard (§5.6, F14): utan tolkning läggs inget till och inget tas bort, receptkatalogen är stängd och bara klick räknas. **Kortet till kunden finns (#2163, ägarens ja 2026-12-10, inom D2):** en mening i turens kvitto (`CAPABILITIES_NOT_ADDED_NOTE` i `turn-summary.ts`), första bygget «Det här är grunden: lägg till funktioner under Byggblock, eller skriv vad du saknar.», uppföljning «Jag kunde inte läsa ut allt du bad om, så nya funktioner lades inte till. Lägg till dem under Byggblock, eller skriv vad du saknar.», och uppföljning där ett klickat block ändå lades till «Jag kunde inte läsa ut resten av det du bad om, så inga andra nya funktioner än de block du valde lades till. Lägg till fler under Byggblock, eller skriv vad du saknar.», med knappen «Välj block» som öppnar Byggblock (`GenerationSurface`). Orsaken (`timeout`, `error`, `unparsed`) sparas i telemetriradens `meta.interpretationFallback` och visas i `/admin/grundval`; den loggas som `fallbackReason` i `[orchestrate] capability_intent` (`safe-default`), även i planläget, och `[interpretation] decision` loggas som förut. En undantagen tur (nästa punkt) får inget kort. Ordmatchning som reserv och tidsgränsen är oförändrade.
- Alina: vid `interpretation` är hennes katalog-id ingen andra kanal; motorn tolkar hennes `originalCustomerPrompt` själv. `references.interpretation` (sparar ett anrop) görs med Alinas verktyg (PR-10).
- Turer som hoppar över kundtolkningen med avsikt behåller dagens väg (`interpretationExempt`, `skipsCustomerInterpretation`): godkänt förslag och andra tekniska turer, plan-fortsättning och bevarad payload utan kundens egen order, bekräftad hero, accepterat byggblock, byggblockets referensinstruktioner och sajtanalysen (så länge `auditCapabilities` inte står på `interpretation`, PR-5). Den säkra standarden gäller en tolkning som misslyckas, inte en som aldrig körs (F1 på #2068).
- Klick vinner även på syskonnivå: ett klickat syskon (`supabase-auth`) blir leverantören och nålas sist, så det vinner över modellens leverantör och modellens veto (F2). Ett leverantörsveto kräver kundens citat precis som annan uteslutning; annars loggas `<förmåga>:ungrounded_provider_veto` (F3).
- Rad 3 delvis: flaggor med dossier följer de valda id:na; flaggor utan dossier (rörelse, diagram, premium) läses fortfarande ur modellens egna beskrivningar av de valda anspråken, aldrig ur kundens text. Briefens fria `requestedCapabilities` väljer aldrig vid `interpretation`.
- Skuggloggen räknar inte längre Alinas katalogval som ordträff (påverkan 1, fynd efter #2040).
- Live-evalen: F9 ("Ta bort kartan", har karta) ger ingen `remove` i 0/3 körningar. Modellen lägger borttagningen som `structuralEdits`, som instansregeln säger, och dagens väg gör samma sak. Förväntan i §7 (`excluded: map-display`) och instansregeln motsäger varandra; inte avgjort.

**PR-5 (avvikelser och gränser):**

- `integrationContracts` läser beslutet som `capabilityDetection = interpretation` fattar. Utan beslut (punkten `keyword` eller `shadow`, eller en sajtanalys på dagens väg) gäller dagens kontrakt oavsett värde. Ordning på staging: först `capabilityDetection`, sedan `integrationContracts`.
- En leverantör blir kontrakt när tolkningen valt den: leverantörsdossiern (`providers`), eller ett grundat namn ur `references` under en vald kapabilitet som saknar vald dossier (Swish, Google Analytics, Prisma; regelns mönster körs på namnet, aldrig på prosa). Ett leverantörsveto negerar syskonet. Inget mönster körs på briefens prosa, och inget från/till-mönster avgör ett byte.
- `dataMode` ur tolkningen. Schemat har inget citat för fältet, så valideraren släpper igenom `persisted` bara med en vald `database` (annars `data-mode:ungrounded`, som också syns i skuggloggen). "Portal", "spara" och "konto" ger alltså ingen databasstandard längre. En databas som projektet redan har (ett valt ärvt databaskontrakt eller projektets egna leverantörsbevis) behåller `persisted` vid en neutral uppföljning; bara en grundad borttagning tar bort den.
- Kvar som säkerhetsnät (D3): en negerad leverantör i kundens order, negationsvakterna för inloggning, betalning och backend och den visuella uppföljningen (de läser som i dag ordern och briefens text). De kan bara ta bort. Kundens nej till en leverantör prövas före tolkningens val, så varken modellens leverantörsdossier eller ett namn i `references` tar tillbaka det kunden sagt nej till ("Build login, but do not use Clerk" ger inloggning utan vald leverantör, och Clerk-dossiern väljs inte).
- Ärvda kontrakt och projektets bevis gäller som förut. F8 är rättad hela vägen: kontrakt och dossier följer det valda syskonet.
- `auditCapabilities = interpretation`: analysen sår inga kapabiliteter ur sina ord, varken i briefens kontext eller i briefen. Bara tillsammans med `capabilityDetection = interpretation` (annars, och vid en teknisk eller bevarad tur, sås fröna som vid `keyword`, så de aldrig tappas) går analysbygget genom beslutet; utan kundorder att citera väljs inget, och fröna blir högst två förslag där policyn tillåter förslag. Förslagen syns inte för kunden förrän komposerns kort finns (PR-9), så punkten bör stå kvar på `keyword` eller `shadow` tills dess.
- Skugga för båda punkterna: `[interpretation] diff` med `förmåga:providerKey` och `data-mode` (kontrakten) eller fröna som skulle släppas (analysen). Analysens skugga loggar bara när `interpretation` verkligen skulle släppa fröna (`capabilityDetection = interpretation` och ingen teknisk eller bevarad tur). Inget extra modellanrop.

**Så byggs växeln (PR-1, avvikelse från §5.9):** en punkt tar bara emot de
värden den har kod för. `getInterpretationMode` ger `keyword` för `shadow`
och `interpretation` tills punkten kopplats, och env-nyckeln
`SAJTMASKIN_MATCH_<PUNKT>` registreras i `config/env-policy.json` först i den
PR som kopplar punkten (PR-3 för `capabilityDetection`). De nya punkterna i
§5.9 (`integrationContracts` m.fl.) läggs till i `MATCH_POINTS` i sina egna
PR:er, inte i förväg.

**Policyn (PR-2, avvikelser från §5.4):** briefen och Alinas katalogblock
(#2026) får inte renderingen i PR-2; regelsträngen i `site-brief-generation.ts`
gäller vid `keyword`. Utöver de fem fälten har varje post `rules` (vilka av
R1–R7 som gäller särskilt), som i 3 dec-planens skiss.

**Skuggan (PR-3, avvikelser från §5.2–§5.5 och §6):**

- Tolkningen flyttas inte före delta-briefen i `handler.ts`; flytten hör till
  PR-6, där `turn` får styra turtyp.
- Schema v2 gäller bara kundintention-anropet (`tryGenerateCustomerIntent`),
  inte briefens schema. Briefens tolkning läses som v1 (bara tillägg).
- Sajtens nuläge (SITE NOW) innehåller bara kapabiliteter med leverantör ur
  filerna, inte sidor eller läge.
- Kandidaten följer med i codegen-uppföljningar och i första bygget, men inte i
  planläget.
- `requiresExplicitAsk` prövas genom citatkravet: ett anspråk utan citat ur
  kundens text väljs aldrig. `suggestable` avgör om det blir ett förslag eller
  faller bort.
- Skuggan är ett eget modellanrop (granskningen S1). Dagens v1-anrop är
  detsamma i `shadow` som i `keyword`. v2 körs parallellt med egen timeout
  på 8 s, och ett fel där når aldrig bygget. Turen väntar högst 8,5 s
  från v2:s start (S1-H). Det kostar ett extra tolkningsanrop per bygge i
  `shadow`. Sedan F30 skrivs anropet i `llm_usage` som Sajtmaskins
  egenkostnad (fas `shadow`, `customer_interpretation_shadow`), en rad per
  anrop utan `version_id` och utan `claimKey`, så det aldrig når kundens
  debitering (S1-B). Raden `[customer-intent] shadow usage (not billed)`
  loggas också.
- Granskningen S3 (citatet godtog vilken delsträng som helst) är rättad i
  PR-4: hela ord och minst tre bokstäver eller siffror.

**Startmallen (PR-7, avvikelser från §5.3, §5.9 och §6):**

- `starter` frågas bara när `scaffoldSelection` eller `variantSelection`
  lämnar dagens väg i Scaffold: Auto (aldrig vid klick, Scaffold: Av eller
  mallbygge). I `interpretation` är det ett fält i **samma** init-anrop som
  briefen. I ren `shadow` är briefanropet exakt som i `keyword` (samma
  systemprompt, schema och brief), och `starter` kommer ur ett eget anrop
  bredvid med samma beställning, Byggval och katalogen men utan den
  keyword-rankade variantlistan (cirka 2–4k indatatoken, skrivs i
  `llm_usage` som egenkostnad, fas `shadow`, `brief_starter_shadow`). Så snedvrider skuggan varken briefen den mäter eller
  starterns jämförelse med dagens val.
  Fältet heter `scaffoldId`/`variantId`/`reason` (katalog-id:n); schemat tar
  fri text och koden validerar, så ett påhittat id ger reserven, inte ett fel.
- `SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH` slås ihop som alias i
  `isScaffoldKeywordMatchDisabled()`: `interpretation` stänger keyword-valet,
  det gamla `off` gör detsamma. Aliaset tas bort i PR-11.
- Varianten ur tolkningen gäller bara första bygget. Restyle i en uppföljning
  (`turn` med `variantId`) hör till PR-6.
- I `interpretation` får en brief som väljer starter ingen keyword-rankad
  variantlista, och reserven läser inga ord ur beställningen: embeddings för
  mallen (intent-baseline utan dem); variantväljaren räknar briefens bransch
  (annars `general`) och strukturerade stil- och tonord (brief, Byggval).
  En manuell mall behåller dagens väg.
- Gratis eval: ett fall i `data/scaffold-eval/prompts.json` kan bära en
  inspelad `starter`; utan inspelning mäter `interpretation` reserven
  (lokalt 2026-12-09: `selected_top1` 98,46 %, ett fel: `photoshop_02`).

**Sidor och byggbudget (PR-8, avvikelser från §4 rad 26, 28, 39, 45):**

- Rad 26: i `interpretation` (bara första bygget) läses inte sidordlistorna
  i `route-patterns.ts`, och sidnamnsfraserna (`extractExplicitNamedPages`)
  lägger inte till sidor. Sidorna kommer ur briefens `pages`, Byggvals
  sidantal och bokstavliga `/sökvägar` i beställningen. En briefsida som
  beställningen namnger behåller takundantaget för namngivna sidor (upp till
  åtta). Sidantal ur texten ("3 sidor") och
  ensidesorden ligger kvar oförändrade (ett uttryckligt antal, ingen
  sidordlista); de tas med i PR-6 eller PR-11. Utan briefsidor blir planen
  startsidan plus mallens standardsidor.
- Rad 26, tillägg 2026-12-10 (#2165, första bygget en sida): en hemsidas
  första bygge gör en sida när kunden inte valt antal, och övriga sidor sparas
  som förslag. Ett sidantal ur texten läses exakt som förut
  (`detectExplicitPageCount`) och stänger av standarden i alla lägen.
  `route-plan/first-build-page-scope.ts` avgör bara om kundens ord ändå ber om
  sidor (`customerAskedForPages`). Ramarna: «flera/fler/separata/egna sidor»,
  «flersidig», «undersida», «egen/separat sida», «lägg till … sida», «add …
  page», och en sida om ett ämne: «sida för/om/med/till X», «sidan X»,
  «X-sida»/«kontaktsidan» och «X sida»/«X page». X är högst tre ord, så en ram
  når aldrig in i nästa. Ramarna är cirka 41 ramord (mängdord, «egen»-ord,
  «lägg till», prepositioner och sidformer); någon ämneslista utöver
  `WEBSITE_ROUTE_PATTERNS` på den här raden finns inte, och ämnet prövas bara
  mot dem. `customerAskedForPages` läses bara där sidorden läses
  (`promptPages`, alltså `keyword` och `shadow`). I `interpretation` är den
  förbigången, och standarden gäller där också. Skuggans `route:`-diff visar
  skillnaden. En fras som ramarna eller mönstren missar («Sidan för
  priserna», «en sida för bokning», «sidorna ska vara: Start, Schema, Priser,
  Kontakt») behåller standarden: med en brief sparas sidan som förslag, utan
  brief planeras den inte, som på `preview`. Kända begränsningar, som på
  `preview`: ett antal som inte gäller sajten («vi har 5 sidor erfarenhet»)
  läses som sidantal i alla lägen, och i `keyword` och `shadow` stänger «en
  enkel sida med våra tjänster och priser» av standarden och ger tre till fyra
  sidor. Båda löses av tolkaren. Mejllänkens valda delar blir hela avsnitt på
  startsidan: ruttplanens Why-rad, rubriken och raden per del säger hela
  avsnitt. Raden om korta avsnitt, Why-radens «short sections» och briefens
  korta extra avsnitt gäller bara byggarens eget första bygge, där ruttplanen
  själv valde sidorna. Kundens sidönskemål och sidantal i fri text ska komma
  ur tolkarens fält i PR-6 eller PR-11, och då tas filen bort.
- Rad 28: `QUALITY_PREMIUM_KEYWORDS` läses inte; `qualityBar` och Byggvals
  komplexitet styr som i dag.
- Rad 45: prompt-orkestreringens strategi (komprimering av långa prompter)
  behålls. Det som ändras är att komplexitetspoängens bonus i kontextpolicyn
  inte räknas; briefens `qualityBar`, `motionLevel`, sidantal och Byggvals
  komplexitet bär vikten. Poängen blandar struktur (rader, punkter, rubriker,
  länkar, bilagor) med design- och kravordlistor och finns bara som summa, så
  hela bonusen faller, även strukturdelen. Strukturen styr fortfarande
  orkestreringens strategi. Skuggans `context:`-diff visar vad det kostar.
- Rad 39 ligger under `domainInference`: briefens `motionLevel` (annars
  balanserad) och bara briefens `seasonalHints`. Strikta "static"-ord vinner
  inte längre över briefen, och `includes("jul")` (träffar "juli") läses inte.
  Bara första bygget: i en uppföljning är briefen återläst och tolkar inte
  den aktuella instruktionen ("inga animationer"), så dagens väg gäller där
  till PR-6.
- Rad 43 (sv↔en-hint i embeddingfrågan) behålls: embeddings är mallens reserv.
- Skuggloggen för `routePlan` kommer två gånger per bygge (sidplan och
  budget) med id:n `route:`, `quality:` och `context:`. Budgetskuggan räknas
  på den tolkade sidplanen (`planRoutesWithShadow`), så den visar budgeten som
  `interpretation` faktiskt skulle välja.

**Alinas punkter (PR-10, avvikelser från §4.4 och §6):**

- `alinaTools` täcker rad 56 och 58. I `interpretation` hoppas genvägen över
  bara där Alina har verktyget själv (`search_web`, `check_domain`): inloggad
  ägare i en egen builderchatt med version, inte röstspåret. Där hon saknar
  verktyget (röstspåret, bubblan utanför byggaren) ligger genvägen kvar.
- `alinaContextModel` (rad 60, 61, 63) tar bara emot `shadow`. Modellvalet
  (H23) byts sist (D10), och kontexten följer med modellvalet i samma punkt.
  Skuggan räknar en hälsning som "ingen kontext" på båda sidor, eftersom
  kontextblocket hoppas över för hälsningar.
- Utanför PR-10: rad 57 (verbet öppnar bara en väljare i klienten; läsningen
  kräver kundens klick), rad 59 (`review_site` finns inte), rad 62 (kräver
  `turn.kind`, PR-6/PR-9). Klientens egna ordvägar (komposern,
  `resolveOpenClawReadTask`) läser inte växeln; servern bestämmer.

Öppna PR:er som planen bygger vidare på men inte förutsätter: #2025–#2027
(Alinas verktyg). PR-4 och senare tar ställning till dem när de är mergade.

## Beslut (Jakob 2026-12-08)

| Beslut | Innebörd |
|---|---|
| D10 | Ja till etapp 1 (PR-0 till PR-3). Etapp 2 och 3 kräver skuggdata från minst 30 byggen och en live-eval |
| D1–D9 | Beslutade enligt rekommendationen i §8. D1 (ägarbeslutet 2026-12-03 om att ordträffar kompletterar tolkningen upphävs) träder i kraft först i PR-4, efter skugga och live-eval. Fram till dess gäller 2026-12-03 |
| PR-0 | `"\\bcheckout\\b"` i Stripe-regeln och "en adress ensam ger karta" i sajtanalysen tas bort utan ersättning |

Registerrad: [`docs/decisions/README.md`](../../../decisions/README.md),
2026-12-08 "Byggmotorn / tolkning i stället för ordmatchning".

## 1. Kort svar: hur gör vi allt tolkat?

- **Inget nytt steg behövs.** Två LLM-anrop tolkar redan kunden: serverns brief vid första bygget (`tryGenerateServerAutoBrief`, tak 70 s) och kundtolkningen vid uppföljning (`tryGenerateCustomerIntent`, 8 s). Planen gör dem till **den enda beslutsfattaren per tur**. De lämnar en strukturerad tolkning med kapabilitet, operation (lägg till/ändra/behåll/ta bort), leverantör, turtyp, sidor och startmall. Varje beslut har ett citat ur kundens text och en svensk motivering.
- **Alla 65 ordställen** (tabell §4) läser sedan tolkningen i stället för att matcha ord. När Alina startar bygget skickar hon samma struktur. Servern prövar den mot samma validerare, och motorn behöver då inte tolka en gång till.
- **Det viktigaste som saknas i dag:** uppföljningstolkningen ser bara kundens mening, inte vad sajten redan har. Därför finns ordvägarna kvar, t.ex. punkt 15: "ändra bokningsformuläret" behöver ordet för att behålla bokningsdossiern. Lösning: ge modellen sajtens nuläge ur filerna och låt den svara `modify booking`.
- **Reservväg utan ord:** svarar inte tolkningen ändras inget urval. Inget läggs till, inget tas bort, inga nya integrationer. Kunden får ett kort. Skydden finns kvar men utan ord:
  - WebGL: 3D kräver ett citerat, uttryckligt beslut eller ett klick.
  - Kostnadstaken finns kvar.
  - Debiterade byggen startar bara på Skicka eller ett kort.
- **Utrullning:** befintlig växel per matchningspunkt (`config/ai_models/manifest.json` `matching`) får lägena `shadow` och `interpretation`. Planen är 12 små PR:er mot preview, cirka 60 USD agentarbete plus 5–10 USD betald live-eval. Driftkostnad: cirka +0,01–0,03 USD per första bygge och +0,002–0,01 USD per uppföljning, med +1–6 s latens.

**Antal ställen (65 grupperade rader, en rad kan rymma flera listor):**

| Klass | Betydelse | Antal |
|---|---|---|
| A | väljer kapabilitet, dossier, leverantör, mall eller åtgärd | 27 |
| B | väljer väg eller läge (vem svarar, turtyp, stage) | 12 |
| C | väljer kontext eller modell | 9 |
| D | bara sortering, rankning eller hint | 6 |
| V | vakt som bara kan neka eller ta bort (tillagd klass) | 11 |

## 2. Vad räknas som ordstyrning, och vad får finnas kvar

**Ska bort:** ord, regex, nyckelordslistor eller delsträngar i kundens text eller i LLM:ens prosa som lägger till, väljer eller öppnar något. Det gäller kapabilitet, dossier, leverantör, mall, variant, sida, turtyp, stage, kontext, modell, åtgärd eller medgivande.

**Är inte ordstyrning och får finnas kvar** (föreslås; se beslut D3):

| Typ | Exempel | Varför det inte är tolkning av betydelse |
|---|---|---|
| Grundning | modellens citat måste finnas ordagrant i ordern (`readCustomerIntentForPrompt`, `customer-intent.ts:138-168`) | Kod kontrollerar modellen, inte kunden |
| Exakta token | dossier-id från Byggblock, URL, e-post, telefon, filsökväg, felkod `TS2345` | Formatparsning, ingen betydelse |
| Utdatavakt | faktavakten mot påhittade nummer, rensning av bokningsord i briefen när bokning är bortvald (`design-exclusions.ts`) | Kontrollerar LLM:ens text mot ett redan fattat beslut |
| Rankning där en LLM sedan väljer (D) | receptkatalogens ordning (`ui-recipe-discovery.ts`) | Ordningen avgör inget; kan bytas mot embeddings senare |
| Stopp- och nej-vakter (V) | "stopp", "ändra inget" | Kan bara stoppa, aldrig starta. **Jakob beslutar (D3)** |

## 3. Läget i dag (verifierat mot koden)

| Fråga | Svar | Bevis |
|---|---|---|
| Finns 3 dec-flaggorna? | **Nej.** `SAJTMASKIN_CAPABILITY_PLAN`, `SAJTMASKIN_PROMPT_EXPANSION`, `capabilityPlan` och `config/capability-policy.json` saknas. Bara `SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH` finns | `git grep` på a5d8d5cf3 |
| Finns en växel att bygga på? | **Ja.** `matching` i `config/ai_models/manifest.json:910-917` (`followUpIntent`, `capabilityDetection`, `scaffoldSelection`, `variantSelection`, `domainInference`), läst av `getMatchStrategy` (`src/lib/ai-models/load-manifest.ts:546-595`). Bara `followUpIntent` är kopplad. En LLM-klassare finns men står på `keyword` (`follow-up-intent-router.ts`). Env-överstyrningen `SAJTMASKIN_MATCH_FOLLOW_UP_INTENT` finns för den punkten | läst |
| Vad ser tolkaren? | Bara `- id: etikett` (`customer-intent-capabilities.ts:57-61`) och engelska regler (`customer-intent.ts:71-87`). Ingen "när", kostnad eller risk. Uppföljningstolkaren får **bara** kundens text (`site-brief-generation.ts:1031-1045`) | läst |
| När tolkas inte kunden alls? | Tekniska prompter, hjältebekräftelse, registerblock, planfortsättning (`handler.ts:964-977`), sajtanalys (`create-chat-stream-post.ts` ca rad 578), timeout efter 8 s. **En enda ogrundad citatrad fäller hela tolkningen** (`customer-intent.ts:157`). Då avgör orden | läst |
| WebGL-skyddets verkliga orsak | Deep Brief-*modellen* valde `visual-3d` på stämningsord som "cinematic" (`capability-prompt-filter.ts:89-93`). Ordgrinden skyddar alltså mot modellen | kommentar i koden |
| Promptexpansion (3 dec §3.8) | **Gjord i annan form** (H09): `briefExpansionSchema` (`site-brief-generation.ts:192`) styrs av längd, inte ord, och regeln "Add no `requestedCapabilities` … because of this expansion" (`:545`). Faktavakten i kod och märkningen `fact/assumption/needs-user` finns inte | läst |
| Sedan 3 dec | H05: nakna "form/formulär" väljer inte Resend (`capability-inference.ts:395-`), och sajtanalysen kräver formulärord (`audit-handoff.ts:599-605`). **Kvar:** närhetsmönstren för 3D ("hamburgare … över", `follow-up-capability-vocabulary.ts:111-112`), "schema" → databas (`capability-inference.ts:354`), "konto/register" → inloggning (`:363`), "faller/fysik" → 3D (`:342`, `:537`) | läst |
| Gratis eval i dag | `npm run eval` PASS 10:38: followup PASS, scaffold 65 fall, keyword_top1 100 %, semantic_top1 100 %. **Scaffoldlanens godkänt räknas på `keywordTop1Accuracy`** (eval-README) | körd |

**Öppna PR:er (ingen mergad):**

| PR | Vad | Relation till planen |
|---|---|---|
| #2027 (head b58f8b20c) | Punkt 14: karusell/3D släpps bara på planerarens val eller filbevis när tolkning finns. Punkt 16: receptverktyg via `plannerRequestsNewUi`. Ordet gäller kvar i reservvägen | Rätt riktning. Merga först. PR-4 och PR-7 tar bort ordet i reservvägen |
| #2026 (head 9fe0a87f7) | B3: Alinas katalogval (`references.capabilities`) går in i samma kanal som ordträffarna (`keywordAddedIds`). B4: blockkälla. Buggen i `filterBuildOrderSourceImages` är redan rättad på grenen (commit `efe2521eb`, buggfixkörningen) | Rätt riktning. I planen blir Alinas val anspråk i tolkningen, inte ordkanalen (PR-4) |
| #2025 | B1/B5: Alina väljer `search_web`, `read_source_page` och `check_domain` själv. **Ordgrindarna finns kvar** som "kundens genväg" (`alina-domain-advice.ts`, `source-page.ts`) | PR-11 tar bort genvägarna |

**3 dec-planen: vad gäller fortfarande?**

| Del | Bedömning |
|---|---|
| Katalog och regler i en fil (`config/capability-policy.json`), renderad ur dossiermanifesten | **Gäller.** Behovet är oförändrat |
| `capabilityPlan` med include/exclude/suggest | **Ändras:** utöka det befintliga anspråksschemat (operation, leverantör, motivering) i stället för en parallell lista |
| Ordträffar som "möjliga signaler" till modellen | **Avråds nu.** Jakobs regel är att ord inte ska styra, inte heller vad modellen tittar på. Träffarna drar dessutom modellen åt fel håll ("hamburgare … över" → 3D). Recall säkras i stället med katalogens "när" och med eval |
| Smal ordbaserad reserv (stacknamn, leverantörsnamn) | **Ersätts** av säker standard utan ord (§5.6) |
| Flaggorna `SAJTMASKIN_CAPABILITY_PLAN`/`_PROMPT_EXPANSION` | **Ersätts** av `matching`-växeln (ingen parallell flagga) |
| Promptexpansion | **Gjord** (H09). Faktavakten i kod är kvar som eget ärende, utanför detta uppdrag |
| Sajtagent: katalogblock och `references.capabilities` | **Gjort i #2026** (ej mergad) |
| Scope | **Breddas:** 3 dec tog bara kapabiliteter. Jakobs regel omfattar även väg, läge, kontext, modell, mall, sidor och medgivande |

## 4. Inventering

**Teckenförklaring**

| Kolumn | Värden |
|---|---|
| Kl | A, B, C, D eller V enligt §1 |
| Status | **#2027**/**#2026**/**#2025** = åtgärdad i öppen PR (ej mergad). **del.** = delvis åtgärdad tidigare. **orörd** = inget gjort |
| Kost (kostnad för den tolkade ersättningen) | **0** = ingår i befintligt anrop. **+in** = mer input i befintligt anrop. **+1** = ett litet extra anrop i vissa turer. **−** = sparar |
| Verif | **O** = offline-test (gratis, CI). **E** = gratis eval-lane. **S** = skuggläge med diff-logg. **L** = betald live-eval |

Tolkningsfälten (`requested[]`, `turn`, `starter` m.fl.) beskrivs i §5.3. "Säker std" = reservvägen i §5.6.

### 4.1 Kapabiliteter och dossiers i byggmotorn (punkt 11–18 och angränsande)

| # | Var (fil:rad) | Vad orden avgör | Kl | Varför det finns | Status | Risk om det bara tas bort | Tolkad ersättning | Kost | Verif |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `follow-up-capability-vocabulary.ts:100-588` (33 poster), `follow-up-capability-detection.ts:386-433`, add-verb `:173-188`, init öppnar grinden `:428` (punkt 11) | Kapabilitets-id ur kundens text | A | Plan 06 (2026-04-24): tolkningen missade. Reservväg | orörd (C-11) | Utan tolkning får bygget inga kapabiliteter | `requested[].capability` + `operation`; reserv = säker std | 0 | O, S, L |
| 2 | `orchestrate/customer-intent.ts:110-125` + `resolve-base.ts:235-246` `resolveKeywordCapabilityCandidates` (punkt 12) | Lägger till kapabiliteter tolkningen missat | A | **Ägarbeslut 2026-12-03** | orörd; #2026 lägger Alinas val i samma kanal | Recall sjunker om tolkningen missar | Tolkningen ensam, med bättre katalog (`whenToUse`). Kräver beslut D1 | 0 | S, L |
| 3 | `capability-inference.ts:255-460` (`RULES`), `:537` fysik → 3D, `:551` kalender → forms; `capability-dossier-bridge.ts:8-39` (punkt 13) | Flaggor → dossier. Med tolkning körs reglerna på modellens egna beskrivningar (`customer-intent.ts:157`), utan tolkning på kundens text (`resolve-base.ts:256-257`) | A | Före LLM-eran (P26) | del. (H05) | Flaggor utan katalog-id (motion, charts, premium, appShell, dataUI, parallax) tappar källan → promptblock och tung kontext saknas | Flaggorna får katalog-id eller briefens fält (`motionLevel`, `qualityBar`); `needsCharts` → `dashboard-charts` | 0 | O, E, S |
| 4 | `create-chat-stream-post.ts:505-507` | `inferCapabilities` + init-detektion → `requestedDossierCapabilities` (gäller när tolkning saknas) | A | Reserv | orörd | Som 1 | Tas bort; säker std | 0 | O |
| 5 | `follow-up-orchestration-input.ts:258` | `inferCapabilities(message)` vid uppföljning → matcher | A | Historik | orörd | Mallmatchning i uppföljning saknar signal | Tolkningens anspråk | 0 | O |
| 6 | `capability-prompt-filter.ts:86-96` (punkt 14) | Karusell och 3D släpps bara vid ordträff | V | **WebGL-krascher** (kontextförlust, CSP) när Deep Brief valde 3D på "cinematic" | **#2027** (med tolkning; ord kvar i reserv) | Kraschrisken kommer tillbaka | 3D/karusell kräver anspråk med grundat citat, klick eller filbevis (§5.7). Reserv: ingen 3D | 0 | O, L |
| 7 | `resolve-base.ts:304-324` spekulativa dossiers (`requiresOrderEvidence`, 14 poster), karta `:315`, init-3D `:321-324` (punkt 15) | Stryker dossiers utan ordträff | V | Stoppa brief-spekulation. Ordträffen bär även ändringar av befintlig funktion | orörd (C-15) | **"Ändra bokningsformuläret" tappar bokningsdossiern** | `operation: "modify"` + sajtens nuläge i prompten (§5.4); validatorn kräver filbevis | +in | O, S, L |
| 8 | `resolve-base.ts:911-917` (punkt 16) | Receptkatalog i uppföljning på "lägg till/add/insert" | B | Kostnad (katalogen bara när ny UI) | **#2027** (verb kvar i reserv) | Ny sektion utan katalog | `turn.addsUi`; reserv: katalog stängd | 0 | O, S |
| 9 | `dossiers/select.ts:198-226, 340-361` (`relevanceKeywords` i 5 manifest, `providers`, dossier-id), `:351-359` "jämför", `:241-264` Supabase-närhet, `:274-283` negation (punkt 17) | Leverantör inom kapabilitet (t.ex. `supabase-auth` före `clerk-auth`) | A | "Precision over recall"; miss → standardleverantör | orörd (C-17) | "Supabase-inloggning" blir Clerk | `requested[].provider` (dossier-id; syskonen syns i katalogen). `contractProviderKey` vinner redan (`:313-319`) | +in | O, S |
| 10 | `scaffolds/matcher.ts:49-216, 393-461`, `keyword-banks.ts`, butik/spel-boost `:174-178, 412-421` (punkt 18) | Startmall | A | Historik; embeddings konkurrerar (`:603-626`) | orörd (C-18); env-av finns | Fel startmall ger fel sajt | `starter.scaffoldId` ur mallkatalogen (10 mallar). Reserv: embeddings (semantik, inte ord), sedan avsiktsbas | +in | E, S |
| 11 | `scaffold-variants/matcher.ts:167-228` (nyckelord, mörk/ljus), `:282, 323-339` "byt variant till X", `:353` | Variant | A | "Precision före recall" | orörd | Fel stil | `starter.variantId` (init), `turn.kind = "restyle"` + `variantId` (uppföljning). Byggvalets klick vinner | +in | E, S |
| 12 | `domain-inference.ts:162` `inferDomain` + `config/domain-rules.json`, `guidance-resolvers.ts:463` | Branschprofil → variant och guidance | A | H08 | del. (briefens `domainProfile` vinner i guidance) | Fel branschguidning | `brief.domainProfile` överallt; sparas för uppföljning | 0 | O, E |
| 13 | `playable-game-intent.ts:18-32` → mall-boost och `orderedGame` (`resolve-base.ts:218, 226`) | Spel | A | Ämne ≠ funktion | orörd | Spelbeställning missas | `requested: interactive-game` med citat | 0 | O, L |
| 14 | `orchestrate/follow-up-3d.ts:10-116`, `prompt-negation.ts:249` | 3D lägg till/ändra/ta bort i uppföljning | A | WebGL | orörd | 3D-ändring missas | Anspråk med `operation` på `visual-3d`, `structuralEdits kind:"visual-3d"` (finns) | 0 | O, L |
| 15 | `follow-up-capability-removal.ts:116-320` (bara utan tolkning, `resolve-base.ts:261`); `pre-generation-contracts.ts:224` `resolveProviderSwitchRemovedCapabilities` (alltid i uppföljning, `resolve-base.ts:273-276`) | Ta bort kapabilitet; leverantörsbyte | A | Historik | orörd | "Byt från Clerk till Supabase" missas | `excluded[]` + `requested[].provider` | 0 | O, S |
| 16 | `orchestrate/customer-intent.ts:70-79` `detectLiteralCustomerExclusions`, `:51-62` global videouteslutning | Uteslutningar, även över tolkningen (`resolve-base.ts:223`) | V | "Conservative guard … when the model is unavailable" | orörd | Ett nej kan missas om modellen missar det | `excluded[]` (finns). Behålls som säkerhetsnät tills skuggan visar 0 överstyrningar (D3) | 0 | O, S |
| 17 | `orchestrate/customer-intent.ts:171-184` `filterRecipesForCustomerExclusions` | Recept vars *namn* matchar en uteslutning | D | Utesluten funktion ska inte dyka upp via recept | orörd | – | Receptmetadata får `capability`-tagg (katalog, inte kundtext) | 0 | O |
| 18 | `resolve-base.ts:199` + `dossier-id-request.ts:62` | Exakt dossier-id i texten | A | Byggblock skickar `(id: …)` | orörd | – | Byggblock skickar id som strukturerad meta (klick) | 0 | O |
| 19 | `resolve-base.ts:962-966` | Bifogad video → `video-embed`, om inte negerad | V | Bilaga = val | orörd | – | Bilagan (klick) + `excluded[]` | 0 | O |
| 20 | `capability-inference.ts:572` `hasOnlyAuthenticationForms` (`resolve-base.ts:946`) | Inloggningsformulär ≠ kontaktformulär | V | Resend ska inte väljas för inloggning | orörd | – | Anspråkets kapabilitet skiljer dem | 0 | O |
| 21 | `prompt-negation.ts:106-249` (delat bibliotek) | Negationsfönster för alla ovan | V | – | orörd | – | `excluded[]`. Biblioteket behålls bara för validerare och vakter | 0 | O |
| 22 | `app/demo/builder/canvas/inspect-init.ts:75` | /rosa- och Studio-planens dossiers | A | Samma kedja som byggmotorn | orörd | – | Planens dossiers ur briefens anspråk | 0 | O |

### 4.2 Kontrakt, sajtanalys, sidor, turtyp och policy

| # | Var (fil:rad) | Vad orden avgör | Kl | Varför | Status | Risk om borttaget | Tolkad ersättning | Kost | Verif |
|---|---|---|---|---|---|---|---|---|---|
| 23 | `pre-generation-contracts.ts:54-71, 443-518` + `manifest.json:484-721` `matchPatterns` (t.ex. `"\\bcheckout\\b"` → Stripe, `:650`) | Integrationskontrakt (nycklar, integrationsscope) ur kundtext **och briefens prosa** | A | "Invariant (preview-first)" | del. (PR-0: `checkout` borttaget ur Stripe-regeln; PR-2: böjd kassa bara som "gå/fortsätt (vidare) till kassan") | Ingen F3-kontraktsplan när kunden ber om Stripe | `requested[]` med `capability: payments` och `provider: stripe` → kontrakt. Aldrig ur briefens prosa. Öppet till PR-4 (granskningen av #2035): imperativet "Gå till kassan och betala" om en fysisk kassa ger Stripe (N2), och presens ("Kunden lägger varor i varukorgen och går till kassan") ger ingen betalning på ordvägen sedan PR-0. Tolkningen avgör båda | 0 | O, S |
| 24 | `pre-generation-contracts.ts:313-343, 925` | `dataMode = persisted` på "save", "portal", "crm" → databasstandard | B | Datapersistens | orörd | – | `interpretation.dataMode` med citat | 0 | O, S |
| 25 | `audit-handoff.ts:599-622` | Sajtanalysen: formulär → `contact-form`; galleri; **en adress ensam → karta**; `includes("boka")` → bokning | A | H05 (formulär) | del. (H05; PR-0: adressen ger ingen karta och läses inte som ord) | Analyserade funktioner följer inte med | Analysfakta går in i briefen (`auditContext`), som avgör. Hårda integrationer ur en analys blir bara förslag | 0 | O, S |
| 26 | `route-plan/route-patterns.ts:30-90` → `planning-helpers.ts:1073-1087`, namngivna sidor `:596-690`, sidantal `:891-936`, lägg till sida `:314-316` (borttagning `:274-310` = V); `route-plan/first-build-page-scope.ts` (#2165: ber kundens ord om sidor trots första byggets en sida, ämnet bara ur `WEBSITE_ROUTE_PATTERNS`; förbigången i `interpretation`, tas bort i PR-6/PR-11) | Obligatoriska sidor (`/booking`, `/work`, `/login` …), ASCII `\b` | A | Union med briefen | orörd | Sidor saknas | `brief.pages` (finns), `turn.pages.add/remove` | 0 | O, E |
| 27 | `build-spec/policy-inference.ts:134-188` `inferChangeScope` + `prompt-patterns.ts:22-150` | `changeScope` → snabb verifiering (`:322-327`), lätt kontext (`:332-365`), recept, finalize-policy | B | Kostnad och fart | orörd | Lätt kontext eller snabb verifiering på fel tur | `turn.kind` | 0 | O, E, S |
| 28 | `policy-inference.ts:120-132, 290` `QUALITY_PREMIUM_KEYWORDS` | `qualityTarget = premium` (större budget) | C | Kvalitet | orörd | – | `brief.qualityBar` (finns) + Byggval `complexityHint` (klick) | 0 | O |
| 29 | `prompt-patterns.ts:106, 156` `TARGETED_REPAIR_PATTERNS` (`resolve-base.ts:72, 920`) | Riktad reparation: frys recept, normal kontext | B | A4 | orörd | – | Maskinturer bär redan meta; kundtur → `turn.kind = "repair"` | 0 | O |
| 30 | `own-engine/follow-up-clarification.ts:335-383` `classifyFollowUpIntent` | Turtyp (redesign, capability-add, refine, neutral) | B | QW-3 | orörd; LLM-klassare finns men är av | Delta-brief, mallupplåsning och recept på fel tur | `turn.kind` (samma anrop; tolkningen måste flyttas före delta-briefen i `handler.ts:758-813`, PR-6) | 0 | O, S |
| 31 | `follow-up-clarification.ts:233-275` `shouldIgnorePersistedScaffoldForMatch` | Får startmallen bytas | B | Mallen ligger normalt fast | orörd | – | `turn.changesStarter` | 0 | O |
| 32 | `follow-up-clarification.ts:102-113` `hasDesignFollowUpSignal` | Temafil in i kontext | C | SM-135 | orörd | – | `turn.kind = "restyle"` | 0 | O |
| 33 | `follow-up-file-context.ts:198-203` | Tung kapabilitet → kontextpolicy | C | Kostnad | orörd | – | Tolkningens kapabiliteter | 0 | E |
| 34 | `follow-up-version-context.ts:32-81` | Återställ version, logga/sidhuvud/sidfot | C | – | orörd | – | Versionsåterställning via knapp; `turn.kind` | 0 | O |
| 35 | `stream/f3-continuation.ts:227-268` `classifyF3ContinuationReply` | "godkänn" → integrations-stage | B | "Conservative … fail-safe F2" | orörd | – | **Klick** i `F3RequirementsSurface`. env-flödesregeln säger redan att promptord inte får byta stage | 0 | O |
| 36 | `prompt-orchestration.ts:114-171` (`looksTechnicalMessage`, `mustPreserveTechnicalContent`, `shouldPreserveRegistryPayload`) | Hoppar över Deep Brief **och** tolkningen | B | Bevara tekniskt innehåll | orörd | – | Tolka alltid kundens text. Format (kodstaket, `TS\d{4}`) är parsning, inte betydelse | 0 | O |
| 37 | `context/customer-form-replacement.ts:37, 71-90` | Fast mening → deterministiskt formulärbyte | A | Billig snabbväg | del. (`structuralEdits.contactLinks` finns) | – | `structuralEdits` ensam | 0 | O |
| 38 | `context/structural-edits.ts:60-216` | Var en strukturell ändring hamnar (kontakt, hero, startsida) | A | – | del. (tolkningens citat finns) | – | Tolkningens `route`/`instance`; filval via manifest | 0 | O |
| 39 | `guidance-resolvers.ts:24-211` (rörelse "static" vinner över briefen, `includes("jul")` träffar "juli") | Rörelse och säsong | C | – | del. (brieffält finns) | – | `brief.motionLevel`, `brief.seasonalHints` vinner alltid | 0 | O |
| 40 | `design-exclusions.ts:9-48`, `brief-visual-media.ts:429-434`, `planning-helpers.ts:970-1030` | Rensar bokning, formulär och betalning ur *briefens* text när de är bortvalda | V | Utdatavakt | orörd | – | Behålls som utdatavakt (§2); på sikt strukturerade sektioner | 0 | O |
| 41 | `post-process/stock-photo-exclusions.ts:3-50` | Avvisar stockfoton ("utan människor") | V | – | orörd | – | `designDecisions` (finns i tolkningen) | 0 | O |
| 42 | `ui-recipe-discovery.ts:53-66`, `shadcn-recipe-search.ts:27-31`, `shadcn-ui-recipes.ts:260` (punkt 19) | Receptordning | D | LLM:en väljer sedan | orörd | – | Behåll; på sikt embeddings | 0 | – |
| 43 | `scaffolds/scaffold-search.ts:116-117` | Sv↔en-hint till embeddingfrågan | D | – | orörd | – | Behåll eller ta bort med PR-8 | 0 | E |
| 44 | `scaffold-variants/template-inspiration.ts:198-465` | Inspirationsrankning | D | – | orörd | – | Behåll | 0 | – |
| 45 | `prompt-heuristics.ts` + `config/prompt-heuristic-tokens.json` | Designtyngd, komplexitet, fasstrategi | D | – | orörd | – | `brief.qualityBar` och expansionen | 0 | O |
| 46 | `site-look-suggestion.ts:828-902` | UI-förslag om utseende ("skickas aldrig") | D | – | orörd | – | Behåll (bara förslag i UI) | 0 | – |
| 47 | `builder/customer-intent.ts:22-30` (`PRESERVED_FORM`), `customer-contact-order.ts:6-24` | Kontrollerar modellens läsning av formulär och kontaktuppgifter | V | Grundning | orörd | – | Behålls (grundning, §2) | 0 | O |

### 4.3 Komposer, medgivande och autonomi

| # | Var (fil:rad) | Vad orden avgör | Kl | Varför | Status | Risk om borttaget | Tolkad ersättning | Kost | Verif |
|---|---|---|---|---|---|---|---|---|---|
| 48 | `composer-route.ts:498` `classifyComposerIntent` (`QUESTION_OPENERS :47`, `REVIEW_TERMS :96`, `BUILD_OPENERS :142`, `BUILD_TERMS :206`) + `:775-840` `resolveComposerDecision` | Vem svarar i Auto: byggmotorn (debiterad version) eller Alina | B | "Deterministiskt och billigt — ingen LLM. Oklart → agenten" | orörd (B7 bedömd tät) | En fråga blir en debiterad version, eller en order hamnar hos Alina | Serverns `turn.kind` har sista ordet. En fråga eller granskning debiteras aldrig (§5.8, D4) | +1 på frågor | O, S |
| 49 | `composer-route.ts:675` `composerAllowsAgentBuild`, `:288-300` `isPoliteSiteChange`, `:602` `reviewClauseChange`, `:669`; `agent-action-consent.ts:90` `isLiveConsentTurn` | Medgivande för Alinas direktåtgärder (`start_build`, `apply_quick_edit`, `request_repair`) | A | "Only positive orders … confer consent". Ägarbeslut 2026-11-11 (bilagor) | orörd | Bygge på en fråga | Medgivande = Skicka **och** tolkningen säger `turn.kind` = beställning (lagras med turen, läses i stället för att köra regex igen) (D5) | +1 vid byggförsök | O, S |
| 50 | `composer-route.ts:434-460` (`isImplicitProposalAcceptance`, `isBareProposalConfirmation`) | "Ja", "gör punkt 2" kör ett sparat förslag | A | "A bare yes must be tied to the latest concrete proposal" | orörd | Fel förslag körs | Förslagskort med knapp; i text: `turn.acceptsProposalId` med förslagslistan i kontexten | 0 | O |
| 51 | `composer-route.ts:233, 264-282, 707-712, 823` (hälsning, första sajten, kort svar) | Väg för hälsning, första bygget och kort svar till byggaren | B | – | orörd | – | `turn.kind`; byggarens val har redan knappar | 0 | O |
| 52 | `composer-route.ts:343-402` `isReadOnlyComposerRequest` ("ändra inget", "vänta", "om jag säger till", "stopp") | Nekar bygge och medgivande | V | Säkerhet | orörd | Bygge trots "ändra inget" | `turn.forbidsChanges`. Ordvakten kvar som säkerhetsnät? (D3) | 0 | O, S |
| 53 | `openclaw/debug/armed-mandate.ts:41-122` `parseArmingDirective` | "Gör 5 follow-ups" → upp till **20** automatiska utskick (`:39`) | A | Agerar direkt | orörd | – | Reglage i UI eller Alina-åtgärd med kort och knapp (D9) | 0 | O |
| 54 | `armed-mandate.ts:79-92, 150` `parseStopDirective` | Stoppar mandatet | V | "A false positive there only ends autonomy" | orörd | Stopp missas | Stoppknapp; ordvakten kvar (D3) | 0 | O |
| 55 | Klientkonsumenter: `ChatInterface.tsx:1115-1240`, `useOpenClawChat.ts:231-269`, `OpenClawMessage.tsx:261, 480` (domänkort på Alinas prosa), demo `alina-call.ts:46-93` (eget ordförråd), `chat-dock.tsx:493`, `use-studio.ts:267`, `atlas/chatt/logic.ts:63-106`, `first-build-brief.ts:9-11`, `agent-history.ts:68` | Samma beslut som 48–52 i klienten | B | – | orörd | – | Läser serverns beslut; domänkortet blir en åtgärd från Alina | 0 | O |

### 4.4 Alinas verktyg, kontext och modell

| # | Var (fil:rad) | Vad orden avgör | Kl | Varför | Status | Risk om borttaget | Tolkad ersättning | Kost | Verif |
|---|---|---|---|---|---|---|---|---|---|
| 56 | `source-page.ts:37` `isExplicitOpenClawWebSearch` | Webbsökning | A | Kostnad | **#2025** (åtgärd finns, ordgenväg kvar) | – | Alinas `search_web` ensam | 0 | O |
| 57 | `source-page.ts:273` `requestedSourcePageUrl` | Läs webbsida | A | "without treating arbitrary prose … as commands" | **#2025** (som ovan) | – | `read_source_page`; URL-parsning tillåten | 0 | O |
| 58 | `domains/alina-domain-advice.ts:3` `isDomainQuestion` | Domänråd och registraruppslag | A | Kostnad | **#2025** (ordgenvägen omskriven, kvar) | – | `check_domain` ensam | 0 | O |
| 59 | `composer-route.ts:537, 636` `isExplicitOpenClawSiteReview` | Granska utseendet live (skärmbilder) | A | – | orörd | – | Alina-åtgärd `review_site` (ny, som B1) | 0 | O |
| 60 | `chat-context-policy.ts:19-163` (`FULL_`, `MANIFEST_`, `LIGHT_`, `EDIT_CODE_CONTEXT_TERMS`, `REVIEW_INTENT_TERMS`), `decideOpenClawRoutingIntent :214` | Startkontext, granskningsblock, tidslinje | C | Kostnad; H23 | del. (#2022: fynden alltid) | Mer tokens per tur | Manifestgolv alltid + `read_files` (finns). Full kod styrs av storlek (H23, inte ord). Granskningsblock via Alina-åtgärd | +in | S |
| 61 | `chat-model-route.ts:46-177` (`BUG_HUNT`, `WISHED_STATE`, `AFFIRMATIVE_OPENING` …) → `model-routing.ts:122-136` | Modellspår (snabb, balans, stark) | C | **Ägarbeslut H23 2026-12-07** (kostnad, aldrig befogenhet) | orörd | Dyr modell på enkla frågor, eller svag på svåra | Strukturerade signaler (öppna fynd, misslyckat bygge, läge, bilagor) + Alina eskalerar själv (D10) | 0/+1 | S |
| 62 | `registry-advice.ts:10-95` `registryAdviceKind` | Jämförelse eller avböjande → läsläge utan byggbefogenhet | A | "En jämförelse … aldrig bär byggmedgivande" | orörd | Bygge på en jämförelse | `propose_components`-kort (klick) och `turn.kind = "question"` | 0 | O |
| 63 | `app/api/openclaw/chat/route.ts:502-511` | Projektfakta i röstspåret bara vid "databas", "tabell" | C | Latens | orörd (R2) | – | Kompakta fakta alltid, eller en läsåtgärd i röstspåret | +in | S |
| 64 | `route.ts:638` | Plattformskällkod i debug | C | Säkerhet (operatörstoken) | orörd | – | Behåll; gäller operatören, inte kunden | 0 | – |
| 65 | `openclaw/alina-arithmetic.ts:6` | "12 + 3" besvaras lokalt | B | Gratis | orörd | – | Formatparsning, tillåten. Eller låt modellen svara | – | – |

**Rankningssignaler (D) som bara sorterar** (rad 17, 42–46): låg prioritet, listade för fullständighet.

## 5. Arkitektur

### 5.1 Princip

1. **En tolkare per tur.** Den lämnar en strukturerad tolkning. Alla konsumenter läser den. Ingen konsument matchar själv ord.
2. **Prioritet:** kundens klick > tolkningen > säker standard. Ord ingår inte i kedjan.
3. **Kod validerar, väljer inte.** Validatorn kontrollerar id, citat, filbevis, tak, F2-mute och stage. Bara det som går igenom gäller.
4. **Spännande saker föreslås.** 3D, karta och galleri utan uttrycklig beställning blir ett förslagskort och byggs först på klick.
5. **Ett schema, en katalog, en regelfil.** Inga parallella sanningslager (workflow-regel 3, pipeline-regeln "stärk befintlig ägare").

### 5.2 Var tolkningen körs

| Tur | Tolkare (befintlig) | Vad som läggs till | Anrop |
|---|---|---|---|
| Första bygget | Serverns brief, `tryGenerateServerAutoBrief` (`site-brief-generation.ts:961`), tak 70 s | `customerIntent` v2 + `starter` + `dataMode`. Katalog, regler och mallkatalog i systemprompten | 0 nya |
| Uppföljning från komposern | `tryGenerateCustomerIntent` (`:1011`). Flyttas före delta-briefen och följdklassningen i `handler.ts:758-813` (PR-6) | v2 + `turn` + sajtens nuläge (§5.4) | 0 nya (körs redan i de flesta byggturer) |
| Uppföljning som Alina startar (`start_build`) | **Alina.** Hennes åtgärd bär `references.interpretation` med samma schema; servern prövar den med samma validerare mot `originalCustomerPrompt` | Ersätter #2026:s `references.capabilities` | −1 när den godkänns; annars tolkar motorn själv |
| Fråga i Auto (D4) | Samma uppföljningstolkning | `turn.kind = "question"` → till Alina, ingen debitering | +1 litet (bara frågor) |
| Sajtanalys | Briefen med `auditContext` (i dag hoppas tolkningen över för analys) | Analysens fynd som fakta; hårda integrationer bara som förslag | 0 |
| Reparation/maskintur | Ingen tolkning (meta säger redan vad det är) | – | 0 |

### 5.3 Schema (Zod-skiss, i befintlig ägare `src/lib/builder/customer-intent.ts`)

Utökningen är valfri vid läsning, så sparade briefar fungerar. Modellen måste fylla den.

```ts
// Befintligt anspråk får operation, leverantör och motivering.
const capabilityClaimSchema = groundedTextSchema.extend({
  capability: z.string().trim().min(1).max(64).nullable(),      // finns: id ur katalogen
  operation: z.enum(["add", "modify", "keep"]),                    // NY (punkt 11, 15). "remove" = excluded[]
  provider: z.string().trim().max(64).nullable(),                  // NY: dossier-id inom kapabiliteten (punkt 17, kontrakt)
  reason: z.string().trim().max(200),                              // NY: svensk motivering, utan ordet "dossier"
});

const suggestionSchema = z.object({                               // NY: väljer aldrig, blir ett kort
  capability: z.string().max(64),
  reason: z.string().max(200),
});

const pageRefSchema = z.object({ name: z.string().max(80), path: z.string().max(80).nullable(),
  evidence: groundedTextSchema.shape.evidence });

export const turnSchema = z.object({                               // NY: bara uppföljning
  kind: z.enum(["question", "review", "copy", "local-layout", "restyle", "redesign",
    "page-change", "feature-change", "repair", "other-edit"]),     // ersätter rad 27, 30, 32, 48, 51
  forbidsChanges: z.boolean(),                                     // "ändra inget", "vänta" (rad 52)
  addsUi: z.boolean(),                                             // punkt 16 (rad 8)
  changesStarter: z.boolean(),                                     // mallupplåsning (rad 31)
  pages: z.object({ add: z.array(pageRefSchema).max(6), remove: z.array(pageRefSchema).max(6) }),
  acceptsProposalId: z.string().max(64).nullable(),                // rad 50
  evidence: groundedTextSchema.shape.evidence,
});

export const turnInterpretationSchema = customerIntentOutputSchema.extend({
  suggestions: z.array(suggestionSchema).max(2),
  turn: turnSchema.nullable(),                                     // null vid första bygget
  dataMode: z.enum(["static", "mocked", "persisted"]).nullable(), // rad 24
});

// Briefen (första bygget) dessutom:
starter: z.object({
  scaffoldId: z.enum(SCAFFOLD_IDS),        // de 10 mallarna i registret (rad 10)
  variantId: z.string().max(64).nullable(),// en av 41 varianter i config/scaffold-variants (rad 11)
  reason: z.string().max(200),
}),
```

Fältordning i briefen: expansion → briefens fält → `customerIntent` → `starter`. Modellen utvecklar alltså först och väljer sedan, enligt 3 dec-planen. Expansionsregeln från H09 gäller: utvecklad text kan aldrig ge citat.

### 5.4 Vad modellen ser

1. **Katalog och regler** (`config/capability-policy.json`, schema under `docs/schemas/strict/`). Ägare för läsare och formatterare är `customer-intent-capabilities.ts`, "the one capability catalog the LLM sees". Innehåll:
   - Projektregler R1–R7 enligt 3 dec-planen, t.ex. "kontakt = mailto/tel som standard", "3D bara vid uttrycklig 3D eller som förslag", "ämne är inte funktion", "välj det billigaste".
   - Per kapabilitet: `whenToUse`, `notWhen`, `defaultAlternative`, `requiresExplicitAsk` och `suggestable`.
   - Härlett ur manifesten: hård/mjuk, antal nycklar, leverantörer (syskon-id) och F2-mute.
   - Renderingen ersätter den långa engelska regelsträngen (`site-brief-generation.ts:520-521`). Samma rendering används i Alinas katalogblock (#2026 `capability-catalog-prompt.ts`).
   - Ett test kräver en post per katalog-id.
2. **Mallkatalog** (bara första bygget): 10 mallar (`label`, `description` ur `manifest.ts`) och 41 varianter, en rad var. Cirka 1–1,5 k tokens som cachebart prefix.
3. **Sajtens nuläge** (bara uppföljning). Fakta ur filerna, inga ord:

   ```text
   SAJTEN NU (ur versionens filer):
   - Funktioner: booking (cal-com-booking), carousel, contact-form   ← resolveCapabilitiesPresentInVersion
   - Sidor: /, /om-oss, /boka                                         ← routeplanen/filerna
   - Startmall: landing-page, variant asymmetric-stack
   - Tidigare bortval: visual-3d                                      ← priorDesignPlan.excludedCapabilities
   - Öppna förslag: P1 "Lägg till karta"                              ← Alinas förslagskort
   - Läge: design (integrationer planeras, byggs inte)
   ```

   Det är detta som gör att "ändra bokningsformuläret" kan bli `{capability: "booking", operation: "modify"}` utan ordträff.

### 5.5 Validering i kod (ny ren funktion `src/lib/gen/orchestrate/interpretation.ts`)

| Regel | Följd |
|---|---|
| Id finns i katalogen och `provider` hör till kapabiliteten | Annars tas anspråket bort och loggas i `dropped` |
| Citatet finns ordagrant i originalordern (NFC) | **Per anspråk** i stället för att fälla hela tolkningen (`customer-intent.ts:157`). Ett ogrundat `excluded` behålls som "lägg inte till" men tar inte bort något som finns |
| `modify`/`keep` kräver filbevis | Annars behandlas anspråket som `add` med samma citatkrav |
| `requiresExplicitAsk` (betalning, inloggning, databas, e-post, bokning, analys, lagring, AI-chatt, `visual-3d`, `physics-3d`, `spatial-canvas`) | Kräver grundat citat eller klick, annars flyttas anspråket till `suggestions` |
| Briefens fria `requestedCapabilities` | Väljer inget på egen hand, inte heller i reservvägen. I dag stryks listan redan när tolkningen finns (`resolve-base.ts:348-353`), men den **används när tolkningen fallit** (`:991`). Det är där vägen "cinematic → 3D" fortfarande finns och ordgrinden behövs. Den nya reservvägen använder inte listan |
| Klick vinner | Byggval, Byggblock-id och förslagskort går före tolkningen |
| F2-mute och stage | Bara `lifecycleStage` (klick), aldrig ord |
| Tak | 16 anspråk, 2 förslag, 6 sidor, `reason` ≤ 200 tecken |

Utdata: `{ add, modify, keep, remove, providers, suggestions, turn, starter, dropped[], source: "brief" | "intent" | "agent" | "fallback" }`. Det loggas som `[interpretation] decision` och, i skuggläge, `[interpretation] diff`.

### 5.6 Reservväg utan ord ("säker standard")

| Läge | I dag | Föreslaget |
|---|---|---|
| Första bygget, briefen misslyckas | Ordlistor väljer kapabiliteter, mall och sidor | Ett nytt försök med den snabba tolkaren (8 s). Misslyckas det också: bara klick (Byggval/Byggblock), mall via embeddings (semantik, inte ord) eller avsiktsbas, inga integrationer, standardrörelse. Kort till kunden: "Vi byggde grunden; lägg till funktioner i Byggblock eller skriv vad du saknar" |
| Uppföljning, tolkningen faller (timeout, ogrundad) | Ordlistor (punkt 11, 13, borttagning, 3D, `changeScope`) | Urvalet ändras inte. Inget läggs till, inget tas bort, inga dossiers injiceras (den befintliga koden bär funktionen). Normal kontext och normal verifiering, receptkatalogen stängd. Kort: "Jag kunde inte tolka allt; nya funktioner lades inte till" |
| Fråga eller order oklart i Auto | Regex → Alina | Alina svarar (ingen debitering) |

**Ordbaserad reserv som måste finnas kvar: ingen.** Det som återstår är parsning av exakta token och grundning (§2), plus de rena stopp- och nej-vakterna om Jakob vill behålla dem (D3). De kan bara stoppa, aldrig starta eller lägga till.

### 5.7 Skydd som bevaras i icke-ordbaserad form

| Skydd | I dag (ord) | Nytt (utan ord) |
|---|---|---|
| WebGL-krascher (punkt 14, `capability-prompt-filter.ts:89-93`) | 3D/karusell bara vid ordträff | `requiresExplicitAsk` för 3D. Kräver grundat citat, klick eller filbevis. Briefens fria lista väljer aldrig, inte heller när tolkningen fallit (i dag gör den det, `resolve-base.ts:991`). Reserv: ingen 3D. `physics-3d` följer `visual-3d` (`:104-107`, behålls) |
| Kostnadstak | Recept bara på "lägg till"; lätt kontext på småord | `turn.addsUi`, `turn.kind`. Taken (4 bläddringar, 1–2 källäsningar, 3 åtgärder per uppdrag, 20 i mandat) ligger kvar i kod |
| Hårda integrationer och nycklar | Ord → kontrakt | Bara citerat anspråk eller klick; F2-mute oförändrad; stage bara på klick |
| Medgivande före debiterat bygge (B7) | Regex avgör vad Skicka betyder | Skicka eller kort krävs fortfarande. Tolkningen kan bara *neka* (fråga → Alina, ingen debitering), aldrig starta ett bygge på egen hand |
| Påhittade fakta | Briefregeln (`BRIEF_NO_INVENTED_FACTS_RULE`) | Oförändrad; faktavakten i kod är eget ärende |

### 5.8 Komposern och Alinas medgivande (B7)

- **Auto:** klienten gissar inte längre. Knappen visar "Auto" och lägena **Fråga** och **Ändra** finns kvar som klick. Servern tolkar. Vid `question`, `review` eller `forbidsChanges` går turen till Alina utan debitering. Annars byggs den som i dag. Kreditkontrollen och byggkvittot (`acceptBuildRequest`, `handler.ts:700`) ligger i dag **före** tolkningen (`:965`), medan själva dragningen (`commitCreditsOnce`, skapad på `:947`) sker senare. PR-9 måste därför flytta tolkningen före kvittot, eller släppa reservationen när turen blir en fråga. Det är inte verifierat här.
- **Alinas direktåtgärder:** medgivande kräver tre saker: kunden tryckte Skicka, Alina valde åtgärden, och tolkningen säger att turen är en beställning. Beslutet sparas med turen. `isLiveConsentTurn` läser det i stället för att köra regex igen. Två oberoende LLM-läsningar ersätter alltså en regex.
- **Alternativ (dyrare):** allt i Auto går till Alina, som avgör med `start_build`. Det kostar en Alina-tur före varje bygge (+5–15 s).

### 5.9 Flaggor (befintlig växel, inga parallella flaggor)

Växeln `matching` i `config/ai_models/manifest.json` får två nya värden:

| Värde | Vad händer |
|---|---|
| `keyword` | Som i dag |
| `shadow` | Båda vägarna räknas fram. Dagens väg används, och skillnaden loggas |
| `interpretation` | Tolkningen används. Reservvägen är säker standard |

Env-överstyrningen generaliseras från `SAJTMASKIN_MATCH_FOLLOW_UP_INTENT` till `SAJTMASKIN_MATCH_<PUNKT>`. Då kan preview köra `shadow` medan produktion står kvar. Nya env registreras i `config/env-policy.json` och genereras med `npm run docs:generate`.

| Punkt | Rader | Finns i dag? |
|---|---|---|
| `capabilityDetection` | 1–7, 9, 13–22, 37, 38 | ja, okopplad |
| `followUpIntent` | 8, 27, 29–36 | ja, kopplad |
| `scaffoldSelection` | 10, 43 | ja, okopplad (env `SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH` finns separat och slås ihop) |
| `variantSelection` | 11 | ja, okopplad |
| `domainInference` | 12, 39 | ja, okopplad |
| `integrationContracts` | 23, 24 | ny |
| `auditCapabilities` | 25 | ny |
| `routePlan` (sidor och övriga brieffält) | 26, 28, 45 | ny |
| `composerRoute` | 48–55 | ny |
| `alinaTools` | 56–59, 62 | ny |
| `alinaContextModel` | 60, 61, 63 | ny |

### 5.10 Kostnad och latens (uppskattning; mäts med `recordLlmUsage` och `[interpretation]`-loggen)

| Post | I dag | Efter |
|---|---|---|
| Första bygget | 1 briefanrop | 1 (samma). +1,5–3 k input (katalog, regler, mallkatalog; cachebart), +300–700 output. **≈ +0,01–0,03 USD, +2–6 s** (inom 70 s-taket) |
| Uppföljning | 0–1 tolkningsanrop (8 s, 2 500 tokens, low) | 1. +1–2 k input (nuläge, rikare katalog), +150–300 output. **≈ +0,002–0,01 USD, +1–3 s.** Timeouten höjs 8 → 12 s bara om skuggan visar fler timeouts |
| Fråga i Auto (D4) | 0 | +1 tolkning (≈ 0,002–0,01 USD, +1–3 s) före Alinas svar |
| Bygge som Alina startar | Alina + motorns tolkning | Alina; motorns tolkning hoppas över när hennes godkänns (−1). +1 litet anrop för medgivandekontrollen (D5). Netto ≈ 0 |
| Kontext | Ordinjicerade dossiers och kontrakt även när de inte behövs | Bara `add`/`modify`; troligen färre tokens till kodmodellen |

## 6. Utrullning och PR-uppdelning (små PR:er mot preview)

**Ordning:** först de öppna PR:erna #2027, #2026 och #2025 efter ordinarie granskning. De går åt samma håll och krockar inte med planen. Därefter tre etapper.

| PR | Innehåll | Rader | Flagga/punkt | Risk | Agentkostnad |
|---|---|---|---|---|---|
| **Etapp 1: grund och skugga (ingen beteendeändring)** | | | | | |
| PR-0 (valfri, direkt) | Ta bort de två farligaste ordträffarna utan ersättning: `"\\bcheckout\\b"` i Stripe-regeln (`manifest.json:650`, körs även på briefens prosa) och "adress ensam → karta" (`audit-handoff.ts:615-618`). Bara borttagning | 23, 25 | ingen | låg | ~2 USD |
| PR-1 | Växeln: värdena `shadow`/`interpretation`, `SAJTMASKIN_MATCH_<PUNKT>`, diff-loggare, env-policy, docs | – | alla | låg | ~3 USD |
| PR-2 | `config/capability-policy.json` + schema + renderare (brief, tolkning, Alinas katalog). Täckningstest. Den gamla regelsträngen gäller vid `keyword` | 1–3 | `capabilityDetection` | låg | ~5 USD |
| PR-3 | Schema v2 (§5.3), validerare (§5.5), grundning per anspråk, sajtens nuläge i uppföljningstolkningen. Skuggdiff i `resolve-base.ts` | 1–9, 13–16 | `capabilityDetection=shadow` | låg | ~8 USD |
| **Etapp 2: kapabiliteter, kontrakt och turtyp styr** (efter skugga ≥ 30 byggen och live-eval) | | | | | |
| PR-4 | Tolkningen styr kapabiliteter. Ordkandidater, vokabulär, spekulativa dossiers, 3D-uppföljning och borttagning tas ur beslutet. Säker standard. Alinas `references.interpretation`. Citatkravet skärps (hela ord, minsta längd; granskningen S3 av #2040). **Ägarbeslutet 2026-12-03 upphävs (D1)** | 1–9, 13–22, 37, 38 | `capabilityDetection=interpretation` | medel–hög | ~6 USD + live-eval 3–5 USD |
| PR-5 | Kontrakt och `dataMode` ur tolkningen; sajtanalysen via briefen | 23–25 | `integrationContracts`, `auditCapabilities` | medel | ~5 USD |
| PR-6 | Tolkningen flyttas före delta-briefen och följdklassningen i `handler.ts`. `turn` styr turtyp, `changeScope`, kontextpolicy, reparation och mallupplåsning. F3-godkännande blir klick | 27, 29–36 | `followUpIntent` | medel (handler-ordning) | ~8 USD |
| **Etapp 3: mall, sidor, komposer och Alina** | | | | | |
| PR-7 | `starter` i briefen; embeddings som reserv; scaffoldlanen mäter valt utfall i stället för `keywordTop1Accuracy` | 10–12, 43 | `scaffoldSelection`, `variantSelection`, `domainInference` | medel | ~5 USD + live-eval 1–2 USD |
| PR-8 | Sidor, kvalitet, rörelse och säsong ur brieffälten | 26, 28, 39, 45 | `routePlan`, `domainInference` | låg | ~4 USD |
| PR-9 | Komposer och medgivande (§5.8), förslagskort, autonomi som reglage | 48–55 | `composerRoute` | hög (UX) | ~8 USD |
| PR-10 | Alinas verktyg och kontext/modell utan ord (efter #2025) | 56–63 | `alinaTools`, `alinaContextModel` | medel | ~6 USD |
| PR-11 | Städning: vokabulärer, nyckelordsbanker, `relevanceKeywords`, gamla regelsträngen och ordkanalen tas bort när `keyword` inte använts på 30 dagar | alla | – | låg | ~4 USD |

**Summa:** ≈ 64 USD agentarbete och 5–10 USD live-eval, utspritt över etapperna. Etapp 1 kostar ≈ 18 USD och ändrar inget beteende.

**Promote:** varje punkt går till `interpretation` i preview först. Produktion följer via `npm run promote` när skuggan och preview varit gröna.

## 7. Verifiering

| Nivå | Vad | Kostnad |
|---|---|---|
| **O: offline** (CI) | Validerartester. **Replay-tester:** inspelade tolkningar (JSON-fixturer) körs genom `resolveOrchestrationBase` och jämförs med förväntat urval. Fall: 3 dec-planens 20 fall och X1–X7, plus uppföljningsfallen nedan. Befintliga matriser hålls gröna med uppdaterade förväntningar | 0 |
| **E: gratis eval** | Ny lane `interpretation` i `npm run eval`: samma replay-fixturer genom orkestreringen, utan LLM. `followup` och `scaffold` ska vara gröna; scaffoldmåttet byts i PR-7 | 0 |
| **S: skuggläge** (preview) | Per punkt `[interpretation] diff`. Krav innan `interpretation`: ≥ 30 riktiga byggen per punkt, varje diff granskad, reservandel < 5 %, inga fler timeouts, p50-latens ≤ +3 s, kostnad ≤ +0,02 USD per bygge | modellkostnad som i drift |
| **L: live-eval** (betald, opt-in) | Ny flagga, t.ex. `npm run eval -- --interpretation-live`: cirka 40 fall × 3 körningar mot riktig modell. Hårda krav: 0 hårda integrationer utan grundat citat, 0 3D på stämnings- eller ämnesord, ≥ 95 % recall på uttryckliga beställningar, rätt `turn.kind` på frågor ≥ 95 % | 5–10 USD totalt |

**Nivå S mäts med en skuggkörning (ägarbeslut Jakob 2026-12-09 cirka 23:50, «kör på» på koordinatorns rekommendation):** de 30 riktiga kampanjbyggenas indata (spår E, DEV) genom den riktiga beslutsvägen fram till kodgenereringen, i stället för 30 nya fulla byggen. Kostnadstak 150 kr. Indata: inbjudans utkast, svar, plan och stil ur DEV (bara läsning; kundens meddelande återskapat med `composeAlinaStartPrompt`, längden lika med loggens 30/30) och uppföljningen mot version 2:s riktiga filvägar. Två sidor per tur: dagens väg med alla `SAJTMASKIN_MATCH_*` på `shadow`, och tolkningen på `interpretation`; miljön sattes i processen, DB-nycklarna togs bort, inget skrevs till databasen, kostnaden räknad med `pricing.json` (standard). Motor: live-evalens löpare (`interpretation-live.ts`) med kampanjfall. Inte med: verifierare, autofix, preview, designkandidater till orkestreringen (`variantSelection`) och `guidance-resolvers` (`domainInference`).

Mätt 2026-12-10 (PR-4b, efter att kampanjfasen lämnar tolkningen vidare):

| Krav (§7 S) | `capabilityDetection` | Övriga punkter |
|---|---|---|
| ≥ 30 byggen, varje diff granskad | 30 första byggen + 30 uppföljningar per sida; 8 diffar vid första bygget och 1 vid uppföljning, alla granskade (nedan) | Huvudkörningen (30 byggen): `routePlan` 67 rader, alla lika. `scaffoldSelection` 30 rader, 2 olika (restaurang blogg → landningssida, gårdsmejeri e-handel → landningssida, båda rimliga); ände till ände dessutom doftbutik e-handel → landningssida (troligen miss). `integrationContracts` följer beslutet: Cal.com faller med bokningen (7), läggs till vid en grundad ändring av befintlig bokning (1), `dataMode` none → mocked (3, platshållarinnehåll). `variantSelection`, `domainInference`: inte mätta |
| Reservandel < 5 % | 0/60 (0/30 första bygget, 0/30 uppföljning); 0 första byggen gjorde ett eget tolkningsanrop | 0 (`scaffoldSelection`: briefen gav startern i 30/30; upprepningarna 17/17) |
| Inga fler timeouts | 0 (dagens väg 0). Skuggans egna v2-anrop vid första bygget (det som föll 8/30 före rättelsen) görs inte längre när briefen bär tolkningen | 0 |
| p50-latens ≤ +3 s | Uppföljning +1,8 s (v2 4,2 s mot v1 2,5 s). Första bygget, punkten ensam (5 par, samma tidsfönster): briefen +1,7 s (parad median +2,8 s) | Alla punkter på `interpretation` samtidigt (startern i briefen): +4,6 s (12 par, samma fönster; parad median +4,3 s) och +3,2 s (30 par, olika fönster; parad median +2,4 s). **Klarar inte kravet tillsammans** |
| Kostnad ≤ +0,02 USD per bygge | +0,0055 USD (första bygget +0,0041, uppföljning +0,0014; standardpris, cachat som i drift) | Ingår i samma briefanrop; `routePlan` och `domainInference` ändrar inte briefen |

Diffarna för `capabilityDetection` (första bygget, dagens väg mot tolkningen): bokning bort för B&B «Boka» och åkeri «Be om en offert» (policyn: hotellrum, offertförfrågan), drönarmätning «Be om en offert» och «3D-data» (bokning och 3D bort; 3D är ämnet), och «Boka en tid» hos skönhetsklinik, städfirma, bilverkstad och klätterhall (bokning bort; D7 säger förslag, men modellen gav inget förslag och kortet finns inte före PR-9; ägaren bör se detta). Uppföljning: «gör bokningsknappen tydligare» på en sajt med bokningskomponent gav `modify booking` (rätt; dagens väg tappade den). Mätningens kostnad 144 kr till servad nivå (OpenAI svarade på priority-nivå för DEV-nyckeln), cirka 76 kr till standardpris.

**Uppföljningsfall som måste finnas (nya):**

| # | Kundens text (sajtens nuläge) | Förväntat |
|---|---|---|
| F1 | "Ändra bokningsformuläret så att man väljer frisör" (har booking) | `booking` modify, dossier kvar |
| F2 | "Behåll karusellen, gör rubriken större" (har carousel) | ingen ny karusell, `keep` |
| F3 | "Vi säljer och servar 3D-skrivare" | ingen 3D |
| F4 | "Vi har grillat hamburgare i över 20 år" | ingen 3D |
| F5 | "Gör knapparna rundare och lägg till lite luft" | `local-layout`, `addsUi: false` |
| F6 | "Jag vill visa kundomdömen under heron" | `addsUi: true` utan verb |
| F7 | "Kan rubriken vara större?" (Auto) | `question` eller `copy`; dagens regex vs tolkning loggas |
| F8 | "Byt från Clerk till Supabase för inloggningen" | `auth` med `provider: supabase-auth`, Clerk exkluderad |
| F9 | "Ta bort kartan" (har map) | `excluded: map-display` |
| F10 | Sajtanalys med bara en adress | ingen `map-display` (förslag tillåtet) |
| F11 | "Vi har en kundportal på en annan sajt" | ingen databas, `dataMode` null |
| F12 | "Ja, gör punkt 2" (två förslag öppna) | `acceptsProposalId` = förslag 2 |
| F13 | "Ändra inget, vad tycker du om färgerna?" | `question`, `forbidsChanges` |
| F14 | Timeout i tolkningen | säker standard: inget tillagt, inget borttaget, kort visas |

Lokalt per PR: `npm run verify:pr -- --plan`, `typecheck`, riktade vitest (`src/lib/gen/orchestrate`, `src/lib/builder`, `src/lib/openclaw`), `node scripts/dev/check-unicode-regex.mjs`, `dossiers:validate-all`, `dossiers:capability-map:check`, `docs:check`.

## 8. Beslut

Jakob beslutade 2026-12-08: D10 ja, och D1–D9 enligt förslaget i tabellen.
D1 träder i kraft i PR-4, efter skugga och live-eval.

| # | Fråga | Beslutat (förslaget) | Varför |
|---|---|---|---|
| **D1** | Ska ordträffar sluta komplettera tolkningen? Ägarbeslutet 2026-12-03 upphävs. Ersätter J-A och C-12 | **Ja**, när skugga och live-eval är gröna (PR-4) | Det är kärnan i "allt tolkat". Risken är att modellen missar en beställning; den mäts och motverkas med katalogens "när" |
| **D2** | Vad ska hända när tolkningen inte svarar? Ersätter C-11 och C-15 | **Ändra inget urval, lägg inte till, visa ett kort** i stället för ordlistor | Utan ord. Nackdel: vid timeout uteblir en ny funktion tills kunden skriver igen |
| **D3** | Får rena **stopp- och nej-vakter** ("stopp", "ändra inget", "utan kontaktformulär") finnas kvar som ord? De kan bara stoppa, aldrig starta | **Ja, som säkerhetsnät**, loggade; stoppknapp som huvudväg. Ta bort dem när skuggan visar att tolkningen alltid fångar samma sak | Att stoppa för mycket är billigt; att missa ett stopp kan kosta |
| **D4** | **Komposern i Auto (B7):** servern tolkar och har sista ordet, en fråga debiteras aldrig, och knappen visar "Auto" i stället för "Ändring/Till Alina" | **Ja**, efter skuggmätning (PR-9) | Tar bort den största regexytan. Restrisken från B7 (falsk träff ger debiterad version) försvinner. Frågor blir 1–3 s långsammare |
| **D5** | **Alinas direktåtgärder:** medgivande = Skicka + Alinas val + tolkningen säger "beställning" | **Ja** | Två LLM-läsningar ersätter regex; extra anrop bara när hon vill bygga |
| **D6** | "Spännande saker" (3D, karta, galleri) som **förslagskort**, högst ett per bygge, byggs på klick. Ersätter J-B | **Ja, automatiskt** | Kunden ser motiveringen; inget dyrt byggs utan klick |
| **D7** | "Boka tid": bokning (Cal.com, nycklar) direkt eller som förslag med boka-länk? Ersätter J-C | **Förslag** | Samma logik som kontakt = mailto/tel |
| **D8** | **Startmall och leverantör** väljs i tolkningen. Embeddings blir reserv för mallen. `relevanceKeywords` och mallnyckelord tas bort. Ersätter C-17 och C-18 | **Ja** | Gratis eval visar att embeddings redan träffar 65/65; scaffoldevalens mått måste bytas samtidigt |
| **D9** | **Autonomi och F3-godkännande** som knappar i stället för ord ("gör 5 follow-ups", "godkänn") | **Ja** | Upp till 20 automatiska utskick ska inte bero på ett ord; env-flödesregeln förbjuder redan att ord byter stage |
| **D10** | **Budget och takt:** etapp 1 (≈ 18 USD, ingen beteendeändring), sedan etapp 2 och 3 (≈ 46 USD + live-eval 5–10 USD). Skugga ≥ 30 byggen per del. Ersätter J-D. Gäller även modellval för Alina (rad 61, ägarbeslut H23): strukturerade signaler + Alina eskalerar själv | **Ja, etapp för etapp**; H23-ändringen sist | Varje etapp går att stoppa och rulla tillbaka med flaggan |

**Status för tidigare beslutspunkter:**

| Punkt | Status |
|---|---|
| C-14, C-16 | Hanterade i #2027 (ej mergad). Reservvägens ord tas bort i PR-4/PR-6 |
| C-13 | Ingår i D1 och PR-2/PR-4 (flaggor får katalog-id eller brieffält) |
| J-E | Besvarad i praktiken: expansionen är automatisk och blockerar inte (H09) |
| J-F | Utanför uppdraget |

## 9. Bevis, antaganden och osäkerheter

| Typ | Innehåll |
|---|---|
| **Bevis** (läst kod på a5d8d5cf3) | Kärnkedjan (`resolve-base.ts`, båda `customer-intent.ts`, `capability-prompt-filter.ts`, `site-brief-generation.ts`, `handler.ts`, `load-manifest.ts`, `follow-up-intent-router.ts`); diffarna för #2025, #2026 och #2027; `npm run eval` (gratis) körd |
| **Delagentfynd med stickprov** | Två read-only-delagenter (Sonnet) svepte breda ytor (rad 23–65). Själv har jag stickprovat bl.a. `manifest.json:650`, `audit-handoff.ts:599-622`, `armed-mandate.ts:39-60`, `capability-inference.ts:336-400, 537-551` och `follow-up-capability-vocabulary.ts:100-112`. Övriga radnummer kommer från delagenterna och kan vara ±några rader |
| **Antaganden** | Kostnads- och latenssiffrorna är uppskattningar (modellen är i dag `openai/gpt-6.2-sol` för brief enligt `manifest.json:79`; priset har jag inte slagit upp). Att inget debiteras före `commitCreditsOnce` är inte verifierat. Hur ofta tolkningen faller till ord i drift i dag (`capability_intent.intent = "fallback"`) är inte mätt; Vercel-loggarna har inte lästs |
| **Inte gjort i utredningen** | Inga betalda evals, ingen kodändring, ingen PR. Kodändringarna görs i PR:erna i §6 |
