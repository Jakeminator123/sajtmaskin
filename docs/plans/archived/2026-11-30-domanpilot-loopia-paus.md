> Status: Archived
> Not current architecture.
> Do not use as runtime guidance.
> Replaced by: [Driftguide för domänpiloten](../../runbooks/domanpilot.md)

# Paus för köp av .se-domäner via Loopia

Pausad på Jakobs begäran den 30 november 2026. Domänpiloten är mergad till `preview` i [PR #1857](https://github.com/Jakeminator123/sajtmaskin/pull/1857), commit `dc6aa89bea0d5bda100568a48c2454435abdd765`. Köpflaggan var avstängd vid pausen. Inget verkligt domänköp har gjorts i piloten.

## Verifierat vid pausen

- Loopia-migrationen finns i DEV och PROD. Även faktureringsregeln för kostnadsfribyggen är avstämd. Båda databaskontrollerna gick igenom i [CI-körningen](https://github.com/Jakeminator123/sajtmaskin/actions/runs/46410522294/attempts/2).

## När Jakob vill återuppta piloten

1. Jakob bekräftar med Loopia att återförsäljaravtalet tillåter kundkonton med `LOOPIADNS`. Hämta avtalsreferens, giltighetstid och avtalad kostnad för registrering och förnyelse av .se inklusive DNS och moms. Det ger underlaget till `LOOPIA_SE_RESELLER_TARIFF`.
2. Lägg API-användare och lösenord i Vercels hemligheter för grenen `preview` som `LOOPIA_API_USER` och `LOOPIA_API_PASSWORD`. Kontrollera krypteringsnyckel, `CRON_SECRET` och att Stripe levererar live-webhooks till pilotmiljön.
3. Kom överens med Jakob om ett publicerat testprojekt, innehavare, exakt ledig .se-domän och högsta totalpris. Efter godkänt köp, följ samma order genom Stripe, Loopia och Vercel tills DNS och HTTPS fungerar. I preview behöver orderavstämningen köras manuellt. Köp och DNS-skrivningar har varsin flagga.

[Driftguide med flaggor, rättigheter och orderavstämning](https://github.com/Jakeminator123/sajtmaskin/blob/preview/docs/runbooks/domanpilot.md)
