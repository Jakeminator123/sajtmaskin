# H01: Publicera exakt den revision som godkändes

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 1 |
| Insats | S |
| Påverkan (1-5) | 3 |
| Gäller | Produktion och preview |
| Ägarbeslut | Ingen. Standardval: den godkända revisionen publiceras; lås mot senaste revisionen görs bara om ägaren kräver det. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1948, mergad till `preview` (`4f5c4eeac`). Produktionen fick ändringen i promoten #1995 (2026-12-07).

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Grinda och publicera samma revision | Byggd | Revisionsskillnad ger 409 `DEPLOY_VERSION_CHANGED` före debitering och Vercel-anrop. |
| 2. CAS för in-place-skrivare | Återstår | Rör fyra filer på server och klient och ändrar vad kunden ser (en F3-version måste verifieras om efter fixup). Egen PR. |
| 3. Spara vilken revision som gick live | Delvis | Revisionen finns i svaret och i loggraden `site.deploy.done`. Kolumnen `deployments.files_revision` kräver eget DB-mandat. Portalens meta per version är inte gjord. |

**Uppföljning ur granskningarna:** inga kvarstående fynd. Klienten visar 409-texten men har ingen egen hantering av `retryable`.

## Mål

Deploy-POST ska skicka samma filrevision till Vercel som release-gaten godkände, annars svara 409.

## Klart när

- Ett test i `route.test.ts` (blocket för F3-publiceringslåset) visar 409 när snapshotens revision skiljer sig från den grindade radens.
- Fixturerna är koherenta: grindrad och snapshot bär samma revision i de gröna fallen.
- Ingen kredit dras och inget Vercel-anrop görs vid 409.

## Åtgärder

### 1. Grinda och publicera samma revision i deploy-POST

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Stänger fynd A: det godkända innehållet blir det publicerade. Samma mönster finns redan i preview (ensure-version-preview.ts:113-116).
- **Hur:** I src/app/api/v0/deployments/_route/post.ts efter rad 317: om versionFilesSnapshot.filesRevision !== (engineVersion.files_revision ?? null), svara 409 { code: 'DEPLOY_VERSION_CHANGED', retryable } innan debitering. Kör resolveDeployReleaseGate igen på snapshotens lifecycleStage, verificationState och releaseState. Använd snapshot.filesRevision på rad 399 (package-tree-gaten). Lägg filesRevision i svaret och i loggen site.deploy.done. Test i route.test.ts, blocket 'F3 ReleaseGate publish lock (Ö1)' (rad 761): grindrad passed rev_A och snapshot pending rev_B ska ge 409, commit och createVercelDeployment ska inte anropas. Gör beforeEach-fixturerna (217-231) och F3-testerna (789-842) koherenta med samma revision och stadium.
- **Risk:** Testfixturer som saknar files_revision måste få det, annars ger de 409. Ingen DB-ändring.

### 2. CAS för alla in-place-skrivare av files_json

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Fixar och kundändringar ska inte kunna skrivas över tyst, och ändrat innehåll ska inte behålla 'passed'.
- **Hur:** normalize-text/route.ts och validate-css/route.ts: läs med getVersionFilesSnapshot och skriv med expectedFilesJson: snapshot.filesJson plus invalidateVerification: true när något ändrats. Svara 409 när CAS missar. files/route.ts loadOwnEngineFilesForChat (76-87) använder snapshoten, och saveOwnEngineFiles skickar expectedFilesJson. Kör validate-css och normalize-text i följd i stället för parallellt (useBuilderDeployActions.ts:661-708). Tester enligt mönstret i validate-images/route.test.ts:166.
- **Risk:** Med invalidering efter promotion måste en F3-version verifieras om efter en fixup. Det är avsiktligt och syns för kunden.

### 3. Spara vilken revision som gick live

- **Insats:** S. **Påverkan:** 1.
- **Varför:** Support och portal ska kunna säga vilket innehåll som är publicerat när versionId har ändrats in-place.
- **Hur:** Utan migration: filesRevision i deploysvaret, i site.deploy.done och i buildPortalStatusMetaPatch per version (post.ts:909-926). Med migration, separat DB-mandat: kolumnen deployments.files_revision.
- **Risk:** Inget, så länge migrationen hålls utanför.

## Fynd och bevis

### F3-publicering kan skicka en overifierad in-place-revision till Vercel (fynd A, oförändrat vid HEAD)

- **Allvar:** medel, inte motgranskat. **Typ:** kontraktsbrott.
- **Bevis:** post.ts:138 läser raden; post.ts:153 grindar på den; post.ts:317 läser filerna på nytt utan att jämföra files_revision och utan ny grind. Debitering post.ts:569, Vercel post.ts:893. In-place-ändring: files/route.ts:96-100 → version-files.ts:92-99 (samma versionId blir draft/pending). F3-kodändringar går alltid in-place: engine-files-patch.ts:187-192 och 245-250 (quick edit avböjer integrations_base; flaggan är AV som standard, rad 5-14). Repro: 'REPRO_STATUS 200 VERCEL_CALLS 1 CONTAINS_B true CHARGED 1'.
- **Scenario:** En F3-version X är passed (rev A). Kunden trycker Publicera. Under DB-rundorna mellan rad 138 och 317 sparar kodvyn en fil in-place, så X blir pending med rev B. B skickas till Vercel med A:s godkännande, och krediterna dras även om Vercel-bygget sedan fallerar.

### Deploy-testerna godkänner redan att grindrad och innehållsrad säger olika (false-green)

- **Allvar:** låg, inte motgranskat. **Typ:** false-green.
- **Bevis:** route.test.ts:217-231: i beforeEach ger snapshoten lifecycleStage 'design' och verificationState 'pending'. F3-testerna route.test.ts:809-842 sätter grindraden till integrations/passed och förväntar 200. route.test.ts:1760-1798 visar att routen ser en ändrad revision men bara rapporterar den i brandedPilotGate.
- **Scenario:** Sviten är grön trots fynd A och kan inte upptäcka en regression i revisionsbindningen. En rättning kräver att fixturerna görs koherenta.

### In-place-skrivare saknar CAS; normalize-text och validate-css nollställer inte heller verifieringen

- **Allvar:** låg, inte motgranskat. **Typ:** bugg.
- **Bevis:** normalize-text/route.ts:36 och 60-63 samt validate-css/route.ts:73-76 gör read-modify-write utan expectedFilesJson och utan invalidateVerification. Klienten kör båda parallellt efter varje färdig generering (useBuilderDeployActions.ts:661 och 708; useBuilderPageController.ts:213 autoFix:true). files/route.ts:76-100, 174-197, 235-263 och 307-313 saknar också CAS, fast version-files.ts:63-74 erbjuder det och readiness-stamp.ts:452-455 använder det.
- **Scenario:** En version har både CSS-fel och unicode-escapes. Båda routerna läser samma filer och skriver varsin hel files_json, så den sista skrivningen raderar den andras fix. Samma sak kan hända om kunden sparar in-place under fixuppen: kundens ändring skrivs över. Landar fixuppen efter promotion ligger 'passed' kvar på ändrat innehåll.

### Deploymentraden sparar inte vilken filrevision som gick live

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** schema.ts:114-139 har ingen revisionskolumn. post.ts:549-552 createDeploymentRecord får bara chatId och versionId. Svaret på post.ts:1062-1101 och loggen site.deploy.done på 1045-1060 saknar också revisionen.
- **Scenario:** Efter en in-place-ändring av samma versionId kan varken UI eller support avgöra om live-sajten är A eller B. 'Live version X' pekar på innehåll som ändrats.
