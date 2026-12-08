# H17: Admin visar konton och nedladdningar

Del av [masterplanen](../00-master-plan.md). Beställd av ägaren 2026-12-06
(beslut S1). Inget underlag från granskningen; agenten kartlägger koden först.

| | |
|---|---|
| Våg | 2 |
| Insats | S |
| Påverkan (1-5) | 3 |
| Gäller | `/admin` (Översikt eller Statistik) |
| Ägarbeslut | Beställt. Ny lagring blir en egen ny tabell, och apply kräver ett eget DB-uppdrag; använd i första hand data som redan lagras. Lägger PR:n till en migration krävs riktad review och registrerat ägarbeslut på PR:en före merge (`pr-merge.mdc` punkt 3). |

## Läge efter våg 3 (2026-12-06)

**PR:** #1961, mergad till `preview` (`69622a374`). S1 har en rad i `docs/decisions/README.md`. Produktionen fick ändringen i promoten #1995 (2026-12-07).

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Kartlägg vad som redan lagras | Byggd | Kampanjkonton märks med `users.provider` (`kostnadsfri`, `kostnadsfri_claimed`). ZIP och GitHub-export loggades inte förut. |
| 2. Konton | Byggd | `/admin` (Översikt) visar konton totalt och nya senaste dygnet, 7 och 30 dagarna, uppdelat på ursprung. |
| 3. Nedladdningar | Byggd | Lyckade nedladdningar loggas i den befintliga `page_views` efter svaret. Ingen ny tabell och ingen migration. |

**Uppföljning ur granskningarna:** inga kvarstående fynd. Mätningen av ZIP och GitHub börjar när koden når respektive miljö, i produktion sedan promoten #1995 (2026-12-07). Admins egna testnedladdningar räknas med, och ett sparat kampanjkonto räknas både som kampanjkonto och som kundens eget konto (båda står i UI:t).

## Mål

Ägaren ska i `/admin` se hur många konton som finns, hur många som är nya, hur
de kom till och hur många som laddar ner sin sajt. Det är underlaget för att
bedöma om gratisytorna leder till betalande kunder.

## Klart när

- `/admin` visar antal konton totalt och nya konton per dygn, 7 dagar och 30 dagar.
- Nya konton är uppdelade på frivilligt registrerade och konton skapade av
  Kostnadsfri-flödet (kampanjkonton, sparade och osparade).
- `/admin` visar antal nedladdningar och antal unika konton som laddat ner,
  för samma perioder.
- Talen kommer från en serverfråga med adminkontroll, inte från klienten.
- S1 har en rad i `docs/decisions/README.md` i samma PR som koden.

## Åtgärder

### 1. Kartlägg vad som redan lagras

- Hur ett konto märks som kampanjkonto (ägarbeslutet 2026-10-17 om
  Kostnadsfri) och när det räknas som sparat.
- Om nedladdning (`src/app/api/download/route.ts`, ZIP och GitHub-export)
  redan loggas någonstans som går att räkna.

### 2. Konton

- En serverfråga som räknar konton totalt och per period, grupperat på ursprung.
- Visa talen på den befintliga adminsidan; ingen ny sida om det går att undvika.

### 3. Nedladdningar

- Finns en händelselogg: räkna ur den.
- Finns ingen: logga nedladdningen i en befintlig händelse- eller
  telemetritabell. Krävs ny lagring: använd en egen ny tabell, inte en ny
  kolumn i en befintlig tabell (preview delar DEV-databasen, och en
  oapplicerad kolumn i schemat bryter befintliga läsningar av tabellen).
  Migrationen skrivs men appliceras inte. Koden ska tåla att tabellen saknas
  (42P01): loggningen är fail-open och `/admin` visar "ej mätt" i stället för
  att fela. PR:n säger tydligt att DB-apply är en separat ägaruppgift och att
  nedladdningstalen saknas tills dess.

## Risk

- Nedladdning får aldrig blockeras eller fördröjas av loggningen (beslut E3:
  kunden får alltid ladda ner).
- Inga personuppgifter utöver det som redan visas i admin.
