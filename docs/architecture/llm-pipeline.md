# LLM-pipeline

Koden äger körordning och kontrakt. Detta är en karta till de ägare som används
av builderns own-engine-generation, inte en andra definition av deras fält.

## Fas 1 — Intent och input

[Init](../../src/lib/api/engine/chats/create-chat-stream-post.ts) och
[follow-up](../../src/lib/api/engine/chats/chat-message-stream/codegen-turn.ts)
äger requesten. Codegen använder streaming-routes; en bruten ström startar inte
om generationen. Deep Brief, Byggval och tidigare versionsunderlag matas till
[orchestrate.ts](../../src/lib/gen/orchestrate.ts). Vanlig follow-up återanvänder
Snapshot-Brief; `clear-redesign` kan begära ny brief.

Kundens [Företagsuppgifter](../../src/lib/builder/brief-business-facts.ts) från
wizarden eller projektportalen når både klientens brief och serverbriefen som
bekräftade uppgifter, efter projektets ägarkontroll. Bara ifyllda fält skickas.
Wizarden sparar dem i projektet och skriver dem inte in i ordern. Kodgeneratorn
får samma uppgifter, och första byggets kontaktkontroll räknar dem som kundens
egna (se nedan).

I Auto väljer Alina snabbändring eller byggkommando även för tydliga
ändringsorder när agenten är tillgänglig och chatten har befogenhet att agera.
Explicit Bygg, init, svar på byggmotorns motfrågor och bilagebundna ändringar
följer byggmotorn. Ägare är
[composer-route.ts](../../src/lib/builder/composer-route.ts).

Planering och kod följer den valda [byggprofilen](../../config/ai_models/10-own-engine.md).
Builderns reglage **Visa resonemang** styr sammanfattningen. Appändringar,
ändringar med högt kvalitetsmål och genererade ändringar på Hög eller Extra hög
går igenom den fördjupade slutkontrollen även
när en enskild textändring klassas som snabb.


Vid omdesign återanvänder
[delta-brief-phase.ts](../../src/lib/api/engine/chats/chat-message-stream/delta-brief-phase.ts)
en förberedd JSON-brief i det aktuella meddelandet efter validering med
`siteBriefSchema`. Den skrivs till samma brief som orkestreringen läser.
Vanlig formaterad text tar briefsteget så färg, typografi, sidor och funktioner
får typade värden före scaffold- och dossierval.

[Briefens Byggval-formatter](../../src/lib/builder/brief-build-choices-format.ts)
förmedlar samma strukturerade val till klientbrief och serverbrief. Temafamilj
och uttryckligt färgläge påverkar briefens färgpalett. Med Auto beslutar briefen
bakgrund och textfärg utifrån innehållet. [Promptfinaliseringen](../../src/lib/gen/orchestrate/finalize-prompts.ts)
bevarar de beslutade ytorna och tillämpar vald temafamiljs accentfärger. Saknas
en fullständig briefpalett används variantens färgläge som utgångspunkt.

Deep Brief bedömer en kort första beställnings omfattning i samma modellanrop
som planerar sajten. Antalet ord (högst cirka 80,
[prompt-strength.ts](../../src/lib/builder/prompt-strength.ts)) avgör om frågan
ställs. När kunden lämnar innehållet öppet får modellen planera de sektioner en
besökare brukar behöva för branschen och redovisar dem i
`expansion.assumptions`. En order som begränsar sig själv, namnger sina delar,
är en omdesign, kommer från sajtanalysen eller har ett bifogat dokument
(text eller PDF, inte bara en bild) byggs som den är skriven. Det gäller både
builderns brief och serverns reservbrief. Regeln mot påhittade namn,
kontaktuppgifter, priser och öppettider gäller varje brief, inte bara
påfyllnaden. Antagandena visas för kunden på genereringskortet i chatten, för
admin i byggloggen, och följer med sektionsplanen till kodgeneratorn, där
uppgifter som kunden inte har gett utelämnas tills kunden har lämnat dem.
Påfyllnaden lägger inte till capabilities. I första bygget rapporterar
verifiern e-post och telefonnummer i genererade filer som det rådgivande fyndet
`unconfirmed-contact-fact` när värdet varken finns i ordern, i kundens
Företagsuppgifter eller i företagsuppgiftsmodulen. Företagsuppgifterna följer
med i genereringspaketet till
[fast-path.ts](../../src/lib/gen/stream/finalize-version/fast-path.ts), så
telefon och e-post från wizarden räknas även när modellen inte skrev modulen.
Föregående version räknas inte som källa, och tidigare kundmeddelanden läses
inte in, så uppföljningar kontrolleras inte. Fyndet blockerar inget. Id och
flaggat värde sparas i verifierstegets telemetri
(`meta.postStreamSteps.verifier.contactFactFindings`).

[Capability-bryggan](../../src/lib/gen/capability-dossier-bridge.ts) undertrycker
kontaktleverans när formulärsignalen enbart kommer från identifierade
autentiseringsformulär i samma klausul. Separata formulär efter exempelvis
`login, then` behåller den ordinarie bryggan.
Tidigare briefval följer den ordinarie capability-unionen och F2/F3-scope.

[Den typade kundordern](../../src/lib/builder/customer-intent.ts) skiljer
ämnet från funktioner som kunden vill ha, uttryckliga bortval, bevaranden och
namngivna komponenter. Deep Brief tolkar kundtexten i samma strukturerade
modellanrop. Vanliga uppföljningar och byggstarter utan en aktuell serverbrief
gör en kort separat tolkning. Varje punkt måste citera ett ordagrant utdrag
från den aktuella kundordern för att tolkningen ska styra bygget.

Funktions- och recepturvalet använder positiva önskemål. Bortval gäller även
efter att dossierförslagen har förenats. Kända bortval finns kvar i
versionskontinuiteten tills kunden aktivt ber om funktionen igen. Den typade
ordern följer med i systemprompten och versionsmärks i orkestreringssnapshoten.
Om tolkningen inte går att validera används befintlig inferens.

Vid uppföljningar går uttryckligt beställda ämnessidor till planeringen för
namngivna rutter. Tilläggsavsikten knyts till varje ämnesklausul, så ett samtidigt
redigeringsmål inte blir en ny rutt. Välkända sidtyper återanvänder befintliga rutemönster och
övriga ämnen får en innehållsrutt från ämnesnamnet. Den första sidans
innehållsämne kan därmed planeras separat från senare beställda undersidor.
Inloggningsformulär behåller formulärvalidering. Kontaktmejl följer det separat
beställda kontaktbehovet, med sparade briefval och versionsförmågor i den
befintliga dossierunionen.

Den råa användartexten, user message och chatthistoriken är requestunderlag.
User prompt ska inte dupliceras som systemkontext. Typen
[GenerationInputPackage](../../src/lib/gen/generation-input-package.ts) äger
de beslutade orkestrerings-/systemdelarna; hela modellrequesten ägs fortfarande
av requestlagret.

## Alinas roll i ett bygge

Alina kan besvara en fråga, föreslå en snabbändring eller beställa en ny byggtur med `start_build`. En byggorder innehåller prompt, etikett och motivering. Byggmotorn använder valt byggläge, validerad brief, tidigare version och sparad variant för att välja scaffold, variant, dossier och tillägg i systemprompten. En order går genom samma orkestrering som ett manuellt bygge. Direkt snabbändring har en separat, avgränsad filväg med chattens medgivande.

Modellreglaget väljer resursnivå. **Extra hög** använder Astra eller Claude Opus 5.5 i byggmotorn och **Super** Claude Fable 5.2. En vanlig hälsning går till gatewayens snabba Sol när modellroutning är på. En granskning av fel går till Astra. En uttrycklig fråga om sajtens utseende kan i stället gå direkt till Responses med versionsägda skärmbilder. Kodgranskning, skärmbildsbedömning och verifierad interaktion är olika underlag. [Modellöversikt](../../config/ai_models/00-overview.md)

### Parallella underagenter via Responses

Dagens generator använder en modellström per anrop. `stepCountIs` begränsar verktygssteg i samma tur. OpenAI erbjuder separat delegering genom `client.beta.responses.create` med `betas: ["responses_multi_agent=v1"]` och `multi_agent.enabled`. Det installerade OpenAI-SDK:t stöder betan. Sajtmaskins nuvarande AI SDK-adapter för generatorn exponerar inte dessa agenthändelser.

Ett första jämförelseprov kan låta två underagenter läsa samma frysta byggunderlag och oberoende granska mobil layout respektive användarflöden. En huvudagent väger ihop fynden och står ensam för filändringar. Vid ett senare prov med parallell kod ska varje uppgift ha egna filer och lämna ett ändringsförslag till huvudagenten. Integrationen behöver attribuera svar och verktygsanrop till rätt agent, avbryta hela trädet och koppla sammanlagd tokenförbrukning till samma byggversion. Ett tak på samtidiga underagenter begränsar samtidighet. Det behövs också ett tak för kostnad och körtid. Jämför samma beställning på en agent och flera med funktion, mobil/desktop, latens och API-kostnad som utfall. [OpenAI:s guide till multi-agent](https://developers.openai.com/api/docs/guides/responses-multi-agent)

## Fas 2 — Orkestrering och codegen

| Beslut eller gräns | Kodankare |
| --- | --- |
| Scaffold, routes, dossier-val, kontrakt och BuildSpec | [orchestrate.ts](../../src/lib/gen/orchestrate.ts), [build-spec/](../../src/lib/gen/build-spec/) |
| Finaliserat typat byggunderlag och lineage | [generation-package.ts](../../src/lib/gen/orchestrate/generation-package.ts), [generation-input-package.ts](../../src/lib/gen/generation-input-package.ts) |
| Budgeterad systemkontext och source receipt | [system-prompt/](../../src/lib/gen/system-prompt/), [config/prompt-core/](../../config/prompt-core/) |
| Modeller, verktyg och SSE | [engine.ts](../../src/lib/gen/engine.ts), [stream-format.ts](../../src/lib/gen/stream/stream-format.ts) |
| Scaffold/variant/dossier-semantik | [scaffolds/](../../src/lib/gen/scaffolds/), [scaffold-variants/](../../src/lib/gen/scaffold-variants/), [dossier-system](../contracts/dossier-system.md) |

Finalize får redan beslutade byggdelar via `GenerationFinalizeInput`.
Source receipt byggs efter promptbudgetering och får inte rekonstrueras av
konsumenter; valda källor kan vara bortprunade. Importerade projekt behåller
sin scaffold-lösa struktur och kontraktslineage.

Error-log RAG ägs av [rag/](../../src/lib/gen/rag/) och dess systemprompt-injektion.
Det produktionsgemensamma indexets råa fault-text redakteras vid rendering.
SSE-fasmätning ägs av `computeStreamPhaseTiming` i `stream-format.ts`; den är
inte samma klocka som `generation_telemetry.durationMs`. Modellernas thinking-
kanal beskrivs i [10-own-engine.md](../../config/ai_models/10-own-engine.md).

Valfri [preview-prewarm](../../src/lib/gen/preview/preview-prewarm.ts) är best effort:
den publicerar ingen version, preview-URL eller sessionpekare före finalize.
En förvärmd installation bevisar aldrig readiness. Lease, åtkomst och
övertagande följer [preview-session-contract](../schemas/preview-session-contract.md)
och [ENV](../ENV.md); aktivering kräver dess befintliga flagga.
Skelettets `package.json` är baslinjen plus de valda dossierernas
manifestberoenden (scaffolds tillför inga paket). Flaggan är av som standard och
ska mätas med installtelemetrin (`installType`, `durationMs`, `seededFrom`)
innan den slås på.

## Fas 3 — Finalize, verifiering och preview

[Runner](../../src/lib/gen/stream/finalize-version/runner.ts) är ingången.
[Fast path](../../src/lib/gen/stream/finalize-version/fast-path.ts) äger den faktiska
ordningen: Normalize/syntax och eventuell bildmaterialisering → komplett
projektberedning/preflight → riskstyrd semantic verifier → persist → preview.
Fas-id:n för UI/telemetry finns separat i
[finalize-pipeline-contract.ts](../../src/lib/gen/stream/finalize-pipeline-contract.ts).

[prepareGeneratedProjectCandidate](../../src/lib/gen/stream/finalize-merge.ts)
delar parse/merge mot scaffold eller exakt basversion mellan runtime, partiell
repair och eval. [Preflight](../../src/lib/gen/stream/finalize-version/preflight-phase.ts)
fullbordar kandidaten med runtimefiler, env-artefakter, dossier-/routeskydd och
eventuell partiell repair **före** semantic verifier. Verifiern ser därmed hela
projektet som ska sparas, inte bara modellens emitterade del.

Verifier-reparationer återbereds genom samma preflight före bekräftelsen.
Ändrad kandidat gör tidigare raw-output-bevis otillräckligt för verifier-skip.
Env-krav får granskas, men env-värden redakteras ur modellvyn och den vyn
får aldrig skriva över persisterade env-bytes. Modell-emissioner och
deterministiska tillskott hålls isär. Ägare: [fast-path.ts](../../src/lib/gen/stream/finalize-version/fast-path.ts)
och [verifier-phase.ts](../../src/lib/gen/stream/finalize-version/verifier-phase.ts).

Beställda publika sidor ska gå att nå (F14). På första bygget lägger
[nav-synken](../../src/lib/gen/scaffolds/sync-nav-from-route-plan.ts) till en
menylänk för varje planerad sida på första nivån som har sin sidfil men saknar
länk i header, sidfot eller meny. Länken skrivs i scaffoldens `navSurface`-fil,
och bara om en annan fil importerar den. Menyn ska vara en enda array som
renderas med `.map(`, med poster av exakt `{ label|name|title, href }` som
strängar, i valfri ordning och med eller utan `as const`/`satisfies`. Menyn
måste ha minst en intern länk och får inte heta som en lista med sociala
länkar eller språk. Typerna prövas strikt, eftersom en ny sökväg annars kan
ge typfel i kundens sajt. Förekommer `typeof <menynamn>` i headern eller i en
fil som importerar den läggs ingen länk till, inte heller när det är en
prop-annotering. Har menyn en typannotering eller `satisfies` måste
elementtypen uttryckligen säga `href: string` och `string` för textfältet,
direkt eller i en `type`/`interface` i samma fil. En ren `as const` utan
`typeof` ändras. Finns en
post med samma text redan (till exempel ankaret `Om oss → /#om`) läggs ingen
ny till. Menytexten är svensk: planens namn, vanliga engelska namn översatta,
annars slugen som text. Dynamiska sidor, undersidor och tekniska sidor (tack,
villkor och policyer, inloggning, konto, kassa, sök) tvingas inte in i menyn.
Ingen sida raderas. En meny i annan form, till exempel `{ id, label }` som
renderas som `#${id}`, eller med typer som inte klarar prövningen ändras
inte. Då står en icke-blockerande varning kvar från
[preflight-passet](../../src/lib/gen/stream/finalize-preflight/passes.ts).
I byggkvalitetsfixturerna läggs länken till i 3 av 11 headers (Lyktrutan).
Linje typar en prop med `typeof` och lämnas; Tenn och Runa har formen
`{ id, label }`. Saknas menyfil helt
prövas länkarna mot alla filer i stället för att passet tiger.

Verifiern får veta vilket läge bygget är i. I designläget räcker lokal
bekräftelse för ett formulär märkt `data-demo-only`. Verifiern kan stryka ett
fynd om utebliven leverans när fyndets källposition matchar ett märkt formulär
i en klientkomponent under en App Router-rot som monterar Sonner Toaster.
Hanteraren ska enbart avbryta standardsubmit och visa en Sonner-toast.
Trasiga kontroller och övriga fynd
rapporteras som vanligt. I integrationsläget krävs riktig leverans.

På vanliga byggturer visas kvarstående verifierarfynd i chattkvittot, med
detaljerna i dess tekniska del. Finns modellprosa kompletteras den med
kvarstående fynd, behållna filer eller blockerad förhandsvisning när det
behövs. Samma tillägg sparas i meddelandet och skickas som `turn-summary`.
Ägare
`buildVerifierSystemPrompt` i [verifier-pass.ts](../../src/lib/gen/verify/verifier-pass.ts)
och [turn-summary.ts](../../src/lib/gen/stream/turn-summary.ts).

[RepairGate](../../src/lib/gen/autofix/llm-repair-gate.ts) används för residual
efter deterministiska kontroller; samma `RepairLedger` deduplicerar arbetet
inom finalize. Warm-tsc och dossier-SDK-gränsen beskrivs i
[warm-cache-setup](../runbooks/warm-cache-setup.md).

[Eval](../../src/lib/gen/eval/runner.ts) återanvänder kandidatberedningen och
preflight. Runtimekontroller och syntax bedömer `canonicalRuntimeFiles` och
dess serialisering; råoutput och emitterad UI-yta har separata checks.
En offline-eval sparar ingen version och startar ingen preview-VM:
[eval/README.md](../../src/lib/gen/eval/README.md).

Preview är primärt en körande preview-host/VM, ägd av
[preview-session.ts](../../src/lib/gen/preview/preview-session.ts). Patch/update-
val, versionsidentitet, fallback och äldre shim-URL:er hör till
[preview-session-contract](../schemas/preview-session-contract.md).
Dossier-scopade `env.example` och pipeline-`.env.local` beskrivs i
[env-flow](../contracts/env-flow.md) och [ENV](../ENV.md); runtime-VM:ens env-merge
är en separat gräns.

## Follow-up-regler

[follow-up-freeze.ts](../../src/lib/gen/orchestrate/follow-up-freeze.ts) äger
bevarande, redesign-upplåsning och F3-capability-scope. Scaffold och variant
fryses normalt, routes är ett golv och capabilities bevaras. Explicit
borttagning vinner över promptinferens, tidigare brief, filbevis och
godkännanden; delade dossierpaths behålls för kvarvarande ägare. En capability
vars alla dossiers bara är instruktioner (inga filer, env-nycklar eller
beroenden) återställs inte av golvet: den har inget eget att tappa, och
instruktionerna hör bara hemma i den runda som ber om saken.

I F3 begränsas capability-golvet till aktuell beställning, durabla
godkännanden och basversionens filbevis, även när resultatet är tomt.
`selectedDossierIds` är byggavsikt; endast slutligt filbevis eller explicit
borttagning rensar pending. Planerade dossier-filer kan kräva codegen även
när deras env-nycklar inte blockerar build. Saknas arbete skapar finalize-design
i stället en ny F3-version med samma filer som F2, och gatar den nya versionen.

En codegen-ström per chatt och builderns interaktionslås skyddar samtidighet.
Bakgrundsverifiering (`verifying`) låser inte när versionens förhandsvisning
redan är live; en ny send avbryter då den gamla verifieringen.
Redis-låsfel stänger generationen med ett explicit fel. Gate/readiness använder
föredragen version så en misslyckad F3-head inte ersätter en fungerande F2-design.

Versionens `generation_telemetry.meta.dynamicContextPruning` innehåller `keptBlockKeys`, `droppedBlockKeys` och på nya körningar `truncatedBlockKeys`. Kortade nycklar ingår i behållna. För äldre kvitton utan kortningsfältet är det okänt om ett behållet block kom med i sin helhet. Uppskattade tokens kommer från packaren. Faktisk förbrukning finns i leverantörens usage. Källkvittot redovisar mallbild och textkanal var för sig. Ett gemensamt dossierblock visar inte exakt vilka filer som överlevde en kortning. Se [scaffoldkontraktet](../contracts/scaffold-system.md).

## F2/F3-regler

F2 (`design`) bygger demo; F3 (`integrations`) startas genom ett explicit val.
Promptord om exempelvis Stripe får inte själva byta lifecycle stage.
Dossiers äger demo/fallback, env-enforcement och leveransbevis:
[dossier-system](../contracts/dossier-system.md), [env-flow](../contracts/env-flow.md).
Placeholders är aldrig integrationsbevis.

[runVersionPostchecks](../../src/lib/gen/verify/server-verify/verify-run.ts)
äger den sammanhållna efterkontrollen: bildförberedelse → omläst `files_revision`
→ väntad previewpersistens/readiness → serverägt produktresultat → en relevant
kvalitetsgrind. Samma versionslås och ursprungliga request-deadline följer kedjan.
[generation-stream-post-finalize.ts](../../src/lib/providers/own-engine/generation-stream-post-finalize.ts)
anropar denna ägare; klienten observerar status utan egen efterkontrollkö.
Versionspollens [begränsade väckning](../../src/lib/hooks/postcheck-recovery.ts)
kan efter fem minuter be servern återuppta senaste ofärdiga designversion,
även vid återöppning. GET av filer läser bara sparad snapshot, och Spara
startar inget extra bildarbete. SSE-done bevisar inte färdig versionslivscykel.

Klientens separata Deep Brief skickar sitt befintliga usage-kvitto i
`X-Brief-Usage-Claim-Key`; det följer med briefen till
[versionsavräkningen](../../src/lib/api/engine/chats/credits-handler.ts).
API:t bekräftar en faktiskt sparad kostnadsrad innan kvittot utfärdas eller
briefen cacheas. Vid saknat kvitto stoppas sajtbygget utan automatisk betald
fallback. Båda kvittonycklarna sparas atomiskt i den första billingmarkören,
före attribuering och debitering. Den befintliga
[billing-recovery-ägaren](../../src/lib/db/services/generation-billing.ts)
binder även chatlösa brief-rader, men bara för samma billingägare och exakt
kvitto, aldrig genom att gissa efter session/tid. Cacheträffar ger inget nytt
betalt kvitto; en redan versionsbunden rad flyttas inte till en annan version.

Serverns [resume-route](../../src/app/api/engine/postchecks/route.ts) använder
samma kedja och bestående återstartsbudget. Routen är inte schemalagd i
`vercel.json`; återstart utan en öppen builder kräver separat godkänd
schemaläggning och runtimeverifiering. Builderns autentiserade
[POST-route](../../src/app/api/engine/chats/[chatId]/postchecks/route.ts) väljer
endast den egna chatten/versionen och återanvänder samma serverägare, lease och
ursprungliga kostnads-/försöksbudget. Ett accepterat väckningsanrop är inte ett
godkänt verifieringsresultat; UI läser fortfarande det bestående resultatet.

F2:s RenderGate och strömmad F3:s ReleaseGate/readiness ägs av serverkedjan.
Den explicita deterministiska finalize-design-forken behåller sitt gate-anrop
via [runF3FinalizeAction](../../src/lib/builder/f3-finalize-action.ts).
En oläsbar postcheck-dom är aldrig pass; F3 släpper bara
`passed` eller `allowed_skip`. Gate mot exakt version/revision, lease, promotion,
`superseded` och readiness/deploy-paritet ägs av
[quality-gate-flow](quality-gate-flow.md) och
[engine-version-lifecycle.ts](../../src/lib/db/engine-version-lifecycle.ts).

F3 tool-only-continuation är durabel och har en loop-breaker. Godkännande
tvingar codegen; avvisande avslutar utan generation. En live-marker får
auto-godkännas en gång, men en marker från återläst historik får inte auto-köras.
Retry-rundorna kan debiteras. Ägare: [f3-continuation.ts](../../src/lib/gen/stream/f3-continuation.ts)
och [f3-continuation-phase.ts](../../src/lib/api/engine/chats/chat-message-stream/f3-continuation-phase.ts).

## Fast Edit Lane

[quick-edit/](../../src/lib/gen/quick-edit/) skapar en immutable minor-version
från exakta ändringar utan LLM, scaffold-rematch eller dossier-selection.
Den körs inte på F3-versioner. Syntaxgrinden avvisar försämrad parsbarhet;
kodvyns mänskliga sparning kan uttryckligen stänga av grinden för halvskriven kod.
Inspector-borttagning kräver en adresserbar AST-nod och får inte göra filen oparsbar.
Preview patchas när kontraktet tillåter det, annars startas full preview.

## Generationskostnad och credit-debitering

Kodankare: [llm-usage.ts](../../src/lib/db/services/llm-usage.ts) för anrop/tokens,
[generation-billing.ts](../../src/lib/db/services/generation-billing.ts) för
versionsbunden settlement/avstämning och
[credits-handler.ts](../../src/lib/api/engine/chats/credits-handler.ts) för admission.
Rate card: [pricing.json](../../config/ai_models/pricing.json).

Debitering bygger på loggad usage och en fryst prisregel per version. Kostnad
och saldo lagras som heltal:

```text
providerCostOre = round(providerCostMicroUsd × usdToSekOre / 1 000 000)
billableOre     = round(providerCostOre × markupBasisPoints / 10 000)
credits         = ceil(billableOre / sekPerCreditOre)
```

Reasoning räknas inte igen ovanpå output. Cache-kategorier och long-context-pris
beräknas per anrop; senare adminändringar skriver inte om historiska transaktioner.
Det är en kostnadsberäkning från usage/rate card, inte slutlig leverantörsfaktura.
Organisationsvid kontoavstämning är adminskyddad serverfunktion, aldrig
debiteringens hot path eller en klientexponerad adminnyckel. Webhooken äger inte
vanlig strömmad usage.

Ett misslyckat anrop (`ok: false`) som förbrukat tokens är vår
leverantörskostnad: det räknas i markörens `provider_cost_*` och i admins
självkostnad (`SM-170`). Kundens pris är oförändrat: det byggs bara på de
lyckade anropen (`customerCostMicroUsd` i `buildGenerationQuote`). Ett
misslyckat anrop med tokens, också ett svar som klipptes vid längdtaket
(`output_truncated`), står utanför kundens pris, dess fullständighet och dess
skattningsmärke, och märks `customerBillable: false` i `price_breakdown.calls`
(samordnarens beslut på granskningen av #2235). Ett misslyckat anrop utan tokens
kostar inget. Saknar en modell pris larmar avräkningen i loggen
(`[generation-billing] Model without a price`, `SM-175`); väntar kundens pris
bara på ett pris skriver den pristabellens innehållsversion
(`price_breakdown.unpricedAtPriceVersion`, en hash av tabellens modeller och
priser), och avstämningen tar sedan upp markören igen först när ny usage kommit
eller en modell eller ett pris i tabellen ändrats, också när
`schemaVersion` och `verifiedAt` står kvar. Larmet loggar samma
innehållsversion (`priceTableContentVersion`) bredvid `MODEL_PRICE_VERSION`
(`SM-211`). Väntar bara vår egen kostnad på ett pris (ett misslyckat anrop på
en modell utan pris, `ownCostUnpricedModels`) skrivs innehållsversionen under
en egen nyckel (`ownCostUnpricedAtPriceVersion`), och avstämningen tar upp
markören en gång när den inte är tabellens nuvarande, oavsett status, så att
vår kostnad räknas om när priset finns (`SM-208`). Kundens pris och markörens
status berörs inte.

1 kr = 1 credit: `sekPerCreditOre` är 100 och får aldrig överstiga listpriset,
Startpaketets pris per credit (`CREDIT_PACKAGE_SEK_PER_CREDIT_ORE` i
`credit-packages.ts`). De större paketen säljer credits billigare (2026-12-07);
rabatten tas ur marginalen och ändrar inte hur många credits ett bygge drar.
Admin kan inte spara ett högre värde, och en äldre lagrad rad (migrationens 300)
läses och fryses som listpriset. Admission kräver startkravet i `GENERATION_START_CREDITS`
([pricing.ts](../../src/lib/credits/pricing.ts)), aldrig lägre än åtgärdens fasta
pris. Planläget och importen (`/api/engine/chats/init`) drar bara sitt fasta
pris och kräver därför bara det (`fixedPriceOnly`).

Förvald nivå för ett nytt bygge är Hög (`DEFAULT_MODEL_ID`, ägarbeslutet
2026-12-11, som tar tillbaka Hög från H19 efter Mellan 2026-12-10) för alla
kundingångar: fri text, guiden, mall, import och kostnadsfri-länkarna.
`resolveNewBuildDefaultTier` i [pricing.ts](../../src/lib/credits/pricing.ts)
sänker förvalet till den högsta nivå saldot räcker till (Mellan, sedan Låg) när
kunden inte kan starta på Hög och inte har någon gratisversion kvar; byggaren
tillämpar den utan att ändra kundens eget val, och importen använder den för den
importerade chattens nivå. En befintlig chatt eller version utan sparad nivå
räknas och byggs på Mellan (`LEGACY_FALLBACK_MODEL_ID`). Grinden avgör alltid.
Provbyggen som en agent eller ett skript startar väljer Mellan själva
(arbetsregel); `npm run eval` kör Mellans modell och läser inte förvalet.

Stegen mellan klick och sparad version går på OpenAI:s snabba nivå (Fast,
`serviceTier: "priority"` i [manifestet](../../config/ai_models/manifest.json)):
briefen och tolkningen av beställningen (`brief_structured`), kodskrivningen
(`own_engine_codegen`), fixern (`autofix_llm`), reparationsslingan
(`server_verify_repair_llm`) och verifieraren (`post_generation_verifier`).
Manifestets nivå skickas bara på Vercels preview- och production-deployer
(`VERCEL_ENV`); lokalt (`next dev`, skript, eval, en hämtad Development-miljöfil)
går anropen på `default` (ägarbeslut 2026-12-11). `OPENAI_SERVICE_TIER` vinner
alltid ([service-tier.ts](../../src/lib/openai/service-tier.ts)).
Kundens avräkning tar påslaget gånger det OpenAI tar betalt för anropet, på den
nivå svaret säger att anropet kördes på (ägarbeslut 2026-12-11).
`createLlmUsageRecord` fryser `llm_usage.cost_microusd` på serverad nivå när
raden skrivs (`pricing_version` slutar på `:served-tier`, nivån står i
`cost_breakdown.priceTier`); en okänd eller oprisad nivå och Anthropic fryses på
standardpris. Rader som skrevs före ändringen står kvar på standardpris och räknas
aldrig om. Prissidans typiska kostnad och startkraven räknas på Fast-pris
([typical-generation-cost.ts](../../src/lib/credits/typical-generation-cost.ts)).
Öppningsbildens rad (fas `image`) märks Standard, eftersom Images API saknar
`service_tier`; priset är detsamma som förut. Alinas turer (fas `openclaw`) har
ingen `version_id` och ingår aldrig i en versions avräkning; en Fast-tur fryses
på Fast-pris som egenkostnad, en tur på standardvägen står som okänd
([openclaw-gateway.md](../runbooks/openclaw-gateway.md)).

`llm_usage.run_id` är körningens egen nyckel: requestens `claimKey`, som också
står på radernas `meta.claimKey`. Raderna före finalize har den redan; finalize
behåller den för första passet och lägger till `:repair-N` för en reparation
(`finalizeUsageRunId` i
[llm-usage.ts](../../src/lib/observability/llm-usage.ts)). Före 2026-12-12 var
första passet alltid texten `root` och reparationerna `repair-N`, så äldre rader
går inte att skilja per körning på `run_id`.

Finalize etablerar billing-marker och append-only claim-nycklar före best-effort
usage-attachning. Settlement låser billing-/användarraden och uppdaterar saldo,
transaktion och billing atomiskt. En levererad version får dra saldot till högst
`GENERATION_OVERDRAFT_CREDITS` (10) under noll; resten skrivs av, sparas som
`price_breakdown.writtenOffCredits` och tas aldrig ut vid senare avstämning
(status `written_off`). Negativt saldo stoppar nästa debiterbara åtgärd tills
kontot fyllts på; nedladdning spärras aldrig. Fasta drag (mall, import,
planläge, frågeguide, analys, tips, publicering) får aldrig ge minussaldo.
Går bygget under noll får kunden nytt saldo och avskrivning i `done`
(`creditNotice`). Admin redovisar Debiterat och Marginal netto, exklusive moms
(`CREDIT_PACKAGE_VAT_PERCENT`), och räknar en äldre rads kreditvärde högst till
listpriset; avskrivna credits räknas inte som intäkt.
Sena repair-/verifier-anrop avstäms idempotent först när finalize-markören finns.
Usage ensam får aldrig claima en slutförd version eller gratisrättigheten.

Manuell repair av äldre/importerad version kräver egen icke-gratis admission.
Den skapar en marker med `free_generation_eligible = false` och en DB-tidsgräns
för ny usage; nya claims flyttar inte tidsgränsen eller den frysta prisregeln.
VM-quality-gaten använder ingen LLM och skapar inte en sådan marker.

Anonyma får inte generera. Ett konto får sina tre första slutförda own-engine-
versioner gratis på nivån Låg, Mellan eller Hög (`FREE_GENERATION_VERSIONS`,
ägarbeslut 2026-12-07, H25), i praktiken ett bygge och två ändringar.
Avräkningen räknar kontots gratisavräknade versioner under samma användarlås,
så samtidiga byggen aldrig ger fler än tre, och `free_generation_available`
står kvar tills den tredje är avräknad. Planläge, manuell reparation, mall,
import, kampanjprojekt och Extra hög tar ingen plats, och ett bygge utan
färdig version förbrukar inget. En gratisversion förblir gratis vid
idempotent/sen usage. En version som återställts efter att vår leverantör
eller infrastruktur bröt strömmen, eller som sparats efter att leverantörens
ström slutade före sitt sista besked (`interruptedByOurFault`, ägarbeslut
2026-12-12), tar ingen plats och avräknas till 0 credits, även vid sen usage,
med status `stream_interrupted_unbilled` när priset är komplett;
leverantörskostnaden står kvar på raden. Högst två reparationer av en sådan
version är gratis, vem som än startar dem; den tredje och följande körs bara
när kunden valt att betala, och går då genom startkravet och debiteras på sin
egen usage (tabellen nedan). En version som den obligatoriska kvalitetsgrinden
slutligt stoppar tar heller ingen plats och kostar 0 credits (D04, se
«Slutligt stoppad» nedan). Avbryt, en klient som lämnar ett
bygge som inte körs klart, ett avklippt svar och ett okänt fel debiterar den
återställda versionen som förut. Ett bygge som fortsätter utan klienten och
där vårt fel sedan bryter strömmen omfattas av undantaget. Ett 402-svar i byggaren öppnar modalen med «Köp credits»
och sparar kundens text. Testkonton får kostnadsspår utan credit-drag. Saknat usage/pris innebär
avstämningsbehov utan reservdrag, oberoende av gratisrättigheten. Informations-
API:t (`/api/credits/check`) svarar med grindens beslut (`evaluateCredits`) och
annonserar gratisrättigheten endast för explicit codegen på Låg, Mellan och Hög.

Durabla pending-rader och claims ger admin en retryväg om attachning bröts.
Avstämning får också ta upp nya marker-avgränsade usage-rader; saknad billingrad
infereras aldrig ur usage. Ekonomispåret saknar innehålls-FK och överlever normal
innehållsstädning. Operatören granskar utfallet i `/admin/genereringar`.

### Fel, avbrott och debitering per händelse

Ägare: [generation-stream.ts](../../src/lib/providers/own-engine/generation-stream.ts)
(felet och vem det tillhör), [provider-error-messages.ts](../../src/lib/providers/own-engine/provider-error-messages.ts)
(`providerFault`, `isOurFault`), [generation-billing.ts](../../src/lib/db/services/generation-billing.ts)
(undantaget och bokningen av reparationer under taket),
[waived-version-repair.ts](../../src/lib/api/engine/chats/waived-version-repair.ts)
(taket i autofix-strömmen och 409-svaret) och
[kostnadsfri-free-build-guard.ts](../../src/lib/db/services/kostnadsfri-free-build-guard.ts)
(kampanjens försök). «Vårt fel» är ägarbeslutet 2026-12-10; undantaget för
versioner och taket för reparationer är ägarbesluten 2026-12-12 («ja», «ja 2»).
Att en gratis reparation alltid kostar 0 och att vårt fel inte förbrukar
kundens kampanjförsök är granskarbeslut 2026-12-12 på Jakobs uttryckliga
delegation, antagna av Jakob samma dag. Att taket gäller alla ingångar, att
den tredje reparationen kräver kundens val och när en gratisbokning lämnas
tillbaka är samordnarens beslut; genomförandet är agentens. Att en version som
den obligatoriska kvalitetsgrinden slutligt stoppar kostar 0 och inte
förbrukar någon gratisversion är D04 (beslutsdokument 05, 2026-12-12,
granskarens beslut på Jakobs uttryckliga delegation, antaget av Jakob samma
dag). Att undantaget aldrig faller, att återbetalningen saknar tak, att tre
underkännanden per dygn spärrar nya byggstarter och att vårt eget fel skiljs
från ett underkännande är Jakobs preciseringar A–D i hans meddelande till
samordnaren 2026-12-12. Det som stycket «Slutligt stoppad» kallar agentens val
är genomförandet.

| Händelse | Credits | Gratisplats | Räknat kampanjförsök | Reparation |
| --- | --- | --- | --- | --- |
| Leverantörsfel utan version (kvot, ogiltig nyckel, kapacitet, 5xx), också när kunden tryckt Avbryt | Inga | Ingen (ingen version) | Nej: raden med `OUR_FAULT_LOG_PREFIX` dras av | Ingen version |
| Infrastrukturfel utan version (vår databas eller vårt nätverk), också mitt i en fil eller när kunden tryckt Avbryt | Inga (F07; tidigare fast pris) | Ingen | Nej: raden dras av | Ingen version; en gratis reparationsbokning lämnas tillbaka |
| Accepterad bygg- eller reparationsorder som slutar utan version av annat skäl (text utan kod, `stream_ended_without_version`, tomt svar, avklippt svar utan kod eller med en halv fil, `customer_form_scope_unresolved`, ett registerblock som inte kunde verifieras (`registry_block_unverified`), F3-spärrens tredje runda utan kod, verktygsanrop som slutar tomt, ett oklassat fel, en fråga som systemet ställer efter att modellen misslyckats: tyst F3-runda, F3-runda 2 som bara föreslår igen, trasigt integrationsanrop) | Inga (F07); usage står i `llm_usage` som vår kostnad | Ingen | Ja, som förut (ingen rad för vårt fel) | Ingen version |
| Ofullständig leverantörsström utan version (`provider_stream_incomplete`) | Inga | Ingen | Nej: raden dras av | Ingen version |
| Delversion efter vårt fel: återställd, eller sparad efter ofullständig ström | 0 (`stream_interrupted_unbilled`), också för sen usage | Ingen | Nej. Återställd: raden dras av. Sparad efter ofullständig ström: ingen egen rad; snabbkampanjens markör bär `quickBuilderInterruptedByOurFault`, så platsen räknas inte, varken behållen eller släppt av verifieringen | Två gratis, sedan vanliga (raderna nedan) |
| Version som kvalitetsgrinden slutligt stoppar (D04, definitionen nedan): underkänd kod eller vårt eget fel i kontrollen | 0 (`quality_gate_rejected_unbilled` respektive `verification_failed_unbilled`), också för sen usage, utan tak och oavsett markörens ålder; det som drogs vid finalize medan kontrollen pågick går tillbaka, en gång | Ingen; en plats som togs vid finalize lämnas tillbaka | Kampanjens markörer följer sina egna regler (oförändrat) | Två gratis, sedan vanliga (samma räknare som raderna nedan) |
| Kontrollen pågår, grinden avstängd, inte konfigurerad eller otillgänglig, rådgivande varning, ersatt av en nyare version, reparation som väntar på kundens val, publicerad version | Som förut | Som förut | Som förut | Versionens vanliga regel |
| Beställning som en gång godkänts och sedan fälls (kundens egen ändring, en autofix på plats), som kunden själv ändrat medan den var öppen (`edited`), eller en delversion som strömmen sparade och fällde efter ett stopp som inte var vårt fel: Avbryt, en klient som lämnat, ett avklippt svar, ett okänt fel (`recovered`) | Som förut: debiterad, inget utslag | Behålls | Oförändrat | Versionens vanliga regel |
| Stoppad version som senare godkänns (en gratis reparation accepteras automatiskt eller av kunden, en ny körning går igenom) | 0 för originalbygget och de gratis reparationerna, för alltid; bara en betald reparation (3+) debiteras, på sin egen usage | Den återlämnade platsen förblir återlämnad | Oförändrat | Versionens räknare som förut |
| Tredje underkännandet (`rejected`) för samma konto inom ett rullande dygn | Varje stoppad version kostar ändå 0; nya byggstarter nekas sedan med 403 `quality_gate_build_block` före modellanrop, tills fönstret glidit eller en admin öppnat | Som förut | Oförändrat | De två gratis reparationerna per version går som vanligt; en betald reparation är en ny beställning och nekas med samma 403 före modellanrop, på alla vägar (samordnarens tolkning av B och C, F07 steg 2) |
| Femte slutliga ordern utan version till kostnad 0 (raden om order utan version ovan, där modellen svarade; aldrig efter ett kastat eller oklassat fel, en fråga som systemet ställt eller en systemstartad autofix, se «Tak för order utan version») för samma konto inom ett rullande dygn | Varje sådan order kostar ändå 0; nya byggstarter och uttryckligen betalda nya reparationer nekas sedan med 403 `unbilled_order_build_block` före modellanrop, tills fönstret glidit eller en admin öppnat (samordnarens gränsvärde, F07 steg 5) | Som förut | Oförändrat | Som spärren på tre underkända; de två taken summeras aldrig |
| Tionde slutliga ordern utan version till kostnad 0 som kunden själv kan upprepa (`change_not_applied`, en begäran som leverantören nekar som för lång eller för stor) för samma konto inom ett rullande dygn | Varje sådan order kostar ändå 0; nya byggstarter och uttryckligen betalda nya reparationer nekas sedan med 403 `repeated_order_build_block` före modellanrop, tills fönstret glidit eller en admin öppnat (samordnarens beslut 2026-12-14, `SM-214`) | Som förut | Oförändrat | Som taket på fem; taket summeras aldrig med de fem, och håller båda svarar de fem |
| Order utan version till kostnad 0 efter ett annat kastat fel eller ett pipelinefel som inte är modellens utfall, och i en systemstartad autofix som servern verifierat även varje slut som annars räknas mot de fem eller tio | Inga; ordern skrivs i journalen (`f07-unbilled-journal`) men räknas i inget tak och spärrar aldrig kunden (samordnarens beslut 2026-12-14) | Ingen | Ja, som förut | Ingen version |
| Autofix på plats som vårt fel bröt (leverantör, vår databas eller vårt nätverk) på en version som redan har en vanlig markör (`SM-180`) | Begärans egen usage 0: den stoppas som `our_fault` på sin nyckel; resten av versionen som förut | Som förut | Oförändrat | Versionens vanliga regel |
| Samma delversion när kunden trycker Avbryt eller lämnar ett bygge som inte körs klart | Versionens usage som förut | Som en vanlig version | Ja, om inget fel från oss kom före avbrottet | Versionens vanliga regel |
| Avklippt svar (längdtak, `output_truncated`) | Versionens usage utan det avklippta anropet, som förut; anropet är vår kostnad (`SM-170`); utan version inga (F07) | Som en vanlig version | Ja | Versionens vanliga regel |
| Dubbla callbacks (två `done`, ny avräkning, sen usage) | En gång: `createCommitCreditsOnce` släpper bara det första anropet, och settlement är idempotent under markörens radlås | Högst en per version | En tur per kundrad | Oförändrad |
| Återanslutning med samma begäran (samma beställnings-id) | Inget nytt drag: en pågående beställning svarar 409, och det fasta priset har beställningens id som idempotensnyckel | Ingen ny | Ingen ny tur | Oförändrad |
| Reparation 1–2 på en version med undantag (Fixa-knappen, Alinas `request_repair`, automatisk autofix, manuella rutten, deployreparationen) som skriver versionen | 0, också för sen usage | Ingen | Nej (ingen kundtur) | Gratis och utan startkrav (inget saldo krävs); bokad under markörens radlås |
| Reparation 1–2 i autofix-strömmen som kreditgrinden släppt in och som slutar utan version av annat skäl än vårt fel (ett svar på en fråga i stället för ett bygge, Avbryt, en klient som lämnat, tomt eller avklippt svar, en ändring som vakterna backade, ett fel som inte är vårt) | 0: en gratisbokning drar aldrig det fasta priset `prompt.refine`; usage journalförs i `llm_usage` som vanligt | Ingen | Nej (ingen kundtur) | Gratisplatsen är förbrukad och räknas mot taket |
| Reparation 1–2 som uteblir av vårt fel (leverantörsfel, vår databas eller vårt nätverk, ett fel i vår kod efter att bygget startat, `version_busy`, `lease_unavailable`, 404 utan filer, `quality_gate_unavailable`, 500) eller som nekas innan kreditgrinden släppt in den | 0 | Ingen | Nej | Bokningen lämnas tillbaka |
| Reparation 3+ utan kundens val | Inga: servern svarar 409 `repair_cap_reached` innan något körs | Ingen | Nej | Ingen körning; kunden får erbjudandet «Reparera för credits» |
| Reparation 3+ efter kundens val (`acceptPaidRepair`) | Reparationens egen usage, också finalize-passens; utan version inga (F07), utom vid en fråga till kunden eller kundens stopp, som tar det fasta priset `prompt.refine` (H20) | Ingen | Nej (ingen kundtur) | Startkrav som en vanlig reparation (`prompt.refine`); 402 bär `notice`; vårt fel under reparationen ger 0 |

Deployreparationen («Publicera om med fix», `/api/v0/deployments/repair`)
följer reparationsruttens regler (`SM-199`): samma kostnadskontroll före
modellanropet (`prepareRepairBilling` i
[repair-billing-preflight.ts](../../src/lib/api/engine/chats/repair-billing-preflight.ts):
versionens tak, bokningen på en version med undantag, kreditgrinden med
fixerns startkrav och kontots spärr för en betald bokning), och fixerns usage
står på versionen under begärans nyckel. Förut saknade den usage en version,
så deployreparationen var gratis av misstag och gick förbi kreditgrinden. En
gäst får 401. En gratisbokning lämnas tillbaka när loopen inte levererade
något (en annan körning håller versionen, inga filer, ingen grind, en nyare
version) eller slutade av vårt fel.

Regeln gäller bara ett kodfel (samordnarens beslut 2026-12-14, inte ägarens
ord; → se [beslutsregistret](../decisions/README.md), raden 2026-12-14
Prissättning / deployreparationen följer reparationsregeln bara vid kodfel).
Byggloggen klassas inte; loopens egen kontroll avgör innan fixern körs
(`codeCheck` i [repair-loop.ts](../../src/lib/gen/verify/repair-loop.ts)).
Syntaxfel från esbuild, eller vår byggkontroll som underkänner koden, är ett
kodfel, och reparationen följer regeln ovan. Klarar vår byggkontroll versionens
kod oförändrad är felet inte sajtens kod (troligen värdtjänstens register,
nätverk eller kvot): ingen fixer körs, ingenting bokas eller debiteras,
versionen sparas oförändrad som reparation att acceptera, och svaret säger att
felet inte finns i sajtens kod (`notCodeError`). Kunde kontrollen inte avgöra
det (grinden kunde inte köras, underkände bara på vårt verktyg, eller loopens
mekaniska förpass ändrade koden) körs fixern på vår bekostnad. Vårt verktyg är
en kontroll med `repairable: false` och en install som värden klassar som vår
timeout, nätverk, slut på minne, dödad process eller tom utskrift
([gate-code-refusal.ts](../../src/lib/gen/verify/gate-code-refusal.ts), samma
läsning i reparationsrutten); ett paket som saknas eller en versionskonflikt är
kodfel. Vår bekostnad
betyder: bokningen lämnas tillbaka, också en betald; en betald begäran stoppas
som `our_fault` och avräknas direkt (`settleRepairInterruptedByOurFault`); och
loopens `rejected` blir `our_fault`. Samma sak gäller när leasen tappas eller
tidsbudgeten tar slut och raden går tillbaka till `pending` utan utslag.

Fixerns leverantörsfel är vårt fel i båda rutterna: fixern skickar felklassen
vidare (`providerFault` i
[llm-fixer.ts](../../src/lib/gen/autofix/llm-fixer.ts)), och en loop som
slutar utan reparation efter ett sådant fel rapporterar det
(`fixerProviderFault`). Detsamma gäller när reparationsruttens grind bara
underkände på vår install och ingen kontroll i körningen underkände koden, och
när ruttens egen kod kastar eller verifieringsmaskinen inte nås eller inte
svarar i tid (P2 på slutgranskningen av #2246), så länge ingen kontroll i
körningen redan underkänt koden och ingen reparation sparats (F1 på #2254):
då står `rejected` kvar, och en verifieringsmaskin som tappas efter en sådan
vägran fäller versionen i stället för att lämna den `pending`.
Reparationsrutten stoppar då en betald begäran som `our_fault`, lämnar sedan
tillbaka bokningen, också en betald, och ger versionen inget utslag. Stoppet
kommer först, som i deployreparationen: på en version med undantag läser det
begärans betalda bokning, som återlämningen tar bort (P1 på samma granskning).

**Skyddet mot omtag på vår bekostnad (`SM-223`, #2290).** Ägarbeslutet
2026-12-14 (→ se [beslutsregistret](../decisions/README.md), raden 2026-12-14
Prissättning / våra drift- och verktygsfel): verifierade drift- och
verktygsfel hos oss kostar kunden 0 och förbrukar inte kundens
misslyckandekvot; upprepningen begränsas av ett internt skydd. Gränserna är
samordnarens: högst 3 körningar på vår bekostnad per version och 10 per konto
under ett rullande dygn
([our-cost-guard.ts](../../src/lib/db/services/our-cost-guard.ts),
`OUR_COST_GUARD_PER_VERSION`, `OUR_COST_GUARD_PER_ACCOUNT`). Gränsen per
version gäller versions-id: en snabbändring, en återställning eller kundens
egen sparning ger ett nytt id, så det som håller över flera versioner är
kontots tio. En körning räknas en gång, under sin egen nyckel, när den slutat
på vår bekostnad: deployreparationens oavgjorda väg och fixerns
leverantörsfel där, varje `our_fault`-stopp som avräkningen skriver (vår
install, vår krasch, vakthunden, en reparation som vårt fel bröt) och
reparationsruttens slut av vårt fel (fixerns leverantörsfel, vår install,
tidsbudgeten, en krasch, en grind som inte nås).

Skyddet nekar två saker. (1) Vid gränsen körs ingen ny fixer på vår
bekostnad: loopen frågar skyddet efter sin egen kontroll och före fixern
(`beforeFixer` i [repair-loop.ts](../../src/lib/gen/verify/repair-loop.ts)),
och bara när fixern skulle köras på vår bekostnad (kontrollen återskapade
inget kodfel, eller grinden underkände bara på vårt verktyg). Versionen fälls
då utan ny körning, ingenting debiteras, bokningen lämnas tillbaka (också en
betald, och en betald begäran stoppas som `our_fault`), och avslaget skrivs i
journalen. Deployreparationen och reparationsrutten svarar 409 med
`code: "our_cost_retry_limit"`, `retryable: false`, `reopensAt` och texten
«Felet ligger hos oss och inget har debiterats. Vi har redan stått för
kostnaden för {3 körningar på den här versionen | 10 körningar på ditt konto}
det senaste dygnet, så fler automatiska försök är stoppade till {tid}. Du kan
fortfarande ändra själv eller kontakta oss.» Texten säger körningar, inte
reparationer, eftersom alla slag av körningar på vår bekostnad räknas (R4 på
granskningen av #2290). Efterkontrollkedjan ger versionen `our_fault` som
förut. (2) En ny byggstart (första bygget och följdbyggen) nekas när kontot
har 10 grindstopp på vårt verktyg under det rullande dygnet (samordnarens val
(a) på fynd B1 och beslutet om B1b i granskningen av #2290). Varje kontroll i
grinden är en verktygskörning mot kundens egna filer (install, bygge,
typkontroll, lint, ett saknat verktyg, full disk), så kundens kod kan framkalla
varje sådant stopp: ett `preinstall` som skriver ENOSPC, ett `postinstall` som
raderar typescript, en `.npmrc`. Varje sådant bygge kostar 0, så utan gränsen
gick det att bygga gratis hur många gånger som helst. Orsaken sätts på ett
ställe, där grindens utslag blir `our_fault` (`gateFailedOnlyOnOurTooling` i
[gate-code-refusal.ts](../../src/lib/gen/verify/gate-code-refusal.ts)):
`install_tooling` när en install föll på vårt verktyg, annars `gate_tooling`.
Båda räknas mot samma gräns, så ett nytt felslag räknas av sig självt. Stoppen
räknas fortfarande inte i kundens tak fem eller tio.
`prepareGenerationCredits` frågar skyddet under kontots lease, efter kundens
tak och före generering, bokning och debitering (`admitOurCostBuildStart`), och
svarar 409 med samma kod, `reason`, `limitReached`, `retryable: false`,
`reopensAt` och texten «Felet ligger hos oss och inget har debiterats. Dina
byggen har stoppats i vårt installations- eller kontrollsteg 10 gånger det
senaste dygnet, så fler byggen är stoppade tills vidare. Du kan bygga igen från
{tid}. Du kan fortfarande ändra filerna själv eller kontakta oss.» Byggaren
visar texten och stänger beställningen (`isDefiniteBuildRejection`). Avslaget
journalförs en gång under startens egen nyckel och räknas aldrig. Ett avbrott
i vårt install- eller byggsteg (registret nere, värdens minne, full disk, en
full installkö) räknas också, så en kund som bygger tio gånger under ett långt
avbrott kan stängas ute i upp till 24 timmar (D2 på granskningen av #2290).
`gate_tooling` täcker också våra egna konfigurationsfel i grinden (till exempel
ett verktyg som saknas i vår baslinje), som då stoppar varje bygge (R7 på
granskningen av #2290). Admin öppnar spärren genom att sätta `consumed_at` på
kontots `our-cost-run`-rader. När vakthunden fäller en väntande rad i
integrationsläget som är chattens senaste version som `our_fault` och betalar
tillbaka räknas stoppet alltid som `gate_tooling`, oavsett sammanfattningen och
oavsett om grinden hann starta (T1 och T1b, samordnarens regel): när kundens
filer väl finns går vårt avbrott inte säkert att skilja från kundens kod (en
byggkörning som hänger, en `next.config` som aldrig blir klar), och en gräns
som går att välja bort är ingen gräns. Andra `our_fault`-stopp ger inget
grindresultat och stänger aldrig byggstarten: vår krasch och leverantörsfel i
genereringen, vakthundens fällning av en rad i annat läge eller av en ersatt
version.
Kundens egen filändring, en snabbändring, effektbrytaren, planläget, en betald
reparation som kunden godkänt, en av de två gratis reparationerna och en
autofix som servern verifierat nekas aldrig; en autofix som servern inte kunde
verifiera är kundens byggstart, som för taken. Ett testkonto och en
kampanjförmån nekas aldrig. Deep Brief före bygget frågar inte skyddet (rutten
drar inga credits själv); byggstarten efter den nekas.

Deployreparationen och reparationsrutten reserverar platsen före fixern under
ett transaktionslås per konto, så samtidiga anrop inte går förbi gränsen; en
reserverad körning som inte slutade på vår bekostnad (en sparad reparation, en
vägran av koden) lämnar tillbaka platsen. Efterkontrollkedjan prövar bara och
reserverar inte, och dess stopp räknas av avräkningen; samtidiga byggens
efterkontroller kan därför tillsammans gå över gränsen med högst lika många som
de samtidiga byggena (R3 på granskningen av #2290). Ett fel i skyddet släpper
igenom körningen och loggas. Raderna ligger i `prompt_handoffs`
([datalagret](../contracts/data-layer.md)), utan migrering, och adminöppningen
av kundens spärrar återställer inte skyddet. Kända gränser: ett slut av vårt
fel efter ett återskapat kodfel (leverantörsfel, krasch, tidsbudgeten) räknas
men nekas aldrig i förväg, eftersom körningen följer de vanliga reglerna tills
felet kommer; och skyddet prövas efter grinden, så ett anrop vid gränsen kör
ändå grindens install (upp till cirka 10 minuter med ett `preinstall` som
hänger) innan fixern nekas (R1 på granskningen av #2290): före grinden går det
inte att veta om körningen blir på vår bekostnad, och en vanlig reparation av
ett kodfel får aldrig nekas.

Klienten skickar aldrig `acceptPaidRepair` till deployreparationen
(`useBuilderDeployActions.ts`). Den tredje deployreparationen på en version med
undantag nekas därför med 409 `repair_cap_reached` utan erbjudandet «Reparera
för credits», och ett 402 ger bara ett felmeddelande. Gränsen står i
bugglistan (`SM-220`).

En runda som slutar med en fråga som modellen ställt till kunden debiteras som
vanligt, även efter ett leverantörsfel tidigare i rundan (ägarbeslut
2026-07-30). En fråga som systemet ställer efter att modellen misslyckats är
ingen sådan fråga (stycket nedan).

**Order utan version (F07).** Ägarens rad F07 (dokument 05): «0 för en
slutligt misslyckad accepterad bygg-/reparationsorder som inte levererar någon
version. Pending och en klargörandefråga är inte terminala fel. Avsiktlig vanlig
textdialog följer sin egen prisregel.» Genomförandet (agentens):
`chargeRunWithoutVersion` i
[generation-stream.ts](../../src/lib/providers/own-engine/generation-stream.ts)
debiterar en körning utan version bara i de fall samordnarens beslut nedan
räknar upp. Allt annat drar inget fast pris, och ingen gratisversion tas,
eftersom platsen bara tas när en version avräknas. Textdialogen
(`generateQaShortCircuitText`, när beställningen inte är ett bygge) och
planläget har sina egna regler och påverkas inte. Ordern räknas inte i spärren
på tre underkända, och kampanjens felkvot följer sina regler som förut.

Samordnarens beslut (inte ägarens ord), efter granskningarna av #2230 och
#2236: det fasta priset tas utan version bara när modellen ställt en fråga till
kunden (ett blockerande verktygsanrop) eller lagt ett välformat
integrationsförslag i sin första runda, och när kunden stoppade körningen
(Avbryt eller en klient som lämnat: `abortSignal` eller en avbruten
svarskropp). En fråga som systemet ställer efter att modellen misslyckats är
ingen fråga till kunden och kostar 0: tyst F3-runda 1 och 2, F3-runda 2 som
bara föreslår igen och ett trasigt integrationsanrop i F2. Leverantörens och
vårt eget fel går före kundens stopp: Avbryt under ett sådant fel kostar 0, och
turen är vår (raden med `OUR_FAULT_LOG_PREFIX`). En halv fil efter vårt
infrastrukturfel får samma rad, så turen inte räknas som kundens
kampanjförsök och en gratis reparationsbokning lämnas tillbaka. När finalize
kastade (`stream_ended_without_version`), när F3-spärrens tredje runda slutar
utan kod och när verktygsanrop slutar tomt räknas ordern som slutligt utan
version och kostar 0. Känd risk: sparade finalize versionen innan den kastade, står den
utan markör och debiteras aldrig (`SM-210`). Fem slutliga order utan version
till kostnad 0 per konto och dygn stoppar nya byggstarter (F07 steg 5, stycket
«Tak för order utan version» nedan), och tio som kunden själv kan upprepa gör
det också (`SM-214`, stycket «Tak på tio för slut som kunden kan upprepa»).

**Slutligt stoppad (D04).** En version är slutligt stoppad när verifieringens
ägare avslutade sin körning med ett slutligt stopp och ett uttryckligt utslag,
och versionsraden då har `verification_state = 'failed'`. Utslaget är ett av
två:

- `rejected`: grinden underkände koden. En kontroll som går att reparera föll,
  befordran spärrades (`promotion_blocked`), verifieraren hittade blockerare,
  eller reparationsslingan slutade med versionen fälld.
- `our_fault`: vår egen kontroll föll, inte koden. Vår kod kastade efter att
  körningen startat (`QualityGateRunCrashedError` i
  [quality-gate-run.ts](../../src/lib/gen/verify/server-verify/quality-gate-run.ts),
  eller ett kast i efterkontrollkedjan), eller bara verktygs- och
  konfigurationskontroller föll (`repairable: false`, eller en install som
  föll på vårt verktyg enligt `toolingInstallFailureKind` i
  [gate-code-refusal.ts](../../src/lib/gen/verify/gate-code-refusal.ts),
  `SM-224`). Vårt avbrott är vår kostnad (05 §3D). Ett `our_fault`-stopp
  räknas i inget av kundens tak, bara i skyddet mot omtag på vår bekostnad
  (stycket «Skyddet mot omtag på vår bekostnad» ovan, ägarbeslutet 2026-12-14
  som ersatte F2 på #2254); varje sådant grindstopp, som kundens kod kan
  framkalla (livscykelskript, `.npmrc`, ett raderat verktyg, diskens text),
  står där med sin orsak (`QualityGateStopCause`: `install_tooling` eller
  `gate_tooling`), och tio sådana stopp under ett rullande dygn stänger
  kontots nästa byggstart i skyddet (B1 och B1b på #2290). Samma läsning gäller när servergranskningens
  reparationsslinga slutar med versionen fälld (`repair_settled` i
  `verifyVersionUnderLease`): föll grinden bara på vårt verktyg
  (`gateFailedOnlyOnOurTooling`) och återskapade slingan inget kodfel före
  fixern (`codeCheck` är inte `reproduced`), blir utslaget `our_fault`, med
  orsaken install när en install var bland felen (`SM-226`).

Ägarna klassar på samma sätt och avräknar medan de ännu håller versionslåset:
efterkontrollkedjan
([verify-run.ts](../../src/lib/gen/verify/server-verify/verify-run.ts),
`runVersionPostchecks` och `verifyVersionUnderLease`;
[build-error-trigger.ts](../../src/lib/gen/verify/server-verify/build-error-trigger.ts)
för reparationsslingan) och rutten
[quality-gate/route.ts](../../src/app/api/engine/chats/[chatId]/quality-gate/route.ts)
(`qualityGateStopVerdict` i
[quality-gate-outcome.ts](../../src/lib/gen/verify/server-verify/quality-gate-outcome.ts)).
Utslaget följer inte med i kedjans utfall, som cron-rutten serialiserar. Raden
blir `failed` bara där grinden eller ägaren fäller versionen
(`failVersionVerification`), och avräkningen läser den med
`resolveVersionGateState` i
[generation-billing.ts](../../src/lib/db/services/generation-billing.ts):
`promoted` eller `passed` är godkänd, `failed` är fälld och allt annat är
öppet. Därför är detta inget stopp: en grind som är avstängd
(`SAJTMASKIN_DISABLE_QUALITY_GATE`), inte konfigurerad eller otillgänglig
(raden står kvar eller återställs till `pending`), en rådgivande varning
(versionen befordras), en kontroll som pågår, ett stopp som går att försöka
om, en reparation som väntar på kundens val (`repair_available`) och en
version som en nyare ersatt. En sen avräkning, en avstämning eller en
avräkning från någon annan än ägaren skriver aldrig ett utslag; de läser bara
det som finns.

**Vägar utanför kedjan (F07).** Några vägar fäller en version slutligt utan
att efterkontrollkedjan avräknar den. De skriver utslaget och avräknar själva
med `settleFailedOrder` i
[generation-billing.ts](../../src/lib/db/services/generation-billing.ts), som
bara rör en vanlig markör (kampanjens markörer följer sina egna regler) och
aldrig kastar:

| Väg | Utslag |
| --- | --- |
| Hårda preflight-fel vid finalize: [runner.ts](../../src/lib/gen/stream/finalize-version/runner.ts) fäller raden och kedjan stannar på `snapshot_ineligible` | `rejected`, skrivet av debiteringen vid finalize (`qualityGateVerdict` i [credits-handler.ts](../../src/lib/api/engine/chats/credits-handler.ts)) innan usage kopplas. En version som vårt avbrott bröt får inget, och en återställd version som strömmen fällde efter ett stopp som inte var vårt fel stängs (`recovered`, se nedan) |
| Vakthunden ([settle-stale-verification.ts](../../src/lib/gen/verify/settle-stale-verification.ts)) fäller en version som fastnat | `our_fault` |
| Reparationsrutten (`/api/engine/chats/[chatId]/repair`) | Aldrig `our_fault`: kunden styr anropet och sammanhanget (N1 på #2230). `rejected` när ruttens egna kontroller underkänt koden i körningen: grinden föll på en kontroll av koden, en skyddad fil saknas, eller serverns syntaxkontroll hittade fel. Ett verktygs- eller konfigurationsfel (`repairable: false`, som kedjan och `/quality-gate` kallar vårt fel) och en rådgivande varning är ingen vägran (punkt D, fynd D1 på #2230). Tar tidsbudgeten slut utan att en kontroll i körningen underkänt koden är avbrottet vårt (F3 på #2254, #2290): inget utslag, en betald begäran stoppas som `our_fault`, bokningen lämnas tillbaka och körningen räknas i skyddet mot omtag på vår bekostnad. Utan sammanhang (tomt `repairContext`, ingen fixer körs) ger en vägran `rejected` bara när versionen redan var `failed` före anropet; en `pending`-version fälls då utan utslag. På en `repair_available`-version svarar ett anrop vars sammanhang inte namnger något fel (ingen underkänd kontroll, ingen felrad, inget visuellt fynd) 409 `repair_awaiting_acceptance` före kostnadskontrollen, leasen och varje skrivning, och `/quality-gate` svarar likadant på en sådan version: inget utslag, versionen och beställningen orörda (ägarbeslut 2026-12-14, `SM-195`). Annars inget utslag: beställningen står öppen och debiteras som förut. En krasch i ruttens kod och en verifieringsmaskin som inte nås ger inget utslag, och en betald begäran stoppas då som `our_fault` (P2 på slutgranskningen av #2246); hade en kontroll i körningen redan underkänt koden står `rejected` kvar, och efter en sparad reparation debiteras den som förut (F1 på #2254) och behåller sin bokning, också en gratis (N3 på #2254, #2290) |
| Omverifieringen som reparationsrutten startar (`triggerServerVerification`) och deploy-reparationen (`triggerBuildErrorRepair` i [build-error-trigger.ts](../../src/lib/gen/verify/server-verify/build-error-trigger.ts)) | Grindens utslag; `our_fault` när en tidigare reparation dog, eller när en reparation avbröts och raden inte kunde gå tillbaka till `pending`. Deployreparationens utslag i loopen namnger dess begäran (`SM-198`) |
| En krasch i efterkontrollkedjan (`postchecks_unavailable`) | `our_fault` |

Ett utslag som kunden kan framkalla med ett eget anrop blir aldrig `our_fault`
(samordnarbeslut 2026-12-12, N1 på #2230). `our_fault` kräver ett fel som
servern själv sett i en körning den startat på egna uppgifter: vakthunden,
deploy-reparationen och kedjan ovan. Reparationsruttens körning startas och
matas av kunden, så den ger `rejected` (räknas i spärren) eller inget utslag.
Ett kast i ruttens egen kod är sedan P2 på slutgranskningen av #2246 vårt fel
(G1): inget utslag, och en betald begäran stoppas som `our_fault`, som fixerns
leverantörsfel. Detsamma gäller sedan #2290 när tidsbudgeten tar slut (F3 på
#2254, ägarbeslutet 2026-12-14): stort eller tomt sammanhang och parallella
anrop kan ge tidsgränsen, men gränsen är vår och kostnaden begränsas av skyddet
mot omtag på vår bekostnad, inte av kundens kvot. Det gäller bara när ingen
kontroll i körningen redan underkänt koden och ingen reparation sparats (F1 på
#2254); annars står utslaget kvar.

**Bara en beställning som aldrig godkänts (fynd F1 på #2210).** Punkt A gäller
en slutligt underkänd beställning. Markören bär beställningens läge
(`price_breakdown.qualityGateOrder` i
[quality-gate-order.ts](../../src/lib/db/services/quality-gate-order.ts)):
`open` när finalize skriver markören, `approved` när en promotion godkänt
versionen, `stopped` när utslaget skrivits, `edited` när kunden sparat en
egen ändring av filerna medan beställningen var öppen (F07, granskningens R1
på #2210) och `recovered` när strömmen sparade och fällde en delversion efter
ett stopp som inte var vårt fel (N2 på #2230). Godkännandet skrivs i samma
transaktion som promotionen (`promoteVersion`, `promoteVersionIfUnleased` och
`acceptRepair`), med en UPDATE som tar markörens radlås, samma lås som
utslaget tar. Versionsraden räcker inte: kundens egen filändring, en autofix
på plats och en reparation sätter samma rad till `pending` igen. Bara en
`open` beställning kan få ett utslag. En godkänd beställning är levererad, så
ett senare underkännande efter kundens ändring eller en autofix ger ingen
återbetalning, ingen gratisplats tillbaka och ingen rad i spärren. Kommer
godkännandet och utslaget samtidigt vinner den som låser markören först; ett
utslag som redan skrivits rivs aldrig upp (punkt C). Kundens egen ändring
(`/files`) stänger en öppen beställning i sparandets transaktion: versionsraden
låses, filerna skrivs och markören får `edited` och `qualityGateEditedAt`
(`markQualityGateOrderEdited`, via `customerEdit` i
[version-files.ts](../../src/lib/db/chat-repository/version-files.ts)). Ett
senare underkännande gäller då kundens kod och ger ingen återbetalning. Var
raden redan `failed` före sparandet stängs inget: beställningen levererades
aldrig, och ett senare utslag gäller den. Ett sparande som inte ändrar någon
fils sökväg eller innehåll stänger inte heller något (N3 på #2230); en låst
fil eller en annan serialisering räknas inte som ändring, och en ögonblicksbild
som inte går att läsa räknas som ändrad. En markör från före nyckeln har
inget läge och får aldrig ett utslag (`SM-193`).

Kundens eget stopp stängs vid källan (N2 på #2230, ägarbeslutet att ett avbrutet
bygge debiteras som förut). När strömmen sparar och fäller en delversion efter
Avbryt, en klient som lämnat, ett avklippt svar eller ett okänt fel, skriver
debiteringen markören med `recovered` och `qualityGateRecoveredAt`
(`recoveredAfterStreamAbort` i `establishGenerationBilling`) när markören
skapas nu. Eftersom bara en `open` beställning kan få ett utslag ger varken
reparationsrutten, kvalitetsrutten eller kedjan sedan något tillbaka. Finns
markören redan (en reparation på plats som kunden avbröt) stänger upserten
bara reparationens egen begäran (den öppna reparationen nedan), aldrig
versionens beställning (`SM-196`): en beställning som ännu är öppen behåller
rätten till ett utslag, eftersom en reparation av en öppen beställning hör
till den, och fäller grinden originalbygget senare går det tillbaka en gång.
Den avbrutna reparationens egen kostnad går inte tillbaka med det (`SM-231`,
#2290): upserten skriver begärans nyckel en gång i
`price_breakdown.qualityGateCustomerStoppedRepairs` när markören debiteras
just då (ingen gratisversion, kampanj, undantag eller stopp), och avräkningen
debiterar den nyckelns usage också när ett senare utslag ger versionen
undantaget, som en betald reparation.
En godkänd, stoppad, ändrad eller kampanjens markör behåller sitt läge. En
version som vårt avbrott bröt får undantaget i stället och stängs inte.

**Beständigt och exakt en gång.** Ägarens avräkning skriver först utslaget på
versionens markör, i en egen transaktion under markörens radlås
(`recordQualityGateStop`: `price_breakdown.qualityGateStop` och
`qualityGateStoppedAt`, status `pending`), och avräknar sedan. Båda stegen
försöks tre gånger. Utslaget skrivs en gång och tas aldrig bort; ett senare,
annat utslag ändrar inget. Faller avräkningen ändå, ger nästa avräkning av
versionen återbetalningen, en gång, eftersom varje avräkning räknar om från
markören under samma lås. Nästa avräkning kommer senast när kontot startar
ett bygge: `prepareGenerationCredits` avräknar kontots markörer som står
`pending` med ett utslag (`settlePendingQualityGateStops`, högst fem per start)
under kontots lease och innan saldot läses om, utan att stoppa starten om det
fallerar (fynd F5a på #2210). Sen usage, en reparation och avstämningen i
admin gör det också. Under kontrollen debiteras versionen som förut vid
finalize (eller tar en gratisplats); avräkningen efter stoppet ger 0 credits,
återbetalning av det som drogs och tillbakalämnad gratisplats. Stängdes
`free_generation_available` av den platsen, eller av en senare version, öppnas
flaggan igen när kontots övriga gratisversioner är exakt en färre än tre, så
att kontot får just den platsen tillbaka. En flagga som stängdes med färre (ett
konto från före H25 som stängdes efter en gratisversion, eller en admin)
förblir stängd (fynd F4 på #2210); den versionen kostade ändå inget.
Leverantörskostnaden står kvar i `llm_usage` och på markören. Vägarna utanför
kedjan namnger inget konto, så avräkningen hittar det via chattens projekt.
Saknar projektet konto lämnas markören orörd i stället för att sänka
debiteringen utan återbetalning: utslaget står `pending` tills ikappkörningen,
som namnger kontot, betalar tillbaka en gång (N5 på #2230).

**Aldrig återdebitering (punkt C).** Undantaget faller aldrig. Godkänns
versionen senare, automatiskt eller när kunden accepterar en gratis reparation
(`accept-repair` avräknar inte), förblir originalbygget och de gratis
reparationerna kostnadsfria och den återlämnade gratisplatsen återlämnad. En
gratisbokad reparation förblir gratis också när den kraschar och bokningen
lämnas tillbaka. Reparationer bokas på samma räknare som undantaget för vårt
fel: två gratis per version och felkedja, hur många utslag versionen än får;
den tredje kräver kundens val med priset («Reparera för credits») och
debiteras på sin egen usage. En version som tog en gratisplats vid finalize
bokar sina reparationer på samma räknare, också i stunden mellan utslaget och
avräkningen.

**En betald reparation är en egen order (F07 steg 2, R2).** Kan versionens
beställning inte längre få ett utslag (den är godkänd, ändrad, återställd eller
redan stoppad) och grinden slutligt fäller resultatet av en betald reparation,
stoppas reparationsbegäran själv (`recordQualityGateRepairStop` i
[generation-billing.ts](../../src/lib/db/services/generation-billing.ts):
`price_breakdown.qualityGateRepairStops`, en post per begäran med nyckel,
utslag och tid, under markörens radlås). Avräkningen lämnar sedan begärans
usage (`llm_usage.meta.claimKey`) utanför kundens debitering, exakt en gång;
leverantörskostnaden står kvar på markören. Om debiteringen är komplett räknas
på det som debiteras, så en av begärans egna usage-rader som ännu saknar pris
håller aldrig tillbaka återbetalningen (fynd F3 på #2231); markörens
`incompleteUsageIds` visar ändå hela underlaget. Är all usage på markören
begärans egen (en markörlös version som reparationsrutten gav markör) är
debiteringen 0 och det som dragits går tillbaka, aldrig mer än markören
debiterat (fynd N1 på #2231). Betald är en betald bokning efter
de två gratis på en version med undantag, en vanlig betald reparation i
reparationsrutten eller deployreparationen (`ordinaryPaid`: ruttens
kreditgrind släppte in den och nyckeln står på markören) och en vanlig autofix på plats som strömmen noterat
på markören innan arbetet började (`noteOrdinaryRepairRequest` via
`bookWaivedVersionRepair` i
[waived-version-repair.ts](../../src/lib/api/engine/chats/waived-version-repair.ts):
`price_breakdown.qualityGateRepairRequests`). Kan noteringen inte skrivas nekas
autofixen innan något körs. En gratis reparation, en markör som tog en
gratisplats och kampanjens markörer stoppas aldrig så. Begäran namnges av
reparationsrutten, deployreparationen, debiteringen vid finalize och
efterkontrollkedjan (begäran som kedjan körs i); ett annat utslag träffar den
öppna reparationen nedan. Bara ett `rejected` på en betald bokning som
kunden uttryckligen godkänt («Reparera för credits», `acceptPaid`; posten bär
`acceptedPaid: true`) räknas i spärren som en beställning. En vanlig reparation
i reparationsrutten och en autofix som klienten eller Alina startat utan det
godkännandet räknas aldrig, hur de än fälls, men kostar fortfarande 0
(samordnarens beslut på fynd F1 i #2231, inte ägarens ord: punkt B talar om
byggbeställningar och punkt C om en uttryckligen godkänd betald reparation).
Varje sådan godkänd reparation räknas för sig i spärren: var och en är en
egen order som kunden sagt ja till och som kostat oss en modellkörning
(agentens val); versionens eget tak nedan nekar en fjärde. `our_fault` räknas aldrig, och en admins öppning släpper de
räknade (`qualityGateRepairStopsReleasedAt`). En ofullbordad avräkning tas av
ikappkörningen. En autofix som kunden själv avbröt får inget utslag vid
finalize (en återställd version prövas inte där) och debiteras som förut.

**Den öppna reparationen (`SM-198`).** Ett utslag utanför reparationens egen
begäran (en efterkontrollkedja som återupptagits under en ny nyckel,
vakthunden, `/quality-gate`, deployreparationens avbrott av en hängd rad)
namnger ingen betald begäran av versionen. Markören bär därför den begäran
vars resultat ligger på versionen och väntar på sitt utslag
(`price_breakdown.qualityGateOpenRepair` i
[quality-gate-order.ts](../../src/lib/db/services/quality-gate-order.ts):
nyckeln, och `ordinaryPaid` när ruttens kreditgrind släppte in den som betald).
Strömmen skriver den när en autofix på plats sparar sitt resultat (konflikten
i `establishGenerationBilling`), inte vid bokningen eller noteringen: ett
utslag på den äldre koden medan autofixen kör ska inte träffa den.
Reparationsrutten och deployreparationen skriver den under versionens lease
innan modellen körs (`markQualityGateOpenRepair`, som svarar med den begäran
den ersatte). Sparade de ingenting (ingen kontext, en äldre bas, grinden
underkände, en krasch, en loop som aldrig startade) får den ersatta begäran
tillbaka platsen när körningen är klar (`restoreQualityGateOpenRepair`), så
en betald autofix vars kod ligger kvar på versionen är den som ett senare
utslag stoppar. Återställningen sker under markörens radlås och bara medan
platsen är begärans egen (den är öppen, eller dess eget stopp stängde den);
ett godkännande, kundens ändring eller en nyare reparation lämnas orörd, och
en begäran som redan stoppats återställs inte. Kan beställningen inte få
utslaget, och namnger utslaget ingen betald begäran, stoppas den öppna
reparationen i stället (`recordOrderOrRepairStop`), med samma krav som ovan:
betald, versionen fälld, under markörens radlås. En gratis reparation stoppas
aldrig så. Den öppna reparationen stängs vid godkännandet och vid kundens
egen ändring (samma UPDATE som stänger beställningen), när beställningen
eller just den begäran stoppas och när kunden avbryter en reparation på plats
(som debiteras som förut, `SM-196`); nästa reparation som skriver versionen
ersätter den. Avräkningen bär den vidare i stället för att stänga den, eftersom varje
usage-rad avräknar versionen långt innan något utslag kommer. Ingen migrering:
fältet står i `price_breakdown`. Kvarvarande gränser: kastar finalize efter
att versionen sparats skrivs ingen ny öppen reparation (`SM-210`); ett utslag
från `/quality-gate` medan ruttens reparation väntar på kundens svar
(`repair_available`) gäller versionens förra kod men kan stoppa reparationen;
en noterad autofix som inte skrev något får ingen öppen reparation.

**Tak per version (`SM-200`, F07 steg 3).** Samordnarens beslut 2026-12-13
under ägarens policy B («interna kostnads-/omförsöksskydd behålls»), inte
ägarens ord: när tre reparationer av samma version under ett rullande dygn
stoppats som `rejected` till kostnad 0 (`qualityGateRepairStops`, oavsett om
kunden godkänt att betala) nekas nya modellkörande reparationer av just den
versionen före modellanrop, tills fönstret glidit förbi eller en admin öppnar
kontot (`QUALITY_GATE_VERSION_REPAIR_CAP` och
`getQualityGateVersionRepairCap` i
[generation-billing.ts](../../src/lib/db/services/generation-billing.ts),
räknat på `price_breakdown`, ingen migrering). Det gäller reparationsruttens
vanliga och betalda reparation och strömmens autofix, med eller utan kundens
ja till att betala (`bookWaivedVersionRepair`); taket läses före bokningen, så
en version under taket bokas aldrig som betald. Taket spärrar inte kontot och
räknas inte i kontots tak på tre. `our_fault` räknas inte. De två gemensamma
gratis reparationerna nekas aldrig, men när de är förbrukade undantar de inte
från taket. Kunden kan fortfarande ändra själv och bygga en ny version. Svaret
är 403 i spärrens form med `code: "quality_gate_version_repair_cap"`,
`limitReached`, `reopensAt` och texten «Den här versionen har reparerats tre
gånger det senaste dygnet utan att klara den tekniska kvalitetskontrollen.
Reparationerna kostade inga credits. Nya reparationer av versionen kan startas
igen {tid}; du kan ändra själv eller kontakta oss.» Texten lovar inget nytt
bygge, eftersom kontots spärr kan hålla samtidigt.
(`qualityGateVersionRepairCapResponse` i
[quality-gate-build-block.ts](../../src/lib/credits/quality-gate-build-block.ts)).
Byggaren visar avslaget en gång och minns versionen till `reopensAt`; den
automatiska autofixen försöker inte igen förrän dess, men kundens eget klick
når servern (`SM-204`, `useAutoFix.ts` och `useSendMessage.ts`).
Taket läses utan lås: en reparation som fortfarande kör har inget utslag ännu,
så samtidiga reparationer av samma version kan gå en bit över taket. Kan taket
inte läsas nekas reparationen med 503, som när bokningen inte kan skrivas.
Taket läses bara på reparationens egen chatt; en annan chatts version ger
inget tak. En återställning (restore eller rollback) nollar inte taket
(`SM-202`), och inte heller en snabbändring (`quick_edit`, också effektbrytaren;
`SM-232`): den nya versionen får i samma transaktion ett kvitto på sin
källa (kategorin `restore:source` i `engine_version_error_logs`, som rensningen
aldrig tar; [restore-lineage.ts](../../src/lib/db/services/restore-lineage.ts),
ingen migrering), och taket räknas ihop över alla versioner i chatten som
återställts eller snabbändrats från samma rot: källan, kedjor av återställningar
och snabbändringar, blandade, och syskon
(`readVersionRepairCap` i
[waived-version-repair.ts](../../src/lib/api/engine/chats/waived-version-repair.ts)),
också på en kopia som ännu saknar markör. En återställning eller snabbändring
gjord före kvittot räknas för sig, och en ny version som kunden bygger vidare på
(ett nytt bygge med egen markör) räknas för sig, som förut.

**Autofix som vårt fel bröt (`SM-180`, F07 steg 2).** Bryter leverantören,
vår databas eller vårt nätverk en autofix på plats av en version som redan har
en markör, skrivs inget undantag: det skrivs bara när markören skapas. Då
stoppar debiteringen vid finalize begäran själv som `our_fault`
(`recordOurFaultRepairInterruption` i
[generation-billing.ts](../../src/lib/db/services/generation-billing.ts), via
[credits-handler.ts](../../src/lib/api/engine/chats/credits-handler.ts)), på
samma lista och med samma krav på en betald begäran som ovan men utan krav på
en fälld version. Begärans usage lämnar kundens debitering och resten av
versionen debiteras som förut. `our_fault` räknas aldrig i spärren. En
version med undantag rörs inte: där lämnar bokningen tillbaka en betald
reparation som vårt fel bröt.

**Spärr för nya byggstarter (punkt B).** Tre `rejected` per konto under ett
rullande dygn (`QUALITY_GATE_BUILD_BLOCK_REJECTIONS`, räknat på
`qualityGateStoppedAt` och på stoppen av godkända betalda reparationer ovan)
stoppar nya byggbeställningar före modellanrop.
`prepareGenerationCredits` i
[generation-admission.ts](../../src/lib/credits/generation-admission.ts) läser
spärren under kontots lease och svarar 403 med
`code: "quality_gate_build_block"`, `limitReached`, `reopensAt` och en svensk
förklaring som byggaren visar där startfel redan visas. Deep Brief
(`/api/ai/brief`) prövas mot samma spärr före sitt modellanrop och svarar
samma 403 (`readBriefQualityGateBuildBlock` i
[brief-build-block.ts](../../src/lib/credits/brief-build-block.ts), F07 steg 2);
där undantas testkonton och projekt med en kampanjinbjudan som är kontots egen
eller ännu inte tagen. Om inbjudan är förbrukad eller utgången prövas inte där
(förenkling: inbjudningsraden har ingen sådan kolumn, platserna står på
markörerna).

Spärren nekar nya byggstarter (create-chat och meddelandeströmmen), Deep Brief
och en ny betald reparation som kunden uttryckligen godkänt (samordnarens
beslut 2026-12-12 på fynd F5 i #2231, inte ägarens ord: punkt B stoppar nya
byggbeställningar och punkt C gör en uttryckligen godkänd betald reparation
till en separat beställning). Den godkända betalda reparationen är en betald
bokning på en version med undantag, i meddelandeströmmen
(`prepareGenerationCredits` med `qualityGateBuildBlock`) och i
reparationsrutten och deployreparationen, som frågar efter kreditgrinden och
lämnar tillbaka sin betalda bokning (`paidRepairBuildBlockRefusal` i
[quality-gate-build-block.ts](../../src/lib/credits/quality-gate-build-block.ts)).
Spärren nekar aldrig planläget, återbetalningen, en av de två gratis
reparationerna per version och felkedja (kundens rätt), en systemstartad
autofix som servern verifierat (stycket «Systemstartad autofix» nedan) av en
version vars egen beställning fortfarande är öppen (`isQualityGateOrderOpen`,
läst efter noteringen i `bookWaivedVersionRepair`), en efterbyggesreparation
vars identitet och bevis servern prövat, eller reparationsruttens och
deployreparationens vanliga reparation, som också prövar en fälld kod. En autofix där bara klientens
metadata säger reparation är en byggstart och nekas, både när versionens
beställning är stängd (fynd F3 på #2210) och när den är öppen (`SM-201`): ett
eget klientprogram ska inte ta sig förbi spärren. Reparationstakets tillägg (`notice`)
läggs inte på spärrens svar. `our_fault` räknas inte, och testkonton och
kampanjförmåner spärras inte.

Texten är sann i varje läge (fynd F4 på #2231). Har någon av de räknade
stoppade beställningarna en gratis reparation kvar (`freeRepairsLeft` från
`getQualityGateBuildBlock`) slutar den med «Nya byggen kan startas igen {tid};
kontakta oss om du behöver bygga tidigare. Stoppade versioner som har
kostnadsfria reparationer kvar kan fortfarande repareras.» Annars, och alltid
när en godkänd betald reparation nekas, slutar den med «Nya byggen och betalda
reparationer är pausade till {tid}; kontakta oss om du behöver bygga
tidigare.» Båda börjar «Tre av dina beställningar har stoppats av den tekniska
kvalitetskontrollen det senaste dygnet. De kostade inga credits.»
(`qualityGateBuildBlockMessage` i
[generation-billing.ts](../../src/lib/db/services/generation-billing.ts)).
Spärren lyfter när fönstret
glidit förbi (`reopensAt`) eller när en admin öppnar den: POST
`/api/admin/generation-billing` med
`{ "action": "reopen_quality_gate_block", "userId": "…" }` skriver
`qualityGateBlockReleasedAt` och `qualityGateBlockReleasedBy` på de räknade
markörerna och loggar. Samma öppning skriver `qualityGateRepairStopsReleasedAt`
på varje markör med fällda reparationer i fönstret och lyfter därmed också
versionernas tak (`SM-200`); `released` räknar bara spärrens stopp och
`versionRepairCapsReleased` de versioner vars tak höll och lyftes nu
(`SM-206`). Öppningen hittar markörer på kontot (`user_id`), så en markör utan
konto släpper sitt tak först när fönstret glidit förbi (resten av `SM-206`).
Kan spärren inte läsas släpps bygget in (agentens val).

**Tak för order utan version (F07 steg 5).** Samordnarens gränsvärde,
delegerat av ägaren 2026-12-11 (samordnarens beslut, inte ägarens ord): efter
fem accepterade bygg- eller reparationsorder per konto under ett rullande dygn
som slutat utan levererad version och kostat 0 enligt F07
(`UNBILLED_ORDER_BUILD_BLOCK_ORDERS` och `UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS`
i [unbilled-order-block.ts](../../src/lib/db/services/unbilled-order-block.ts))
stoppas nya byggstarter och uttryckligen betalda nya reparationer före
modellanrop. Mekaniken och undantagen är spärrens ovan: samma vägar
(`readAccountBuildBlock` i
[quality-gate-build-block.ts](../../src/lib/credits/quality-gate-build-block.ts),
läst av `prepareGenerationCredits`, Deep Brief och
`paidRepairBuildBlockRefusal`) och samma 403 med `limitReached` och
`reopensAt`, men med `code: "unbilled_order_build_block"` och texten «Fem av
dina beställningar har slutat utan en ny version det senaste dygnet. De kostade
inga credits. Nya byggen och betalda reparationer är pausade till {tid};
kontakta oss om du behöver bygga tidigare.» Reparationstakets tillägg läggs
inte på svaret. Taket lyfter när fönstret glidit (`reopensAt`: när den femte
senaste ordern lämnar dygnet) eller när en admin öppnar. Samma POST som ovan
öppnar båda och svarar `reopened.unbilledOrdersReleased`. Taket är skilt från
spärren på tre underkända, och de två summeras aldrig; håller båda svarar
kvalitetsspärren.

Strömmen (`chargeRunWithoutVersion`) säger till sin anropare
(`onUnbilledWithoutVersion`) när en order slutat slutligt utan version till
kostnad 0 och modellen svarade utan att någon version blev till: text utan
kod, tom utdata (också en tyst modell, som pipelinen märker `silentModel`),
`customer_form_scope_unresolved`, ett registerblock som inte kunde verifieras
(`registry_block_unverified`: finalize underkänner modellens leverans med ett
typat fel, `RegistryBlockUnverifiedError`, som formulärets räckvidd),
F3-spärrens tredje runda (uttömd
verktygsloop), ett annat verktygsanrop följt av tomt slut, ett avklippt svar
utan kod (`output_truncated`) och en halv fil. Den säger aldrig till vid vårt
infrastrukturfel, leverantörsfel, kundens stopp, en fråga till kunden eller en
runda som systemet lämnat öppen för kunden (tyst F3-runda, F3-runda 2 som bara
föreslår igen, trasigt integrationsanrop). En sådan runda är inte slutlig, så
taket räknar order och inte rundor (samordnarens beslut på fynd 1 i #2236).
När slutet följer på ett kastat fel eller ett pipelinefel som inte är
modellens eget utfall (ett oklassat fel, en begäran som leverantören nekade som
för lång eller stor, ett avbrott från leverantören, finalize som kastar)
kostar ordern fortfarande 0, men räknas inte mot de fem (samordnarens beslut på
fynd 2 i #2237, inte ägarens ord: ramen «vårt driftfel får inte förbruka
kundens rättigheter» väger tyngst, och ett kastat fel är oftare vårt än
kundens). Strömmen säger då till med `kind: "repeated"` när leverantören nekade
begäran som för lång eller för stor (`isRequestTooLarge`), annars med
`kind: "journal"` (stycket nedan). Textdialogen och planläget kommer aldrig
dit. Anroparen (`createUnbilledOrderRecorder` i
[credits-handler.ts](../../src/lib/api/engine/chats/credits-handler.ts))
räknar bara starter som spärren får neka och som kunden startat (`counts`:
meddelandeströmmens `!buildBlockExempt` och ingen verifierad systemstartad
autofix; i create-chat alltid, eftersom planläget redan svarat), aldrig
testkonton eller kampanjförmåner. Den skriver en rad per körning (`claimKey`) i
`prompt_handoffs` ([datalagret](../contracts/data-layer.md)). En följdändring
som vakterna backade helt (`change_not_applied`) kostade 0 redan före F07
(ägarbeslut 2026-12-10) och räknas inte mot de fem (samordnarens beslut på fynd
3 i #2237, inte ägarens ord): backningen är vårt systems underkännande av
modellens ändring, inte kundens fel, och fem sådana på ett dygn ska inte låsa en
kund. Den räknas mot taket på tio, utom efter vårt fel eller kundens stopp.
Effektlistans lås räknas som en sådan vakt: var följdändringens enda ändring
effektlistan (`lib/site-effects.ts`), som finalize lägger tillbaka från basen,
blir den `change_not_applied` i stället för en kopia av basen
(`describeRevertedChange` i
[turn-summary.ts](../../src/lib/gen/stream/turn-summary.ts)).

**Tak på tio för slut som kunden kan upprepa (`SM-214`).** Samordnarens beslut
2026-12-14 på granskningen av #2244, inte ägarens ord: efter tio order per
konto under ett rullande dygn som slutat utan version till kostnad 0 och som
kunden själv kan upprepa (`change_not_applied` och en begäran som leverantören
nekar som för lång eller för stor; `REPEATED_ORDER_BUILD_BLOCK_ORDERS`; ett
`our_fault`-stopp på vårt installverktyg räknas sedan #2290 bara i skyddet mot
omtag på vår bekostnad)
stoppas nya byggstarter och uttryckligen betalda nya reparationer på samma
vägar och med samma 403, men med `code: "repeated_order_build_block"` och
texten «Tio av dina beställningar har slutat utan en ny version det senaste
dygnet, för att ändringen inte gick att genomföra eller underlaget blev för
långt. De kostade inga credits. Nya byggen och betalda reparationer är pausade
till {tid}; kontakta oss om du behöver bygga tidigare.» Ordern kostar
fortfarande 0. Raderna har källan `f07-repeated-order` och samma id per körning
som de fem, så en körning skrivs högst en gång. Båda taken läses i samma fråga
och summeras aldrig; håller båda svarar de fem. Samma adminöppning lyfter båda
(`reopened.unbilledOrdersReleased` räknar raderna i båda).

**Journalen.** Ett slut efter ett annat kastat fel eller ett pipelinefel som
inte är modellens utfall spärrar aldrig kunden, eftersom felet oftare är vårt
och kan bestå tills vi rättat det. Raden skrivs ändå, med källan
`f07-unbilled-journal` och samma id per körning, så att antalet går att läsa
och larma på; inget tak läser den och adminöppningen rör den inte. En
systemstartad autofix som servern verifierat skriver här även de slut som
annars räknas mot de fem eller tio (stycket nedan). Leverantörsfel, vårt infrastrukturfel, kundens stopp och en
fråga till kunden skriver ingen rad alls (samordnarens beslut 2026-12-14).

**Systemstartad autofix (`SM-201`, `SM-215`).** Byggarens automatiska
CSS-autofix efter ett färdigt bygge ber om ett kvitto med `meta.systemAutofix`;
märket ger ingenting i sig. Servern verifierar själv under chattens lås
([system-autofix.ts](../../src/lib/api/engine/chats/system-autofix.ts)):
basen är chattens nyaste version vid den revision servern läste; revisionen kom
från vår egen generering eller reparation (versionens `edit_kind` är tom, alltså
ingen snabbändring `quick_edit`, återställning, import eller kampanjutkast, och
kunden har inte sparat egna ändringar genom `/files` i versionen, i den version
den gafflades från eller i någon bas den byggdes på); serverns egen
CSS-kontroll (`validateFiles`) hittar fel; och ingen tidigare tur bär ett
kvitto för samma version och revision. Kundens sparning genom `/files` lämnar
en serverägd rad med id `customer-files-edit:<version>` i
`engine_version_error_logs`, i sparningens transaktion och varje gång
`files_json` ändras
([customer-files-edit.ts](../../src/lib/db/services/customer-files-edit.ts)).
En version som byggs på en bas med raden (uppföljning, snabbändring,
återställning, gaffling) får en egen rad i samma transaktion som versionen, i
varje led; repair-passens städning rör den inte. Kundens egen kod får raden
direkt, i samma transaktion som versionen: en ZIP- eller GitHub-import
(`customerFiles` i `createDraftVersion`) och kundens snabbändring
(`customerFiles` från snabbändringsrutten via `runQuickEdit`), som tar kundens
text och filer. Mallens och kampanjens import och effektbrytaren i
site-effects-rutten är vår kod och får ingen (G6, resterna efter #2249, F5 på
#2254). Då skriver servern reparationsprompten
ur sina egna fynd (`buildAutoFixPrompt`), med bara regel, fil och rad, aldrig
text ur filerna, släpper klientens text och systemprompt, och skriver kvittot
(`sajtmaskin-system-autofix`) på kundturen. En tur formad som den automatiska
autofixen som servern inte kan verifiera (en historik eller en rad om kundens
sparning som inte kan läsas, en nyare version eller revision, en revision som
inte är vår, ett andra försök, inget CSS-fel) körs inte: servern svarar 409
`system_autofix_unverified` före allt arbete och debiterar inget, och byggaren
avslutar turen tyst. En tur som inte är formad som den automatiska autofixen
(en annan källa, planläge, projektbyte, `buildOrder`, `promptSource`, fält för
efterbyggesreparation eller hero, bilagor, eller en betald reparation som
kunden godkänt) är kundens och märket ignoreras. En verifierad autofix av en
öppen order är undantagen från spärren; en av en stängd order nekas av spärren
som förut. Ingen av dem räknas i något tak (samordnarens beslut 2026-12-14,
skärpt i andra rättningsrundan på #2244): servern kör dem bara på sin egen
revision, en gång per version och revision. Ett slut utan version skrivs i
journalen (`journalOnly` till `createUnbilledOrderRecorder`, vilken sort
strömmen än anger), så att antalet går att läsa. Varje annan autofix (Fixa-knappen, Alinas `request_repair`, ett
eget klientprogram som sätter `promptSourceKind: "autofix"`) är kundens start
och följer reglerna ovan: en av de två gratis reparationerna är fortfarande
undantagen och räknas aldrig, men en öppen order ger inget undantag, och
spärren får neka den och den räknas mot de fem.

Taken är fail-open (samordnaren godkände det). Kan raden inte skrivas loggas
felet, strömmen slutar som förut och taket missar den ordern. Kan taket inte
läsas släpps bygget in, som vid spärren ovan. Taken läses utan lås, och en
order som pågår har ingen rad förrän den slutat. Adminöppningen
(`reopenAccountBuildBlocks`) öppnar kvalitetsspärren och båda taken i en
transaktion: faller den öppnas ingen, och ett nytt försök börjar rent.

Kända gränser: raden gäller körningen, inte ordern. En order vars kvitto inte
bekräftas (varken misslyckat eller klart) kan startas om under samma order-id
och ge en andra rad; varje rad är ett riktigt modellanrop till kostnad 0
(fynd 6 i #2237). Upprepad modellkostnad efter vårt eget kastade fel har inget
tak; skyddet är journalraden och anropsgränserna, och det godtas för piloten på
preview (samordnarens beslut 2026-12-14). Kvittot för en systemstartad autofix
bygger bara på CSS-fel, den enda automatiska autofix klienten startar. En kund
som själv ändrar filerna får ingen verifierad autofix på den versionen; en ny
betald generering ger en ny version, och den får en.

**Utanför stoppet.** Bara ett vanligt kontos markör med en öppen beställning
får ett utslag. Kampanjens markörer (snabbstarten och den klassiska
kampanjen), en version som redan har undantaget för vårt fel och en markör för
efterbearbetning av en version utan markör (`usage_started_at`) följer sina
egna regler och öppnar ingen beställning. En godkänd beställning och en
publicerad version (en deployment med `status = 'ready'`) får inget utslag,
eftersom leveransen inte stoppades (agentens val, granskningsfynd 6 och fynd F1
på #2210).

Med saldo X och Y gratisversioner kvar kostar varje slutligt stoppad version
därmed 0, utan tak, med högst två gratis reparationer var. Efter tre
underkännanden på ett dygn startar inga nya byggen förrän fönstret glidit
eller en admin öppnat. För att starta ett bygge gäller startkravet som förut:
utan saldo och utan gratisversion startar inget bygge.

**Schemalagd körning (F07 steg 2).** En körning som schemat startar
(`trigger: "schedule"` i
[verify-run.ts](../../src/lib/gen/verify/server-verify/verify-run.ts)) är
arbete som kunden aldrig beställt. Den körs med `customerBillable: false` i
usage-sammanhanget
([llm-usage.ts](../../src/lib/observability/llm-usage.ts)), så dess
modellanrop (verifiering, reparation, bilder) skrivs utan version och nyckel,
når aldrig versionens avräkning och är vår kostnad. Schemat är avstängt; det
här är villkoret för att slå på det.

Kända begränsningar:

- Misslyckas alla tre försöken att skriva utslaget (databasen nere i mer än
  någon sekund direkt efter att raden fälldes) loggas det och versionen
  debiteras som förut (fynd F5b, `SM-192` i bugglistan). Ikappkörningen kan
  inte härleda utslaget ur
  versionsraden: raden säger inte om felet var vårt, och kundens nästa ändring
  skriver över den.
- En beställning som aldrig fått något utslag eller godkännande (grinden var
  avstängd eller otillgänglig när den byggdes) är öppen tills kunden ändrar
  filerna. Fäller en senare körning den utan att kunden ändrat något, ges
  utslaget.
- Har kunden använt de återbetalade credits innan en betald reparation
  debiteras, kan avräkningen dra kontot till övertrasseringsgränsen och skriva
  av resten, som vid andra byggen.
- Återöppningen har inget gränssnitt i admin, bara API-anropet.
- En `failed` rad som reparationsrutten fällt utan utslag stängs inte av sig
  själv: kunden kör `/quality-gate` eller `/repair` igen för utslaget och
  återbetalningen, och ingen schemalagd sopning byggs (ägarbeslut 2026-12-14,
  tidigare `SM-194`). Ett tomt `/repair` och ett direkt `/quality-gate` på en
  `repair_available`-version svarar 409 utan utslag (samma beslut, tidigare
  `SM-195`). Återbetalningen utan konto väntar på kontots nästa byggstart
  (`SM-197` i bugglistan).
- SM-178 (snabbstartens försök när grinden är avstängd) är en annan mekanism
  och ändras inte här.

**Taket för reparationer.** Kort: högst två gratis reparationer per version
med undantag, alltså för den felkedja undantaget täcker (reparationerna skriver
över samma version). Fixa-knappen, Alina och den automatiska reparationen
delar en räknare med den manuella rutten. Sedan stannar det med ett tydligt
nytt val för kunden («Reparera för credits»). De interna slingvakterna
(serverns verifierings- och reparationsslinga i finalize och autofixens egna
försöksgränser) står kvar och räknas inte mot taket (granskarbeslut 2026-12-12
på Jakobs uttryckliga delegation, antaget av Jakob samma dag; det skriver om
det som redan gällde). Alla fyra ingångarna bokar på samma räknare,
`price_breakdown.streamInterruptionRepairs` på versionens markör, med
`bookStreamInterruptionRepair` under markörens radlås. Fixa-knappen, Alinas
`request_repair` och den automatiska autofixen går genom autofix-strömmen, som
bokar före kreditgrinden när den skriver över sin basversion; den manuella
rutten `/api/engine/chats/[chatId]/repair` bokar i sin preflight. En bokning
svarar gratis, betald eller `cap_reached` i samma anrop, så två samtidiga
reparationer tar aldrig samma sista gratisplats. Servern beslutar: klientens
`promptSourceKind` styr bara vilken väg som bokar, och utan
`acceptPaidRepair` blir det aldrig en betald bokning. En gratisbokning slipper
startkravet på båda vägarna: manuella rutten hoppar över kreditgrinden, och
autofix-strömmen kör grinden med `startRequirementWaived`
([server.ts](../../src/lib/credits/server.ts)), så inloggning, kontolåset och
kampanjens prövning står kvar men inget saldo krävs, och grindens `commit`
drar aldrig det fasta priset. Bara bokningen `free` sätter den; en betald
bokning, en autofix utan bokning och alla andra körningar har startkravet kvar,
och det fasta priset när turen slutar utan version med en fråga till kunden
eller kundens stopp (annars inget, F07). Vid taket svarar båda
vägarna 409 med `error` «De två kostnadsfria reparationerna av den här
versionen är använda. En ny reparation kostar credits som vanligt och startar
först när du väljer det.» och `notice` «De två kostnadsfria reparationerna av
den här versionen är använda. Den här reparationen kostar credits som
vanligt.». Byggaren visar `error` med knappen «Reparera för credits», som
skickar om samma reparation med `acceptPaidRepair`. En automatisk autofix som
fått svaret försöker inte igen på den versionen; bara kundens klick startar
den betalda reparationen.

En gratis reparation kostar alltid 0, också när den slutar utan version; den
gamla fasta regeln för `prompt.refine` (H20) gäller inte den (granskarbeslut
2026-12-12 på Jakobs uttryckliga delegation, antaget av Jakob samma dag).
Leverantörskostnaden journalförs ändå i `llm_usage`.

En gratisbokning lämnas tillbaka bara när reparationen uteblev på grund av oss
eller nekades innan den släpptes in (samordnarens beslut 2026-12-12). I
manuella rutten: upptagen version (409), saknad lease, 404 utan filer, en
sparad reparation som hann bli tillgänglig före leasen (409
`repair_awaiting_acceptance`, också en betald bokning), inget
reparationsunderlag (`noContext`, ingen fixer kördes), 503
`quality_gate_unavailable` och 500; en reparation som körde klart står kvar
som förbrukad, lyckad eller inte. I autofix-strömmen: ett avslag innan
kreditgrinden släppt in turen och dess beställning tagits emot (inget
modellarbete kan ha körts), en skrivning som vårt fel avbröt, en tur utan
version där strömmen skrev raden för vårt fel (`recordOurFault`, leverantörsfel
eller vår databas och vårt nätverk; signalen `onOurFault` i
[generation-stream.ts](../../src/lib/providers/own-engine/generation-stream.ts)),
och ett fel från oss som hanteraren fångar innan strömmen tagit över. Där är
allt utom kundens stopp vårt fel efter att bygget startat (bildförhämtningen,
pipelinen och strömmen kopplas upp), och före start avgör samma regel som i
strömmen (`isOurFault`: leverantör, databas, nätverk).

När grinden väl släppt in turen är platsen förbrukad, vad turen än slutar
med, om inte vårt fel stoppade den: ett svar på en fråga i stället för ett
bygge (`generateQaShortCircuitText` kör en modell), kundens Avbryt, en klient
som lämnat, ett tomt eller avklippt svar som inte är leverantörsfel, en ändring
som vakterna backade, eller ett fel som inte är vårt. Därför hoppar högst två
turer per version över startkravet (granskningsfynd F1 på #2201). En betald
bokning lämnas tillbaka när kreditgrinden nekar, och i autofix-strömmen också
när inget skrevs eller vårt fel avbröt skrivningen; då debiteras inte
reparationens usage, och utan version kostar den 0 som en vanlig körning
(F07), utom vid en fråga till kunden eller kundens stopp. I manuella rutten
står en betald bokning kvar efter 404, `noContext`, 503 och 500 och debiteras
som en vanlig reparation.

Känd begränsning: kraschar processen mellan bokningen och tillbakalämningen
(autofix-strömmens `finish()`, eller ruttens släpp vid fel) står en
gratisbokning kvar fast vårt fel stoppade reparationen. Likaså för ett vanligt
`Error` från vår egen kod som inte är leverantör, databas eller nätverk:
i finalize (strömmen kan inte skilja det från att finalize avvisar modellens
svar, som är kundens tur) och i hanteraren innan bygget startat (där kan det
vara modellens tomma svar på en fråga). Kunden förlorar då en av de två
gratisplatserna, högst två per version; inget debiteras för det.

Känd begränsning (genomförandets, agentens ord): en reparation i
autofix-strömmen känns igen på klientens märkning `promptSourceKind:
"autofix"` och basversionen, och texten och modellnivån kommer också från
klienten. De två gratis reparationerna kan därför vara vilken ändring av
versionen som helst, på vilken nivå som helst. Gränsen på två per version
står kvar, och en tur som slutar utan version av annat skäl än vårt fel
förbrukar sin plats.

Bara versioner med undantag (vårt fel eller slutligt stoppad) har taket. Kontots gratisversioner, kampanjens
versioner och vanliga betalda versioner bokar inget och följer sina regler
utan tak. På en version med undantag bokar serverns verifierings- och
reparationsslinga under finalize inget. Dess usage bär samma claim key som
begäran som startade den (`setLlmUsageContext` i finalize byter inte nyckeln,
och ett nästlat `runWithLlmUsageContext` ärver den), så den avräknas som den
begäran: till 0 i en gratis reparation och för versionen i övrigt, men inne i
en betald reparation hör finalize-passen till den betalda nyckeln och
debiteras med reparationen.

**Ofullständig ström i eval.** Felhändelsen för `provider_stream_incomplete`
bär `providerFault` också när tidigare steg skrev kod och bara det sista,
tomma steget klipptes
([stream-format.ts](../../src/lib/gen/stream/stream-format.ts),
grenen `streamIncomplete`). Evalens körare läser `providerFault` före
innehållet ([runner.ts](../../src/lib/gen/eval/runner.ts), `classifyEvalStreamOutcome`),
så en sådan körning blir `provider_error` och poängsätts inte, även om koden
från de tidigare stegen finns.

**Undantaget och fullständighet.** Undantaget kontrollerar inte om den sparade
versionen är fullständig: varje version som sparats efter `provider_stream_incomplete`
eller återställts efter vårt fel är gratis. Raden «Version waived after our
fault» i körloggen ([generation-stream-post-finalize.ts](../../src/lib/providers/own-engine/generation-stream-post-finalize.ts))
skrivs bara när avräkningen faktiskt skrev undantaget, alltså när markören
skapades nu (`establishGenerationBilling` svarar `streamInterruptionWaived`).
En reparation på plats av en version som redan har en markör och en
kampanjmarkör får ingen rad. Raden skiljer fallen åt per version: `waiver` är
`recovered_partial` eller `saved_after_incomplete_stream`, och `previewBlocked`
och `repairOfExistingVersion` följer med. Andelen kompletta versioner som gått
gratis går att mäta genom att para raden med versionens senare verifiering.
I databasen syns undantaget som `streamInterruptionWaived` och status
`stream_interrupted_unbilled` på markören, utan uppdelning per fall.
