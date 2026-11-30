# Granska fler addenda

Påminnelse, inte ett initiativ. Ägare: Jakob. Skriven 2026-11-30.

## Vad ett addendum är

Ett addendum är **utdrag ur en hel mall**, inte hela mallen och inte
shadcn-komponenter. För varje mall som en scaffold-variant citerar i
`sourceTemplateIds` sparar `config/variant-template-addenda.json` högst tre
kodutdrag om sammanlagt högst 9 000 tecken, bundna till mallens ZIP via SHA-256.
I praktiken är det nästan alltid startsidan (`app/page.tsx`), en komponent och
`app/globals.css`. Utdragen är exakt den text modellen får i blocket
`## Variant Template Inspiration`, tillsammans med mallens stillbild.

Hela mallen används bara när kunden själv väljer en mall under Templates; då
importeras ZIP:en ordagrant och inget addendum är inblandat. Fristående block
och komponenter från shadcn kommer en annan väg, `## UI Recipes`. Kontrakt:
[`docs/architecture/templates.md`](../../architecture/templates.md) § 9.

## Varför fler ska granskas

Av 64 addenda är 11 `reviewed`, 46 `generated` och 7 `disabled`. Runtime
behandlar `generated` och `reviewed` lika, så skillnaden är bara kvalitet: ett
maskinutdraget addendum kan vara fel sorts fil, generiskt eller bära mallens
varumärke.

- De tre mallar som oftast nådde prompten i produktion (31 augusti–30 november
  2026, 38 av 78 variantreferenser) är alla `reviewed`: `tnZGzubtsTc`,
  `iBPsMqPGRTZ` och `XOMN4texeRO`. De citeras av de varianter som oftast blev
  publicerade sajter (`warm-editorial`, `warm-local`, `evening-venue`,
  `futuristic-investment-landing`). Det är en samvariation i ett litet urval,
  inte ett bevis för orsak.
- De två därefter mest använda är fortfarande `generated`: `Vt3PtqfiHkh`
  (`corporate-grid`, `fresh-mint`) och `zdiN8dHwaaT` (`bold-startup`).
- Tre `generated`-poster har ett utdrag ur `components/ui/`, alltså en
  standardkomponent som inte säger något om mallens formspråk: `lt2xTPgmFNB`,
  `VEoDcF84vxz` och `ZZFpa3jFqnO`.

## Ordning

1. `Vt3PtqfiHkh` och `zdiN8dHwaaT`.
2. De tre med `components/ui/`-utdrag: byt utdraget mot en sektion som bär
   formspråket, eller sätt posten till `disabled` om mallen inte duger.
3. Därefter de varianter som faktiskt väljs. `base-nextjs/starter-neutral` har
   alla kandidater avstängda och får därför ingen mallinspiration alls;
   `projekt-bas-app` saknar `sourceTemplateIds`.

## Så granskas en post

Backoffice-vyn **Mallar (v0): kurera Blob-arkiv** visar arkivets struktur och
sökvägar. Redigera sedan posten i `config/variant-template-addenda.json`: välj
utdrag som visar sektionsordning och formspråk, ta bort mallens varumärke, sätt
`reviewStatus` till `reviewed` och skriv i `reviewNotes` vad varianten ska ta
efter och vad den inte får kopiera. Generatorn bevarar en `reviewed`-post så
länge ZIP:ens SHA är oförändrad. Kontroll: `npm run templates:addenda:check` och
`npm run scaffolds:validate`.

Återaktivera inte en `disabled`-post för att fylla ett hål, och kör inte om hela
registret med `--refresh-reviewed`.

Klart när posterna i steg 1 och 2 är `reviewed` eller `disabled`. Väv då in en
rad i [`../avklarat/README.md`](../avklarat/README.md) och radera den här filen.
