# H17: Admin visar konton och nedladdningar

Del av [masterplanen](../00-master-plan.md). Beställd av ägaren 2026-12-06
(beslut S1). Inget underlag från granskningen; agenten kartlägger koden först.

| | |
|---|---|
| Våg | 2 |
| Insats | S |
| Påverkan (1-5) | 3 |
| Gäller | `/admin` (Översikt eller Statistik) |
| Ägarbeslut | Beställt. En ny tabell eller kolumn kräver ett eget DB-uppdrag; använd i första hand data som redan lagras. |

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
  telemetritabell. Krävs en ny tabell eller kolumn skrivs migrationen men
  appliceras inte, och PR:n säger det tydligt.

## Risk

- Nedladdning får aldrig blockeras eller fördröjas av loggningen (beslut E3:
  kunden får alltid ladda ner).
- Inga personuppgifter utöver det som redan visas i admin.
