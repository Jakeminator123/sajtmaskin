import { createInitialVersion } from "@/app/demo/_lib/mock-data";
import { guideOrder, initialGuide } from "@/app/demo/_lib/rosa-guide";
import { prepareGuidedChoices } from "@/lib/builder/guided-build-choices";
import { SourceLink } from "./source-link";

const bookingPrompt = "En textsida utan bilder eller galleri. Besökaren ska boka en tid.";

/** Shared by the technical canvas, Backoffice and the standalone atlas export. */
export function CustomerGuideEvidence() {
  const example = createInitialVersion(bookingPrompt, "auto", 0);
  const choices = prepareGuidedChoices(guideOrder(bookingPrompt, initialGuide(example, "app")));
  return (
    <section className="sf-policy" aria-label="Kundens tre val och versionskontrollen">
      <h4>Från kundens tre val till versionskontroll</h4>
      <p>
        Välj <strong>Bygg steg för steg</strong> på demostarten, i exempelbyggets paus eller
        på den färdiga exempelsajten. När du öppnar guiden från pausen följer din idé med.
        <strong> Tillbaka till demon</strong> tar dig till samma paus.
      </p>
      <ol>
        <li>
          <strong>Sidstruktur.</strong> Valet App eller Hemsida från demostarten följer med.
          För en hemsida kan kunden prova en sammanhängande sida eller tre sidor med meny.
        </li>
        <li>
          <strong>Besökarfunktion.</strong> Kunden väljer startknappens mål och kan lägga till
          fler funktioner. Ett galleri och ett kontaktformulär kan provas på samma skiss.
          I byggordern finns alla funktions-id:n och ett eget fält för huvudknappens mål.
          Både briefen och kodmodellen får instruktionen om vart knappen ska leda.
        </li>
        <li>
          <strong>Utseende.</strong> Öppningen kan bestå av enbart text. Väljer kunden bild eller
          video går mediet att flytta före eller efter rubriken. När huvudmotivet lämnas öppet
          visar skissen en exempelbild och byggaren får välja kundsajtens motiv.
        </li>
      </ol>
      <p>
        I preview kan en inloggad administratör ställa en egen fråga till Alina vid varje stopp.
        Agenten ser ursprungsidén, vad som är markerat i skissen, stegets alternativ och kundens låsta önskemål.
        Rådet visar vad valet innebär för besökaren. Kunden kan fråga igen eller prova valet i
        skissen. <SourceLink path="src/app/api/demo/alina/advice/route.ts" />
      </p>
      <p>
        Skissen visar valen direkt. I sista steget samlar <strong>Din beställning</strong>
        {" "}idén, projekttypen, sidstrukturen, funktionerna och hur öppningen ska se ut.
        Vid formulär och bokning ser kunden även vilken anslutning som behövs.
        En egen film kan flyttas i skissen medan den laddas upp. När filmen är klar skickar
        <strong> Bygg kundsajten</strong> de bekräftade valen till Sajtmaskins byggmotor.
        Motorn genererar och sparar kundprojektets filer.
      </p>
      <details>
        <summary>Vilken byggorder får en app för tidsbokning?</summary>
        <p>På demostarten valdes App. Beställningen lyder ”{bookingPrompt}”</p>
        <p>Här räknar guiden fram valen före byggstart. I versionshistoriken finns kvittot från ett genomfört bygge.</p>
        <pre aria-label="Exempel på byggval för tidsbokning">{JSON.stringify(choices, null, 2)}</pre>
      </details>
      <p>
        Öppna projektets versionshistorik och välj diagnostik för en version. Under{" "}
        <strong>Ditt heroval</strong> visas beställningen och kontrollen på dator och mobil.
        Webbläsaren mäter vad som hamnade över eller under rubriken och om den valda filmen
        går att spela. En överhoppad kontroll visas som <strong>Kan ej verifieras</strong>.
        Med <strong>Tillämpa mitt heroval</strong> på den senaste versionen kan kunden begära
        en rättning med samma fil och placering.
      </p>
      <p>
        I kundprovet med Kafé Linnea bytte kunden Alinas bildförslag mot en film och drog den
        under rubriken. I den första versionen låg filmen under rubriken på mobilen och bredvid
        den på datorn. I version 3 bekräftade byggarens webbläsare att rätt fil syntes och
        gick att spela under rubriken på både dator och mobil.
        I provet med Ateljé Ljunndal öppnade och stängde besökaren vasbilden Havre
        i den byggda kundsajtens galleri.
        {" "}<SourceLink path="docs/plans/active/2026-11-30-initgenerering/prov/rosa-guiden.md" />
      </p>
      <p>
        <a
          data-customer-guide-link=""
          href="/demo/builder?guide=rosa"
          target="_blank"
          rel="noreferrer"
        >
          Öppna den rosa guiden i demobyggaren
        </a>{" "}
        <code>/demo/builder?guide=rosa</code>
      </p>
      <p>
        <SourceLink path="src/app/demo/_lib/rosa-guide.ts" /> ·{" "}
        <SourceLink path="src/lib/gen/verify/hero-media-check.ts" />
      </p>
      <p>
        Versionsdiagnostiken kontrollerar åtkomst för din användare eller kundsession och att
        versionen tillhör den valda chatten i projektet. <SourceLink path="src/lib/tenant.ts" />
      </p>
    </section>
  );
}
