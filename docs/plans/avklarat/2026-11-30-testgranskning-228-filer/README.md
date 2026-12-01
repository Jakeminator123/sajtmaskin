# Sajtmaskins granskning av 228 testfiler

Den 30 november 2026 granskades 228 nya testfiler i Sajtmaskin. Underlaget sparas här för att den som senare vill flytta eller ta bort ett test ska kunna se vilket beteende det skyddar, varför beslutet togs och vilka ersättningsprov som behövs. Rapporterna visar läget före städningen på [den granskade revisionen](https://github.com/Jakeminator123/sajtmaskin/tree/dc6aa89bea0d5bda100568a48c2454435abdd765).

| Fil | Användning |
| --- | --- |
| [Granskning av 228 testfiler.html](Granskning%20av%20228%20testfiler.html) | Öppna lokalt i en webbläsare för att läsa översikten och besluten per testfil. |
| [Testbeslut 228 filer.csv](Testbeslut%20228%20filer.csv) | En rad per testfil med bedömning, skäl och villkor. CSV-filen använder semikolon som avgränsare. |

## Vad som hände efter granskningen

215 filer fick bedömningen **Behåll**. Sju testsviter flyttades till befintliga filer. De 79 berörda testfallen passerade både före och efter flytten. Det gamla bygglabbets test och dess tre komponenter togs sedan bort tillsammans. [Testflyttarna i PR #1859](https://github.com/Jakeminator123/sajtmaskin/pull/1859) · [Bygglabbet i PR #1860](https://github.com/Jakeminator123/sajtmaskin/pull/1860)

Filtrera CSV-kolumnen **Bedömning** på **Ersätt först** för att hitta de fem återstående kandidaterna. Fyra behöver ersättningsprov mot PostgreSQL. Den femte gäller webbläsarens bakåt- och framåtnavigering med aktiva filter.
