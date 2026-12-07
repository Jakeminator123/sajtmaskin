# Kostnadsfri mail register

Sajtmaskins Postgres-databas är sanningskälla. `kostnadsfri_pages` är det
bakåtkompatibla företagsregistret; `kostnadsfri_mail_events` är den additiva
historiken med en rad per mejl. Historiska `post-scrape` och `render-mail-flow`
klassas inte om.

## Snabbspårets byggprojekt i företagsregistret

Inför sändning kan JakobScrape anropa `POST /api/kostnadsfri` med `x-api-key`,
företagsprofilen, `quickPreview: true` och
`quickMailTrace: { mailId, variant }`. `mailId` är utskickets 32 gemena
hextecken och `variant` är `rent` eller `animated`. Samma förberedelse för
samma inbjudan och mejl återanvänder länkarna. Ett uppföljningsmejl får ett eget id.

- `quickMailUrl` är knappens och textdelens färdiga adress under `/q/`. Bevara
  dess ägarfragment när det finns. Mottagaren ser förslaget direkt och väljer själv att öppna byggaren.
- `quickPreviewImageUrl` finns när en faktisk skärmbild är redo. Den har en
  separat nyckel under `/q-image/`. Bildhämtning skapar varken klick, demokonto eller projekt.
- `quickPreviewImagePending: true` betyder att skärmbilden fortfarande förbereds på servern.
  Avsändaren kan vänta kort och göra ett omprov med samma mejl-id innan innehållet
  sparas för sändning. Den första giltiga knapplänken fungerar även om bilden uteblir.
- `quickPreviewUrl` är den längre reservadressen för samma förslag.
  Spara utskickets utfärdade adresser före SMTP så att ett återförsök använder samma innehåll.

Sedan 2026-12-06 förbereds ett förslag för varje inbjudan med igenkänd bransch,
inte bara för de tre fotomallarna. `industry` är fortfarande registrets etikett
som fritext; Sajtmaskin sorterar den till ett av tretton branschteman och visar
etiketten som den är. Sedan 2026-12-07 (ägarbeslut D7) får även `Övrigt` och en
saknad eller okänd etikett ett förslag i mejlvägen (`quickPreview`): ett neutralt
tema med samma registeruppgifter. `Lagerbolag` får som förut enbart den vanliga
inbjudan. Svaret har samma fält som tidigare, så avsändaren behöver inte ändras.

Företag som fått den vanliga inbjudan (länk och kod) får samma förslag efter rätt
kod: `POST /api/kostnadsfri/<slug>/verify` svarar då med `quickPath`. Det gäller
uppföljningsmejl och äldre utskick, och kräver ingen ny registrering. Den vägen är
kampanjens mätbas och ändras inte av D7: efter koden skapas ett nytt förslag bara
vid igenkänd bransch eller styrkt fotomall, annars får företaget guiden. Ett
förslag som redan är sparat visas som det är.

`GET /api/kostnadsfri` returnerar `pages[].quickBuilder` per företag.
Fältet kan saknas hos en äldre API-version. Värdet `null` betyder att
bygguppgifterna saknas eller att projektets bindning inte kan verifieras.

| Fält | Betydelse |
|---|---|
| `activated` | Grundversionen finns i den chatt och det projekt som bundits till inbjudan. |
| `completedEdits` | Antalet distinkta `quick_followup_1`–`quick_followup_3` som har förbrukat en fri ändring (`campaign_free_applied`) med revisionskvitto för en godkänd, befordrad motorversion i samma chatt. En pågående verifiering ger noll. En senare redigering av versionsraden bevarar kvittot för den redan förbrukade ändringen. |
| `mailMessageId` | Kampanjbindningens mejl-id med matchande SMTP-acceptans för företaget, annars `null`. |

En inbjudan utan aktiverat byggprojekt ger `{ "activated": false, "completedEdits": 0, "mailMessageId": null }`.
Själva aktiveringen sparar en grundversion och ger noll kodändringar.
Det äldre textverktygets sparade ändringar redovisas i `quick.edits`.

## Registrera ett accepterat mejl

`POST /api/kostnadsfri` kräver `x-api-key`. Det befintliga underlaget behålls.
Ett nytt utskick kan dessutom skicka:

```json
{
  "companyName": "Acme AB",
  "contactEmail": "hej@acme.example",
  "sentAt": "2026-10-03T08:30:00.000Z",
  "source": "render-mail-flow:text",
  "mailEvent": {
    "messageId": "0123456789abcdef0123456789abcdef",
    "flowId": "flow_123",
    "step": "first",
    "variant": "text",
    "sender": "hej@sajtmaskin.se",
    "recipient": "hej@acme.example",
    "scheduledAt": "2026-10-03T08:29:00.000Z",
    "smtpAcceptedAt": "2026-10-03T08:30:00.000Z",
    "deliveredAt": null,
    "repliedAt": null,
    "outcome": "accepted"
  }
}
```

`messageId` är de 32 hextecknen från
`sha256("render-mail-flow-v1:" + flowId + ":" + jobId).slice(0, 32)`.
Samma id och samma fakta är idempotent (`duplicate`). Samma id med andra fakta
ger 409. Samma oförändrade mejl får bara gå framåt: `scheduled` →
`uncertain`/`failed` → `accepted`; acceptans kan inte rullas tillbaka och
`uncertain` och `failed` byter inte till varandra (409). `step=follow` skapar en ny mejlrad men ändrar inte företagets
ursprungliga `sentAt` eller `source`. Ett senare `step=first` (nytt flöde)
skriver inte heller över ett redan registrerat `sentAt/source`. `sentAt` betyder SMTP-acceptans i det
bakåtkompatibla registret, inte första utskicket och inte leverans.

Förberedelse utan SMTP-acceptans ska inte skicka `sentAt`, variantsource eller
`smtpAcceptedAt`. Ett `scheduled`, `uncertain` eller `failed` `mailEvent` får
registreras utan de fälten; eventsraden bär då sin variant men företagsregistrets
`sentAt/source` lämnas orörda. Leverans och svar är separata senare utfall och
får inte gissas ur acceptansen. När de finns skrivs de i `deliveredAt` och
`repliedAt`; de ändrar inte innebörden av `smtpAcceptedAt`.

## Läsning

### Svar från inkorgen och leveransbesked

JakobScrapes inkorgsläsare läser one.com med IMAP i läsläge. Den matchar
kampanjens Message-ID och mottagaradress. Ett vanligt svar, autosvar och
ett maskinläsbart leveransbesked har olika betydelser. Ett SMTP-kvitto
registrerar fortsatt tidpunkten när avsändarens server accepterade utskicket.

`POST /api/kostnadsfri/mail-events/feedback` kräver registrets befintliga
`x-api-key`. Formatet är `{ mailbox, scanComplete, observations }`, där varje
observation innehåller `messageId`, `recipient`, `observedAt` (IMAP-serverns
mottagningstid) och `kind` (`reply`, `automatic`, `delivered`, `bounced` eller
`delayed`). Servern matchar både avsändande brevlåda och ursprunglig mottagare
mot ett accepterat mejl. Omprov behåller den tidigaste observationen per typ.
Svar och positiva leveranskvitton fyller också i de äldre tidsfälten.
Varken brevtext, bilagor eller lösenord skickas till Sajtmaskin.

Driftordning: applicera den additiva migrationen `add-kostnadsfri-mail-feedback.sql`
enligt DB-runbooken och publicera API och admin. Publicera sedan den matchande
JakobScrape-versionen och sätt `MAIL_INBOX_SYNC=true` på utskickstjänsten i Render.
Den använder samma one.com-konto som SMTP. Inkorgen och mappar som IMAP markerar som
skräppost ingår. Ytterligare mappar kan anges med `MAIL_IMAP_EXTRA_FOLDERS`.
Första kontrollen söker igenom befintliga mejl. En daglig omläsning kan matcha
kvitton som kom före registerposten och finns kvar i en läst mapp. Äldre mejl utan matchande id får ingen
automatisk tillskrivning. Vissa mottagarservrar skickar aldrig leveranskvitton.
IMAP-inloggningen, utskickets avsändaradress och en eventuell `Reply-To` måste
avse samma brevlådeadress. Ett annat visningsnamn går bra. Kontrollera tidpunkten
och de matchade beskeden i `/admin/kostnadsfri`.

Adminens räknare gäller hela utskickshistoriken. För att visa ett bekräftat
nollvärde krävs en slutförd kontroll inom 15 minuter för varje adress som sänt
ett accepterat mejl. En äldre avsändare ingår även efter kontobyte. Saknad eller
för gammal kontroll ger ett streck för nollor, medan redan observerade besked
fortsätter att visas. En öppen adminvy uppdaterar status när tiden löper ut.

`GET /api/kostnadsfri` behåller de credential-fria företagsfälten och lägger
till `generation`, `registry`, `analytics` och `generation.available`.
Analysfel ger `visits`, `verified` och `started` som `null`, aldrig falska nollor.
`analytics.complete=false` betyder att värdena är en undre gräns.

Defaultläsningen behåller tidigare ordning och högst 2 000 rader. En komplett,
stabil id-ordnad läsning börjar med `?cursor=0&limit=500` och följer
`registry.nextCursor` tills `registry.complete=true`. `registry`, `analytics` och
`generation` valideras som en del av kontraktet: `complete=false` har alltid
en `nextCursor`, `complete=true` aldrig, och otillgänglig analys kan inte vara
`complete`. Om defaultläsningen
kapas (`complete=false`) är `registry.nextCursor` `"0"`: legacyordningen kan
inte återupptas, så konsumenten läser om hela registret i id-ordning och
deduplicerar på `slug`.

`GET /api/kostnadsfri/mail-events?limit=500` läser enskilda mejl i stigande
skapelseordning. Följ dess opaka `nextCursor` tills `complete=true`. Markören
bär `created_at` med mikrosekunder plus `messageId`, så sista raden upprepas
aldrig och rader med samma tidsstämpel hoppas inte över. En markör med bara
millisekunder, eller ett datum som inte finns (t.ex. `2026-02-31` eller år
`0000`, som PostgreSQL saknar), avvisas med 400.

Ett `mailEvent` för ett företag som har avregistrerat sig ger 409, både
`step=first` och `step=follow`. När `POST` skapar en ny sida med `mailEvent`
sparas sidan och mejlraden i samma transaktion; ett redan registrerat
`messageId` ger 409 och ingen ny sida.
För en befintlig sida låses företagsraden och avregistreringen läses om i samma
transaktion som mejlraden skrivs, så en samtidig avregistrering kan inte
smita förbi kontrollen.
Företagets `sentAt/source` fylls i samma låsta transaktion och bara medan
`sent_at` är tomt, så två samtidiga första mejl kan inte skriva över varandras
kohort. Bransch, kontaktadress och profil är separat företagsmetadata: varje
accepterat mejl (`first` eller `follow`) får uppdatera dem under samma lås och
avregistreringskontroll, utan att röra `sentAt/source`. En konflikt eller en
avregistrering ändrar ingenting. A/B-nämnaren `firstAccepted` räknar företag
med minst ett accepterat första mejl, i den kohort som företagsradens bevarade
`source` anger. Varje företag räknas en
gång oavsett i vilken ordning dess mejl accepterades; alla mejlrader behålls.
Admin visar generationsantal från det visade företagsregistret separat från
eventregistrets accepterade förstamejlsföretag. Historik utan mailEvent och
ett eventuellt kapat företagsregister gör dessa underlag olika; de presenteras
inte som en konverteringskvot. När analysen är otillgänglig inaktiveras
besöks-/verifierings-/formulärfilter i stället för att behandla okända tal som noll.

`generation.state` är `unknown`, `not-started`, `in-progress`, `succeeded`
eller `failed`. `completedAt` finns bara för `succeeded`; `siteId` är projektets
interna id. Saknat eller ogiltigt generationsfält degraderas till `unknown`
utan att utskicksraden underkänns. `started` betyder fortfarande att en
prompt-handoff skapades, inte att en sajt genererades.

## Säker korrelation

Länken får bära `mail_id` och `variant=rent|animated`, men de är inte
behörighet eller leveransbevis. Vid korrekt lösenord kontrollerar servern att
`mail_id` är ett accepterat event för samma slug innan id:t signeras in i det
befintliga kampanjkvittot. Projekt-, chat- och versionsbindningen görs därefter
från kvittot. Ett gissat eller ändrat queryvärde utelämnas och kan inte skapa
en kampanjbindning eller lyckad generation.

Fixture för isolerade konsumenttester:
[`docs/mail-register-contract.fixture.json`](../mail-register-contract.fixture.json).
