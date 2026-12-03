# Genomförande av Fables fyra granskningar

Migrations- och ändringsdokument för grenen `fable/rapporter-genomforande-2026-12-03`,
skapad från [preview på cf7206fee](https://github.com/Jakeminator123/sajtmaskin/commit/cf7206fee).
[Arbetslistan](01-fable-register-paket-och-lagen.md) beskriver målbilden och
acceptansproven. Det här dokumentet beskriver vad som faktiskt ändrades, vilka
beslut som fattades och vad som återstår.

Status: **pågår**. Avsnitten fylls på i takt med att respektive del landar.

## Beslut

| Fråga | Beslut |
|---|---|
| Marknadskälla | `@shadcnblocks` (Pro-nyckeln finns i alla Vercel-miljöer) är huvudkälla för marknadssektioner, `@tailark-oss` är gratisreserv och `@sajtmaskin` är den verifierade installationen. |
| Byggmodellens registeråtkomst | Urvalet förblir deterministiskt. Receptbudgeten är ett verktygsanrop med upp till två separata källäsningar, en per valt recept. |
| Sajtagentens verktyg | `propose_components` är ett åtgärdsblock, inte ett MCP-verktyg. Att visa eller avvisa ett förslag ger noll ändrade projektfiler och noll nya sajtversioner. |
| Diagramstack | Recharts, som redan ligger i paketbasen och bakom shadcn-primitiven `chart`. |
| Kundtolkning | Den grundade modelltolkningen äger bortval. En entydig ordträff i kundens egen text får lägga till en funktion som tolkningen missade. |
| Lägesord | Design och Integrationer för bygglägen. Planerad, Demo och Live för blockstatus. |

## Ändringar per rapport

Fylls på.

## Borttaget

Fylls på.

## Återstår

Fylls på.
