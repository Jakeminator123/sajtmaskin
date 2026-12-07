# H05: Kontaktformulär: spamskydd och smalare väg till Resend

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 1 |
| Insats | S |
| Påverkan (1-5) | 4 |
| Gäller | Dossier (`data/dossiers/hard/resend-contact-form`) och capability-inferensen |
| Ägarbeslut | Ingen. Slutför B2-T1 i `2026-12-03-sajtmaskin-lyft/00-arbetslista.md`. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1952, mergad till `preview` (`bc1c612fa`). Produktionen fick ändringen i promoten #1995 (2026-12-07). Arbetslistans rad för B2-T1 är inte uppdaterad.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Spamskydd | Byggd | Honeypot `_gotcha` och tidsfälla (under 3 s räknas som bot). Ett avvisat anrop svarar som ett lyckat. Ämnet kapas till 150 tecken. Båda kontrollerna släpper igenom om fälten saknas. Demonotisen är besökarneutral. |
| 2. Swish och Klarna i Stripe-dossiern | Byggd | Nytt steg i `providerSetup` och en mening i `summarySv`, belagt i Stripes dokumentation. Ingen kodändring. |
| 3. Smalare väg till Resend | Byggd | Bara kontakt-, offert- och förfrågningsformulär (`needsContactForm`) väljer Resend i reservvägen. Sajtanalysen kräver formulärord som hela ord. |

**Inte med i PR:n:** rate limit eller captcha på `/api/contact`, en strukturerad formulärsignal i sajtanalysen och nytt liveprov (`lastVerified` är orört; H14 åtgärd 6 äger provet).

**Uppföljning ur granskningarna:** publiceringsvarningen hänvisade till Bygg integrationer även när ingen Resend-dossier planerades. Rättningen finns i [H18](H18-uppfoljningar-ur-granskningarna.md) (#1968, U1).

## Mål

Kontaktformulärets route ska ha grundläggande spamskydd, generiska ord som "formulär" ska inte välja Resend-dossiern, och Stripe-dossiern ska säga hur Swish och Klarna aktiveras.

## Klart när

- Honeypot och tidsfälla i route och formulär; avvisat formulär ser lyckat ut men skickar inget.
- Nakna `form|formulär` väljer inte längre contact-form; kontakt-, offert- och förfrågningsformulär gör det.
- `stripe-checkout/manifest.json` (providerSetup och summarySv) säger hur Swish och Klarna aktiveras i Stripe.
- `npm run dossiers:validate-all` och `npm run dossiers:capability-map:check` är gröna.

## Åtgärder

### 1. Spamskydd i kontaktformuläret

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Den öppna routen bränner kundens Resend-kvot och dränker riktiga leads. Offertformulär är huvudkanalen för hantverkare.
- **Hur:** data/dossiers/hard/resend-contact-form/components/api/contact/route.ts och contact-form.tsx: lägg till ett dolt honeypotfält och en tidsfälla (formuläret tidsstämplas och svar under cirka 3 sekunder avvisas). Om formuläret avvisas ska det se ut som ett lyckat svar men inget skickas. Kapa ämnet till 150 tecken. Uppdatera instructions.md och Verification. Behåll fälten name, email och message. Det ändrade innehållet kräver nytt prov i H14 åtgärd 6 och ny bevispost enligt H14 åtgärd 1; bumpa inte lastVerified här.
- **Risk:** Ändrar en verbatim-route. Både demoläget och 503-vägen ska finnas kvar.

### 2. Instruktion för Swish och Klarna i Stripe-dossiern

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Svenska beställningar säger ofta 'Swish', men dossiern ger bara kortflödet utan att förklara något.
- **Hur:** Bekräfta via Context7/Stripe hur Checkout utan payment_method_types väljer betalsätt. Lägg sedan till ett steg i stripe-checkout/manifest.json providerSetup och i summarySv: 'Aktivera Swish/Klarna under Betalmetoder i Stripe'. Ingen kodändring om antagandet håller.
- **Risk:** Bara text. Ändringen kräver ändå nytt prov i H14 åtgärd 6 och ny bevispost enligt H14 åtgärd 1; bumpa inte lastVerified här.

### 3. Smalna av vägen till Resend (slutför B2-T1)

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Generiska ord ger ett planerat Resend-formulär och demoytor
- **Hur:** capability-inference.ts:369: ta bort nakna form|formulär och behåll kontakt-, offert- och förfrågningsformulär. audit-handoff.ts:597: kräv att sajten har ett faktiskt formulär med fält. Mät effekten med loggraden '[orchestrate] capability_intent'.

## Fynd och bevis

### Kontaktformulärets route saknar spamskydd, och #1941 gör att den väljs oftare

- **Allvar:** medel, inte motgranskat. **Typ:** säkerhet.
- **Bevis:** data/dossiers/hard/resend-contact-form/components/api/contact/route.ts:38-114: öppen POST utan honeypot, rate limit, tidsfälla eller captcha. Ämnet kommer fritt från besökaren (rad 54), och varje giltigt anrop skickar mejl med kundens egen Resend-nyckel (rad 97-106). capability-inference.ts:373 (#1941) väljer nu dossiern även för offert- och förfrågningsformulär.
- **Scenario:** En bot postar tusentals förfrågningar. Kundens inkorg fylls och Resend-kvoten tar slut, så riktiga offertförfrågningar studsar (send-failed 502) och affärer går förlorade.

### Önskemål om Swish eller Klarna går till Stripe Checkout, men dossiern säger inget om hur de betalsätten aktiveras

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** capability-inference.ts:297-306 och follow-up-capability-vocabulary.ts:178-189: 'swish' och 'klarna' sätter payments → stripe-checkout. route.ts:66-69 anger inga payment_method_types. stripe-checkout/instructions.md och providerSetup nämner varken Swish eller Klarna (grep). Antagande, inte verifierat mot Stripes dokumentation: utan payment_method_types styrs betalsätten från Stripe Dashboard.
- **Scenario:** Kunden ber om 'betala med Swish' och får ett kortflöde. Swish dyker bara upp om kunden på egen hand råkar aktivera det i Stripe.

### Nakna 'form/formulär' och audit-ordet 'kontakt' väljer Resend-dossiern (B2-T1 är fortfarande öppen)

- **Allvar:** medel, inte motgranskat. **Typ:** bugg.
- **Bevis:** capability-inference.ts:369 matchar form|formulär, vilket via capability-dossier-bridge.ts:29 blir contact-form. audit-handoff.ts:597 lägger till contact-form när texten innehåller 'kontakt', 'contact', 'formulär' eller 'form'. Korrigeringen beskrivs i docs/plans/active/2026-12-03-sajtmaskin-lyft/00-arbetslista.md:110-131 men är inte genomförd.
- **Scenario:** Fallbackvägen utan grundad intent, eller sajtanalys av en vanlig företagssajt, ger contact-form. Byggblock visar då 'Planerad' Resend, och sidan får ett demoformulär (se fyndet om demoformulär).
