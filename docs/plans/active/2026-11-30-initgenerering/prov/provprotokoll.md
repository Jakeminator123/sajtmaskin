# Sex manuella initbyggen på preview

Följ en ny kundbeställning från första versionen till synligt resultat. [Inlästa körresultat](./resultat.md) · [Historiskt stickprov från preview](./byggmodell-och-logg.md).

Varje rad avser ett nytt testprojekt. Första paret använder identisk kundbeställning för att jämföra ett automatiskt och ett manuellt scaffoldval. De övriga fyra är olika sajttyper. Nästa bygge startar efter föregående bygges avslut och bedömning. Varje markering om läge, mall eller leverantör är en hypotes tills körningen ger ett kvitto.

## 01-mira-auto

Fritext, ordinarie modellprofil, scaffold Auto.

> Bygg en svensk portfolio för fotografen Mira Sand. Hon arbetar med kustlandskap och analoga porträtt. Startsidan ska öppna med ett stort fotografi och en kort rubrik. Visa tre namngivna projekt i ett bildgalleri. Besökaren ska kunna öppna ett projekt och hitta kontaktuppgifter via menyn. Använd varmvit bakgrund, kolsvart text och roströd accent. Skriv inga påhittade priser, omdömen eller kundsiffror.

Testa följande.

- Öppna ett av tre projekt
- Nå kontaktuppgifterna från mobilmenyn
- Kontrollera beställd palett och att kundsiffror saknas

## 02-mira-manuell

Nytt projekt med identisk prompt. Välj manuellt samma scaffold som 01 om den ger ett meningsfullt lägespar. Logga läget; byt inte prompt för att tvinga fram ett resultat.

> Bygg en svensk portfolio för fotografen Mira Sand. Hon arbetar med kustlandskap och analoga porträtt. Startsidan ska öppna med ett stort fotografi och en kort rubrik. Visa tre namngivna projekt i ett bildgalleri. Besökaren ska kunna öppna ett projekt och hitta kontaktuppgifter via menyn. Använd varmvit bakgrund, kolsvart text och roströd accent. Skriv inga påhittade priser, omdömen eller kundsiffror.

Testa följande.

- Öppna samma typ av projekt och mobilmenyn
- Jämför hero och sidstruktur under samma brief
- Ange övriga val som skiljer projekten åt

## 03-runa

Välj Landing Page i byggvalet om det finns. Begär bold-startup via prompten. Registrera vilken referens som vinner och om den motstridiga siffersektionen dyker upp.

> Bygg en svensk landningssida för Runa Signal, en tjänst för små körer att planera repetitioner. Välj stilvariant bold-startup. Använd varmvit bakgrund, plommonfärgade rubriker och fotografier från repetitionsrum. Visa tre funktioner, en veckovy och en knapp ”Se veckovyn” som fungerar. Utelämna siffersektioner, kundloggor och påståenden om användarantal.

Testa följande.

- Knappen når veckovyn
- Ingen påhittad statistik
- Bild och rubriker fungerar vid 390 px

## 04-tallkorn

Prova det ordinarie valet Scaffold av. Registrera resulterande teknisk bas, variant och inspirationsstatus.

> Skapa en liten svensk webbplats åt Tallkorn, ett kvartersbageri. Visa veckans fyra bröd med pris, öppettider tisdag–lördag 07–15 och adressen Provgränd 4. Använd benvit bakgrund och mörkgröna rubriker. Låt en tydlig menyknapp hoppa till bröden på samma sida. Undvik omdömen och påhittade siffror.

Testa följande.

- Menyknappen leder till bröden
- Fyra priser och rätt öppettider
- Mobilmenyn går att stänga

## 05-omlopp

Välj Dashboard om byggvalsmenyn erbjuder det. Samma modellprofil. Observera shadcn-importer och fungerande interaktion.

> Bygg en svensk orderöversikt för Omloppsverkstan med sex fiktiva reparationer i tre statuslägen. Jag vill kunna filtrera på status, öppna en rad och gå tillbaka. På mobil ska jag se ordernamn och status utan att sidans bredd dras ut. Använd ljus bakgrund med tydliga kontraster. Använd lokala exempeldata.

Testa följande.

- Filtret ändrar vilka rader som visas
- Öppna order och återgå
- Ingen horisontell sidscroll vid 390 px

## 06-strandlinjen

Pröva den synliga OpenClaw-vägen med samma beställning om den är tillgänglig som text och kräver ett godkänt byggbeslut. Annars normal fritext med dokumenterad ingång. Skapa en enda initversion.

> Skapa en svensk sajt för Strandlinjens ateljé. Visa tre keramikverk i ett galleri som går att öppna och stänga, en kort berättelse om ateljén och ett kontaktformulär. Använd sandfärg och havsblått. Bekräfta inte att meddelanden har skickats om det ännu saknas en riktig formulärtjänst.

Testa följande.

- Galleri öppnas och stängs
- Formulärets gränssnitt och F2/F3-status dokumenteras
- Följ genomförd agentåtgärd eller kvitto på den vanliga ingången

## Bedömning per version

Fäst deployment-SHA, start och slut i UTC, projekt/chatt/versions-id och filrevision. Registrera efterfrågad och faktiskt använd modell, brief, scaffoldvalets metod och läge, variant, mall-id, status för bild/text/utdrag efter budget, antal filer och verifieringsstatus. Ange om OpenClaw observerades före eller efter byggordern och vilket bevis som finns. Redovisa install- eller modellproblem där de uppstod. Formulär provas genom lokal validering, inga externa meddelanden behöver skickas.

Granska samma första vy på dator (1280 px) och mobil (390 px). Efter en fri visuell bedömning kontrollera överensstämmelse med brief, visuell hierarki, läsbarhet, mobil layout och huvudinteraktion. Ge 0–2 per område och en konkret motivering. En saknad vy eller otillgänglig interaktion får ”ej bedömd” med orsak. Skilj uppmätta fel från smak. Sex byggen ger fallstudier, en enskild skillnad mellan två slutbilder räcker inte för ett orsakspåstående.

När briefen anger ett motiv, beskriv vad som syns på skärmbilden och jämför med det beställda motivet och bildens alt-text. Anteckna bildkällan från kundversionens filer och ange om kunden tillhandahöll bilden. För en beställd huvudknapp, klicka på den och dokumentera vilken vy besökaren når och vilket besked en provhandling ger. En demotid, en sparad bokning och en bekräftelse från bokningstjänsten är olika utfall.
