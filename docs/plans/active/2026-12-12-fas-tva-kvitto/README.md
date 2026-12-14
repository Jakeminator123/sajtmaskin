# Fas två: kvitto per kriterium

Status: active (fas två inte stängd och inte kodklar: 36 blockerare öppna i koden; två riktiga byggen körda på preview; inget på `master`)
Avstämd 2026-12-14 mot `preview` `cf26200f5` (efter #2270): varje rad nedan är
prövad mot koden på den commiten, mot bugglistan och mot mergade PR:er. Där
bara samordnarens körlogg utanför repot är stöd står «antagande». Äldre
versioner av filen (med merge-SHA per PR för #2191–#2241) finns i git.

Det här är ett kvitto, ingen plan. Planerna är ägarens dokument 02 (kriterierna
B1–B10 och K1–K6), 05, 06 och 07 (sex leveranser) i
`Desktop\granskning-sajtmaskin`, utanför repot. Besluten står i
[beslutsregistret](../../../decisions/README.md) och felen i
[bugglistan](../../../../BUG-SWARM-BACKLOG.md). Filen skrivs om när läget
ändras; git är historiken.

## 1. Läget i tre delar

| Del | Läge | Bevis |
|---|---|---|
| Kod på `preview` | **Inte kodklar.** 36 buggrader och F22 är öppna blockerare (avsnitt 2 och 3). Av de 42 buggrader som stått som blockerare sedan kvittot 2026-12-13 (34 då, 8 tillkomna) är 6 stängda (`SM-198`, `SM-199`, `SM-201`, `SM-214`, `SM-215`, `SM-224`), alltså 14 % räknat i antal rader. Leverans 4 del G, H2 och I samt leverans 5 del O är inte byggda | `RETIRED_ID_LEDGER` i `scripts/dev/check-bug-backlog.mjs`; varje öppen rad läst på `cf26200f5` |
| Liveprov | **Två riktiga byggen på preview**, båda via byggarens förberedelse: M1 (skript, 0,72 USD) och M2 (startytan i webbläsare, 0,74 USD). Båda gratisversioner. Ej körda: mejlvägarna (B2), skissbygget (M3), betalt bygge med credits, pilot | Samordnarens körlogg (avsnitt 4); inte i repot |
| Produktion | **Inget av fas två är på `master`.** `origin/master` = `cd44711aa` (#2208, 2026-12-12) | `git log origin/master`, avläst 2026-12-14 |

Kriterierna med samma metod som förut (helt = 1, delvis = ½, inte påbörjat =
0, 16 kriterier): 4 helt, 11 delvis, 1 inte påbörjat = 9,5 / 16 ≈ 59 %,
oförändrat. Inget kriterium byter nivå: varje delvis-kriterium har kvar minst
en öppen rad, och de två byggena prövar byggarens väg, inte mejlvägarna som
B1, B2 och B8 gäller.

## 2. Betalning: avstämning

Påverkan 1–5. Bevisraderna gäller `cf26200f5`. «Slutsats ur koden» betyder att
felet är läst men inte kört.

### Stängt sedan förra kvittot

| Id | Vad | Stängd av | Bevis |
|---|---|---|---|
| `SM-198` | Betald reparation fälld av ett utslag utanför sin begäran debiterades | #2246 `d767871c2` | Ledgern; beslutsraden 2026-12-14 om deployreparationen |
| `SM-199` | «Publicera om med fix» körde fixern utan kreditgrind | #2246 | Ledgern; `src/app/api/v0/deployments/repair/route.ts` |
| `SM-201` | Spärrat konto gick förbi spärren med egen klient | #2244 `6bf44f501`, #2249 `bb8c9d205` | Ledgern; `src/lib/api/engine/chats/system-autofix.ts` |
| `SM-214` | Slut efter fel som inte räknas saknade tak | #2244 | Ledgern; tak tio i `src/lib/db/services/unbilled-order-block.ts`. Resten (vårt kastade fel) godtagen, avsnitt 6 |
| `SM-215` | Klientens autofix räknades i kundens tak | #2244 | Ledgern |
| `SM-224` | Vårt installfel gav `rejected` i grindvägen | #2254 `e35e6f98b` | Ledgern; `src/lib/gen/verify/quality-gate-outcome.ts` |
| G7 | En bekräftad revision kunde ge två debiterade byggen (avbrutet bygge, ombekräftelse, anspråkets fönster) | #2251 `2d2b0bd6a`, #2256 `8f8cd199c`, #2262 `2d63055a2` | Radlås i `src/lib/db/services/build-preparation.ts:389`; `scripts/db/build-preparation.postgres.test.ts`; M1: andra start 409, samma nyckel utan ny debitering (antagande: körloggen) |

### Öppet

| Id | Vad | Påverkan | Bevis |
|---|---|---|---|
| `SM-228` | Två samtidiga publiceringar av samma version debiteras båda | 2 | `src/app/api/v0/deployments/_route/post.ts:657`, `:682` |
| Effektlistan | En följdändring som bara ändrar effektlistan återställs, men `changeNotApplied` ser inte det: en debiterad version kan bli identisk med basen | 2 (skattning) | `src/lib/gen/stream/finalize-version/runner.ts:757-761`; `restored` i `src/lib/gen/stream/finalize-merge.ts:147`. Ingen buggrad |
| Studio «not found» | Ett protokollfel från Studio fryses som saknad källa i 15 min; kunden kan betala för ett bygge utan blocket | 2 | `src/lib/alina-library/library-client.server.ts:303-305`, `library-facts.server.ts:195`. Utkast #2271 rättar. Ingen buggrad |
| Prisbyte | Ett prisbyte som behåller antalet credits ger 409 `amount_mismatch` för köp som pågår: betalt utan credits | 2 (bara vid prisbyte) | `src/app/api/stripe/webhook/credit-payment.ts:17-31`, `:79`; `src/lib/billing/credit-packages.ts:72`. Ingen buggrad; larmet saknar mottagare |
| `SM-223` | Deployreparationens oavgjorda väg saknar tak (kostnadsloop för oss); tidsgräns i slutgrinden gratis men tidsbudget före grinden debiteras | 2 | `src/lib/gen/verify/server-verify/build-error-trigger.ts:254-268`. Väntar på ägaren |
| `SM-226` | Vårt installfel i servergranskningen ger `rejected` och räknas i spärren på tre | 2 | `src/lib/gen/verify/server-verify/failures.ts:41-57`; `verify-run.ts:1322` |
| `SM-178` | Med grinden av räknas mejllänkens versioner som misslyckade (latent: grinden är på) | 2 | `src/lib/db/services/kostnadsfri-campaign.ts:347-353` |
| `SM-093` | Återupptagning som slutar `superseded`/`starting` saknar tak i upp till sju dagar | 2 | `src/lib/db/services/server-repair-budget.ts:102`, `:107`, `:518` |
| `SM-192` | Utslag som inte kunde skrivas: stoppad version debiteras ändå | 2 | `src/lib/db/services/generation-billing.ts:2013-2047`. Kräver migrering |
| `SM-202` | Återställning nollar versionens reparationstak | 2 | `versions/route.ts:496-504`; `repair-billing-preflight.ts:118-120` |
| `SM-193`–`SM-197`, `SM-203`–`SM-206`, `SM-210`, `SM-213` | Kantfall i F07 (utslag, stopp, tak, admin) | 1 | Rader i bugglistan, alla lästa på `cf26200f5` |
| `SM-167` | Kundens stopp avbryter inte Sajtagentens reparation | 1 | `src/lib/openclaw/openclaw-store.ts:519-530` |
| `SM-220`–`SM-222`, `SM-225` | Deployreparationens betalerbjudande, Postgres-test, text, formatkontrakt | 1 | Rader i bugglistan |
| `SM-207`, `SM-208`, `SM-211`, `SM-212` | Egenkostnaden i journalen (ingen kundeffekt) | 1 | `generation-billing.ts:1563`, `:1569`, `:2120`, `:2436` |
| Manuell reparation | Ett kastat fel lämnar tillbaka gratisbokningen också när reparationen sparats | 1 | `src/app/api/engine/chats/[chatId]/repair/route.ts:1063-1069`; avsiktligt sedan #2246 och #2254, beslutsfråga |
| Liveprov | Betalt bygge med credits är aldrig kört; Stripe-nyckelns typ på preview är inte avläst | 3 | Avsnitt 5 (b) |

## 3. Övriga blockerare (B- och K-kriterier)

| Id | Kriterium | Vad | Påverkan | Läge på `cf26200f5` |
|---|---|---|---|---|
| F22 | Drift | Prewarm är på i alla tre miljöer mot beslutet «behålls av» | 2 | Väntar på ägaren; inte avläst här |
| `SM-217` | B4 | Återställd text och byggval kan försvinna före sparad start | 2 | `src/components/builder/chat/ChatInterface.tsx:637`, `:700` |
| `SM-216` | B3 | Klassiska kampanjvägen: `in-progress` utan tidsgräns | 2 | `src/lib/kostnadsfri/mail-register-contract.ts:113-120` |
| `SM-218` | B7 | Ett namn efter «bokningssystem» ger Cal.com | 2 | `src/lib/builder/follow-up-capability-vocabulary.ts:172-178` |
| `SM-176` | B5 | Två flikar i klassiska wizarden ger två projekt | 2 | `src/components/kostnadsfri/kostnadsfri-page.tsx:273-292` |
| `SM-154`, `SM-155` | B5 | Projekttaket följer saldot; ombygge av äldre projekt spärras | 2 | `src/lib/projects/project-limit.ts:36-41`; `project-cap.ts:55` |
| `SM-190`, `SM-191` | B9 | Gatuspärren i Alinas snabbändring | 2, 1 | `src/app/api/engine/chats/[chatId]/quick-edit/route.ts:220-223` |
| `SM-181` | B10 | Fingeravtrycket läser inte `npm-shrinkwrap.json` | 1 | `preview-host/src/runtime/package-install.js:940-953`; kräver hostdeploy |
| Klickad funktion som fil | B7 | En klickad funktion (galleriet i M1 och M2) kan ligga som fil utan att visas; ingen kontroll fäller det | 3 | Ingen kontroll på `cf26200f5`; skisskvittot (#2263, utkast) och den renderade kontrollen ska fånga det |

Utanför fas tvås kriterier (min bedömning, ingen visar debitering, kvot eller
upprepad kostnad): `SM-136`, `SM-141`, `SM-142`, `SM-145`, `SM-151`–`SM-153`,
`SM-165`, `SM-168`, `SM-169`, `SM-179`, `SM-227`, `SM-229`, `SM-230`.
`SM-219` står under produktion i avsnitt 5 (c). Bugglistan har 51 öppna rader:
36 blockerare, 15 utanför.

## 4. Kriterierna B1–B10 och K1–K6

«Provat» betyder riktigt bygge. M1 och M2 är byggarens förberedelse på
preview, inte mejlvägarna.

| Kriterium | Läge | Nytt sedan 2026-12-13 | Provat | Kvar |
|---|---|---|---|---|
| B1 samma överlämning för mejlkunder | Helt i koden | – | Nej | Mejlvägarnas prov (B2) |
| B2 kortlänk, reservlänk och kod | Delvis | – | Nej | Inget mejlprov kört |
| B3 skilda händelser, import ej AI-bygge | Delvis | – | Nej | `SM-216` |
| B4 krav följer UI → start → brief → sida | Delvis | Bekräftat underlag på servern och start från bekräftad revision (#2243, #2251, #2252); bekräftade val vinner över tolkningen (#2248); startytan (#2255, #2269); skissen fryses och når starten (#2256, #2257, #2260) | M1, M2: bortval, «ingen webbshop», kravets rubrik och karta höll (antagande: körloggen) | `SM-217`; mejlvägen |
| B5 inga dubbla projekt eller extra kvot | Delvis | En revision ger ett bygge (G7, avsnitt 2) | M1: andra start 409 (antagande) | `SM-154`, `SM-155`, `SM-176` |
| B6 bransch med samma kontrakt i båda repona | Helt | – | Tester | JakobScrape saknar CI |
| B7 uttrycklig funktion blir synlig demofunktion | Delvis | Katalog och inspiration (#2247), förberedelsens funktionslista (#2250) | M1, M2: karta användes; galleriet låg som fil utan att visas | `SM-218`; klickad funktion som fil; fri text som «bokning av tid» ger ingen funktion och ingen signal |
| B8 en sida förval, tre som tak | Helt | – | M2: en sida med ankarlänkar | Mejlvägen |
| B9 verifierade kontaktuppgifter | Delvis | – | Nej | `SM-190`, `SM-191` |
| B10 test, debitering och kvot per kvalitets- och retryfall | Delvis | #2244, #2246, #2249, #2254 (avsnitt 2) | Gratisversion, 0 credits i M1 och M2; inget fel- eller retryfall live | Avsnitt 2 |
| K1 körnings-id genom kedjan | Delvis | – | Nej | Kedjan inte mätt |
| K2 egenkostnad skild från kundkostnad | Delvis | – | M1, M2: kostnad per fas avläst i `llm_usage` (antagande) | `SM-207`, `SM-208`, `SM-211`, `SM-212` |
| K3 modell, nivå, prisversion fryses | Helt för nya rader | – | – | Alinas standardväg `unknown` |
| K4 kvot- och avdragsregel per strömfel | Delvis | Som B10 | Nej | Som B10 |
| K5 begripliga startkrav och paketvärde | Delvis | – | Nej | Nivån och kostnaden syns inte vid bekräftelsen (fynd ur M2) |
| K6 hela kundresan utan dubbelräkning | Inte påbörjat | – | Nej | Mät efter piloten |

## 5. Det som återstår

### (a) Kod på `preview`

| Vad | Läge |
|---|---|
| Blockerarna i avsnitt 2 och 3 | 36 buggrader och F22 öppna; ungefär hälften ryms i små PR:er utan migrering, resten kräver migrering, hostdeploy eller beslut (skattning) |
| Leverans 4 del G: skisskvittot (del på sidan, inte bara fil) och kvittokortet | #2263, utkast, granskning pågår |
| Leverans 4 del H2: effektbrytaren i kvittokortet | Byggs efter G; servern finns (#2245), ingen klient anropar rutten |
| Renderad kvittokontroll (L4-kontraktet §5 B: `sketch_part` i produktkontrollen, desktop och mobil, nåbar från `/`) | Inte byggd; egen PR före acceptansbygget |
| Leverans 4 del I: Alinas agent-order utan kapning (`overflow` i `agent-build-order.ts`) | Inte byggd; efter acceptansbygget |
| Leverans 5 del O: mejlkundens förifyllnad (`basisFromQuickStart` → PUT `by: "prefill"`) | Inte byggd; schemat tar emot `prefill`, ingen anropare |
| Chattkortet «Arbetar med din sajt» står kvar efter klart bygge (fynd ur M2, påverkan 3) | Orsaken är inte fastställd: meddelandets id stämmer på `cf26200f5`, så ett annat villkor faller (antagande). Prövas i webbläsare före rättning |
| Studios protokollfel som saknad källa | #2271, utkast |

### (b) Liveprov

| Prov | Läge |
|---|---|
| M1: bygge från bekräftat underlag | Gjort 2026-12-14 (0,72 USD, 6 anrop, gratisversion) |
| M2: samma via startytan | Gjort 2026-12-14 (0,74 USD, 6 anrop, gratisversion) |
| M3: skissbygge på Mellan, brytaren av och på utan nytt bygge | Inte kört; kräver ägarens ja (skattning cirka 3 USD, 2–6). Skisser bekräftade före #2260 måste bekräftas om |
| Pilot: ett mejllänksbygge med skiss och ett betalt bygge med credits | Inte kört; kräver ägarens ja |
| Mejlvägarna enligt [provrecepten](../../../runbooks/provrecept-mejlvagar.md) (B2) | Inte kört |
| Mätningar: `guest-verify-deps`, byggtid, prewarm, kundresan (K6) | Inte gjorda |
| Inloggat samtal med Alina i adminlabbet på preview | Inte gjort |

### (c) Kvar till produktion

| Steg | När | Läge |
|---|---|---|
| Promote `preview` → `master` | Bara på ägarens ord | Inte gjort; F07 steg 4 och 5 går tillsammans |
| GitHub-token: `scripts/db/encrypt-github-tokens.ts --apply` mot PROD | Först efter promote (koden före #2258 dekrypterar inte) | Kört i DEV (1 rad, 0 kvar); inte i PROD |
| Spärrlistan: kör om bara `INSERT … SELECT … ON CONFLICT DO NOTHING` (rad 20–35 i `src/lib/db/migrations/add-kostnadsfri-mail-suppressions.sql`) mot PROD, och läs dashens Render-logg tills raden «Spärrlistan tog inte emot alla «nej tack»» upphör | Efter promote | Migreringen körd i DEV och PROD 2026-12-14 (antagande: sidosessionens överlämning) |
| `SM-193`: markörer utan `qualityGateOrder` | Vid promote | Engångsskript (DB-mandat) eller beslut att låta övergången gå |
| `SM-219`: `idx_prompt_handoffs_user` saknas i `db-init.mjs` | Före promote | Om indexet finns i DEV och PROD är inte avläst |
| F23: schemalagd serveråterupptagning | Efter beslut | Inget schema för `/api/engine/postchecks` i `vercel.json` |
| Gatewayn får `TOOLS.md` från #2221 och #2239 | Vid release från `master` | – |
| Upstash betalnivå (D05) | – | Ägarens kort |
| Loopia: `LOOPIA_SE_RESELLER_TARIFF` | – | Saknas |
| Sessioner utan lösenordets fingeravtryck | Upp till 7 dygn efter promote | Gäller tills de löper ut |

## 6. Samordnarens beslut (inte ägarens ord)

Ägaren har delegerat avvägningar och gränsvärden till samordnaren (2026-12-11,
2026-12-12, 2026-12-14). Besluten gäller piloten på preview och står i
[beslutsregistret](../../../decisions/README.md) där de rör pris:

- Tak fem order utan version per konto och dygn; tak tio för slut kunden kan
  upprepa; vårt eget kastade fel spärrar aldrig, och upprepad kostnad efter det
  har inget tak (godtaget för piloten, skattning 1–3 USD per försök).
- Deployreparationen följer reparationsregeln bara vid kodfel; annars vår
  kostnad.
- Gratis systemautofix bara på kod från vår egen generering.
- Fel i vårt installverktyg är gratis men räknas i taket tio (försiktigt val,
  ägarfråga nedan).
- Start från bekräftat underlag: bara klick räknas; klick vinner över
  uteslutning i fri text; inget kapas tyst; ett avbrutet bygge låser tills det
  är klart.
- L4: förlaga bara med licens MIT, Apache-2.0, ISC eller BSD; taket två block
  gäller Alinas `start_build`, inte skissdelar; inget prisavdrag för saknad del.
- L5: 30 Alina-frågor per projekt och dygn, 90 per konto och dygn i
  förberedelsen.
- Godtagna rester: `in-progress` faller tillbaka efter 30 minuter (klassiska
  vägen är `SM-216`); två kända falska bokningsorder (#2239); text på
  välkomstsidan efter «Ny chatt» utan omladdning sparas inte.

## 7. Väntar på ägarens ord

1. Promote till `master`, och därmed stegen i 5 (c).
2. Provbyggen: M3 och piloten (5 b); coachens förslag om stående ja med tak 20
   USD är inte besvarat.
3. F22: prewarm av eller på.
4. Installfel i taket tio (#2254), och `SM-223` med tidsgräns kontra
   tidsbudget.
5. Manuella reparationsvägen: gratisbokningen tillbaka vid kastat fel efter
   sparad reparation.
6. Produktfrågor ur M1: ska verifieraren fälla en klickad funktion som inte
   visas, och ska startytan säga vad fri text inte ger?
7. Publikinställningen som öppnar både röstavataren och Alina i förberedelsen
   (#2259 F6).
8. Ur bugglistans genomgång (#2258): Mailchimp-kärnans migreringsplan
   (`SM-227`); radering av gamla publika exportzippar; Stripe-nyckelns typ på
   preview; omkörning av Resend-dossierns bevis; extern övervakning mot
   `/api/health?probe=1`.
9. Upstash betalnivå och Loopias tariff.

## 8. Driftsatt i dag

| Tjänst | Release | Avläst |
|---|---|---|
| Vercel preview | `cf26200f5` (#2270), Vercels commitstatus `success` 09:26 UTC | 2026-12-14, `gh api …/commits/cf26200f5/status` |
| Vercel produktion | `master` `cd44711aa` (#2208) | 2026-12-14, `origin/master` |
| Fly `vm-fly-jakem` (preview-host, gästbild) | v81, 2026-12-12 07:50 UTC; ingen nyare | 2026-12-14, `fly releases` |
| Render `openclaw-sajtagenten` (gatewayn) | `dep-dcegtr8jo6nc73c1ii3g` från `cd44711aa`, live sedan 2026-12-12 | 2026-12-14, Render CLI |
| Render `sajtmaskin-dash` (JakobScrape) | `dep-dcfrj8h42hec738onlog` från `741a99580` (JakobScrape #42), live 2026-12-14 09:43 UTC | 2026-12-14, Render CLI och `gh pr list` |

Öppna PR:er mot `preview` (2026-12-14): #2263 (G), #2271 (Studios
protokollfel), #2039 (promptcache, parkerad) och fem Dependabot-PR:er.

## 9. Inte visat i koden, följs upp

| Punkt | Varför den står här |
|---|---|
| Postgres-test för två samtidiga gratisbokningar och vaktens JSON-fråga | Saknas; `SM-221` gäller två andra funktioner |
| Avräkningens SQL mot en riktig shadow-rad (#2217) | Bara enhetstest |
| Röstturens tidsgräns 90 s mot gatewayn (#2220) | Inte mätt |
| Tappat svar från Vercel efter accepterad deploy: kunden återbetalas och sajten kan gå live | Antagande ur granskningen av #2258, inte kört |
| Tabellen `domain_orders` i DEV och PROD (#2241) | Inte avläst |
| Ostadigt test `src/components/kostnadsfri/quick-demo-page.test.tsx:779` | Händelseordning; rött ibland i tung CI |
| JakobScrape: README om «Sida genererad», GitGuardian-incident 43121277 | Samordnarens bedömning, inte prövad här |

## 10. Nästa agent läser först

1. Det här kvittot.
2. [Bugglistan](../../../../BUG-SWARM-BACKLOG.md) och `npm run check:bug-backlog`.
3. [Beslutsregistret](../../../decisions/README.md), raderna 2026-12-12 till
   2026-12-14 och Avgjorda frågor 2026-12-12.
4. [`llm-pipeline.md`](../../../architecture/llm-pipeline.md#fel-avbrott-och-debitering-per-händelse),
   fel, avbrott och debitering.
5. [Provrecepten](../../../runbooks/provrecept-mejlvagar.md).

Därefter vid behov ägarens dokument 02, 05, 06 och 07 i
`Desktop\granskning-sajtmaskin`. Livekod och aktuella tester avgör vad som är
gjort.
