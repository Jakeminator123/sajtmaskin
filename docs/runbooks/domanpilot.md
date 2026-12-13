# Domänpilot för .se

Kunden registreras som innehavare. Sajtmaskin står som faktura- och teknisk kontakt hos Loopia och publicerar kundens sajt på Vercel. Stripe Checkout avser ett år. Förnyelser hanteras av återförsäljaren med kunden, som får ett aktuellt förnyelsepris före köpet. Automatisk förnyelsedebitering ingår inte i piloten.

## Läge 2026-12-13

- I Vercels Production finns Loopias API-uppgifter, och `SAJTMASKIN_DOMAIN_PURCHASE` och `SAJTMASKIN_CUSTOMER_DOMAIN_WRITES` är på ([ägarbeslut 2026-12-12](../decisions/README.md)). Sökning på .se och .nu besvaras av Loopia.
- `LOOPIA_SE_RESELLER_TARIFF` saknas, så inget går att köpa. Priset kommer från återförsäljaravtalet och får inte uppskattas.
- När tariffen läggs in och produktionen deployas om öppnas köp av .se direkt för alla inloggade kunder utom kampanjkonton. Koden har ingen lista över vem som får köpa, så ett slutet provköp i produktion går inte: köpflaggan måste vara på, och försäljningen är öppen för alla under provet. Gör ägarens provköp direkt efter deployen. Ska försäljningen stängas efter provet, vänta tills ordern har skickats till Loopia; stängs flaggan mellan betalning och beställning återbetalas köpet.
- Inget köp och ingen koppling är provad i produktion. Preview har Stripes testnycklar, och köp kräver livekontot, så provköpet görs i produktion.
- Migrationen `add-loopia-domain-orders.sql` finns i DEV och PROD, och den schemalagda schemakontrollen 2026-12-13 visade identiska scheman.

## För att öppna försäljning

Gå först igenom kraven under «Domänköp» i [MVP-säkerhetsplanen](../plans/active/2026-09-09-mvp-sakerhet/00-master-plan.md), bland annat avstämning av pengar och återhämtning efter krasch. De är inte omprövade mot koden.

1. Bekräfta med Loopia att återförsäljaravtalet ger rätt att skapa kundkonton med `LOOPIADNS`. Bekräfta pris för alla lediga .se-namn, DNS-paketet, moms och fakturering. Säkerställ en bemannad rutin för förnyelsebesked och ägarens begäran om flyttkod.
2. Lägg in `LOOPIA_API_USER` och `LOOPIA_API_PASSWORD`. Äldre lokala env-filer kan ha samma två värden som `LOOPIA_USER` och `LOOPIA_API`; de läses bara när det dokumenterade paret saknas. Ett `$` i lösenordet skrivs `\$` i `.env.local`, annars läser Next.js det som en variabel och Loopia nekar inloggningen; i Vercel skrivs värdet som det är. Kryssa i API-användarens metoder i Loopias kundzon: `domainIsFree` för sökning, `createNewAccount`, `getOrderStatus` och `getDomain` för köp, samt `getSubdomains`, `addSubdomain`, `getZoneRecords` och `addZoneRecord` för DNS. Kortet Domänköp under Priser i admin visar per miljö vad som saknas och kan prova inloggningen utan att beställa något. Sätt `LOOPIA_SE_RESELLER_TARIFF` till JSON med avtalsreferens i `agreement`, sista giltighetsdag i `validThrough` (ÅÅÅÅ-MM-DD), och de avtalade slutkostnaderna i hela öre i `registrationOre` och `renewalOre`. Sajtmaskins adminpåslag läggs på båda beloppen. Ett utgånget avtal stänger nya köp.
3. Verkställ migrationen `add-loopia-domain-orders.sql` genom ordinarie DB-flöde. Konfigurera `ENV_VAR_ENCRYPTION_KEY`, `CRON_SECRET`, livekontots `STRIPE_SECRET_KEY` och `STRIPE_WEBHOOK_SECRET`. Kontrollera leverans av `checkout.session.completed` och `checkout.session.expired`. Innehavaruppgifterna krypteras, lämnas direkt till Loopia och rensas ur ordern när beställningen har skickats till Loopia, när Stripe bekräftar att en utlämnad betalningslänk förfallit obetald eller vid återbetalningsbeslut. En reservation utan utlämnad länk löper ut lokalt. En kund som lämnar Stripe utan att betala kan fortsätta på samma betalningssida. Med ändrade uppgifter ber Sajtmaskin Stripe stänga den förra sidan och ersätter ordern först när Stripe bekräftat att den är stängd och obetald. En betalning som redan gått igenom gäller, och en annan kund får bara beskedet att namnet håller på att köpas.
4. Gör ett uttryckligen godkänt pilotköp med `SAJTMASKIN_DOMAIN_PURCHASE` på. Verifiera orderreferens, rätt innehavare, slutligt pris och förnyelsevillkor. Testa DNS och HTTPS på en kontrollerad domän enligt den separata grinden `SAJTMASKIN_CUSTOMER_DOMAIN_WRITES`. Drift kräver att båda flödena demonstrerats.
5. Vid säljstopp, stäng köpflaggan och behåll tariffen och nödvändiga driftuppgifter tills betalda order och återbetalningar är avstämda. Kontrollera regelbundet öppna order. `awaiting_registrar_review` betyder att Loopia kan ha tagit emot beställningen utan att Sajtmaskin fick referensen. Matcha domän, kund och tid med Loopia och återställ den bekräftade referensen i samma order via `saveRegistrarReference`. En andra beställning kan annars belasta återförsäljaren. Kontrollera refund-ID i Stripe vid en varaktigt väntande eller nekad återbetalning.

## Avstämning i preview

Vercel kör schemalagda jobb på produktionsdeploymenter. Köp i preview kräver att miljön har Stripes livenycklar, vilket den inte har i dag. Ett godkänt pilotprov där behöver dessutom anropa `GET /api/domains/orders/reconcile` med miljöns `CRON_SECRET` som bearer-token. Upprepa efter orderns nästa avstämning och följ ordern till kvitterad registrering, DNS och HTTPS eller ett dokumenterat slutbesked. Använd testets isolerade databas och avsedda leverantörskonton. [Vercels cron-dokumentation](https://vercel.com/docs/cron-jobs/manage-cron-jobs)

## Kundens befintliga DNS

Anslutningen hämtar aktuella poster från sajtens Vercel-projekt. Automatiska Loopia-skrivningar kräver en bekräftad order för rätt kund, projekt och zon. Motstridiga poster behöver kontrolleras av kunden. För övriga leverantörer går det att kopiera de exakta posterna.

Domain Connect erbjuder ett godkännande hos DNS-leverantören när Vercel anger en A-post för huvuddomänen och en CNAME för www. Publicera först [Sajtmaskins mall](../../config/domain-connect/sajtmaskin.se.website.json) hos de leverantörer som ska stödjas och den matchande publika RSA-nyckeln på `_dcpubkeyv1.domainconnect.sajtmaskin.se` enligt standardens TXT-format. Konfigurera `DOMAIN_CONNECT_PRIVATE_KEY` och `DOMAIN_CONNECT_TRUSTED_ORIGINS` för leverantörernas verifierade HTTPS-adresser för discovery, API och samtycke. Kunden får länken först när leverantören bekräftat stöd för mallen. Vid andra postkombinationer visar byggaren samtliga Vercel-instruktioner. DNS, ägarskap och HTTPS verifieras även efter godkännande.

[Loopia API](https://support.loopia.se/wiki/createnewaccount/) · [Domain Connect](https://github.com/Domain-Connect/spec)
