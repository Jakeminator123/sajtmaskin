import { SourceLink } from "./source-link";

/** Shared by the technical canvas, Backoffice and the standalone atlas export. */
export function CustomerGuideEvidence() {
  return (
    <section className="sf-policy" aria-label="Kundens tre val och versionskontrollen">
      <h4>Från kundens tre val till versionskontroll</h4>
      <ol>
        <li>
          <strong>Sidstruktur.</strong> Kunden väljer en sammanhängande sida eller tre sidor med
          meny.
        </li>
        <li>
          <strong>Besökarfunktion.</strong> Kunden väljer vad en besökare ska kunna göra, som att
          bläddra bland bilder, skicka en förfrågan eller boka tid.
        </li>
        <li>
          <strong>Utseende.</strong> Kunden väljer stil, bild eller video och placering före eller
          efter rubriken på startsidan.
        </li>
      </ol>
      <p>
        Skissen visar valen direkt. Med <strong>Bygg kundsajten</strong> lämnar kunden sin
        beställning till den ordinarie byggaren.
      </p>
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
