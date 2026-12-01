# Granska fler addenda

Ägare Jakob. De fem prioriterade posterna är granskade lokalt den 1 december 2026. Integrering återstår.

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

Efter granskningen är 16 av 64 addenda `reviewed`, 41 `generated` och 7
`disabled`. Runtime behandlar `generated` och `reviewed` lika. Granskningen
styr vilka utdrag som skickas till modellen.

- De tre mallar som oftast nådde prompten i produktion (31 augusti–30 november
  2026, 38 av 78 variantreferenser) är alla `reviewed`: `tnZGzubtsTc`,
  `iBPsMqPGRTZ` och `XOMN4texeRO`. De citeras av de varianter som oftast blev
  publicerade sajter (`warm-editorial`, `warm-local`, `evening-venue`,
  `futuristic-investment-landing`). Det är en samvariation i ett litet urval,
  inte ett bevis för orsak.
## Granskade utdrag

Alla fem ZIP-arkiv verifierades mot manifestets SHA-256. De kortare utdragen
behåller sidornas komposition och rensar exempelvarumärken, påståenden och
onödiga standardkomponenter.

| Mall | Kvar i promptutdraget |
|---|---|
| `Vt3PtqfiHkh` | Hero i lager, grupperade CTA:er och navigationens scrollbeteende |
| `zdiN8dHwaaT` | Hero med stor rubrik och ett responsivt funktionsrutnät |
| `lt2xTPgmFNB` | Redaktionell ingress och tre kolumner med innehåll |
| `VEoDcF84vxz` | Centrerad, genomskinlig inloggningsyta med fältgrupper |
| `ZZFpa3jFqnO` | Arbetsyta med verktygsrad, tidsfilter och responsivt rutnät |

## Lokalt A/B-prov

Två svenska webbbriefar byggde den slutliga systemprompten med den ordinarie
orkestreringen. Byggvalen låste `corporate-grid` respektive `bold-startup`,
som valde `Vt3PtqfiHkh` respektive `zdiN8dHwaaT`. Båda addendautdragen nådde
prompten. Samma inspelade publika registrysvar återspelades för varje läge.

| Promptutrymme per brief | Före #1869 | #1869 | Med budgeträttning och granskade addenda |
|---|---:|---:|---:|
| 60 000 token, företag / startup | 3 / 3 | 3 / 5 | 3 / 5 |
| 13 200 token, företag / startup | 3 / 3 | 0 / 0 | 2 / 4 |

Tabellen räknar recept som nådde prompten. Budgeträttningen ensam behöll
1 / 3 recept vid 13 200 token med de gamla addenda. Kundkravet och den egna
sidsektionen fanns med i samtliga fall. Provet körde promptbygget lokalt och
gjorde inga modellanrop eller sajtrenderingar.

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

När ändringarna är integrerade flyttas slutsatsen till
[`../avklarat/README.md`](../avklarat/README.md). `base-nextjs/starter-neutral`
har fortfarande alla kandidater avstängda. `projekt-bas-app` saknar
`sourceTemplateIds`.
