import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/layout/footer";
import { SiteBackground } from "@/components/layout/site-background";
import { TemplatesBrowser } from "@/components/templates/templates-browser";
import { publicCanonicalPath, publicPageAlternates } from "@/lib/public-canonical-url";
import { DEFAULT_PUBLIC_OG_IMAGE } from "@/lib/seo-landing-pages/metadata";
import { Wand2 } from "lucide-react";

// Search Console (2026-11-22–28): /templates is on page 1 for "hemsidemallar" with 0 clicks.
// Title, description and Open Graph lead with that query. The gallery copy is unchanged.
const title = "Hemsidemallar 2026 – utan prenumeration";
const description =
  "Hemsidemallar 2026 för landningssida, företagssajt, portfolio och e-handel. Anpassa mallen med AI. Credits är engångsköp, ingen prenumeration.";

export const metadata: Metadata = {
  title,
  description,
  alternates: publicPageAlternates("/templates"),
  openGraph: {
    title,
    description,
    url: publicCanonicalPath("/templates"),
    type: "website",
    locale: "sv_SE",
    siteName: "Sajtmaskin",
    images: [DEFAULT_PUBLIC_OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: [DEFAULT_PUBLIC_OG_IMAGE.url],
  },
};

const TEMPLATE_GUIDE = [
  {
    heading: "Utgå från vad sidan ska göra",
    text: "En landningssida passar ett erbjudande med en tydlig knapp. En webbplatsmall passar ett företag med flera tjänster och sidor. Portfolio visar jobb du har gjort, e-handel säljer produkter.",
  },
  {
    heading: "Anpassa med vanliga meningar",
    text: "När du väljer en mall blir den ett eget projekt i byggaren. Där ändrar du texter, färger och sektioner genom att skriva vad du vill ha.",
  },
  {
    heading: "Byt exemplen innan du publicerar",
    text: "Namn, priser och bilder i mallarna är exempel. Ersätt dem med företagets egna uppgifter innan sidan går live.",
  },
] as const;

export default function TemplatesPage() {
  return (
    <>
      <main className="relative bg-background text-foreground min-h-screen">
        {/* Samma lätta, WebGL-fria bakgrund som förstasidan/övriga sidor. */}
        <SiteBackground tint="template" />

        <div className="relative z-10 mx-auto max-w-6xl px-6 py-16">
          {/* Hero */}
          <div className="mb-12 text-center">
            <h1 className="text-foreground mb-4 text-4xl font-semibold tracking-tight">
              Hemsidemallar för småföretag – välj och anpassa med AI
            </h1>
            <p className="text-foreground/80 mx-auto max-w-xl text-lg leading-relaxed">
              Färdiga hemsidemallar för småföretag: landningssidor, webbplatsmallar, portfolio och
              e-handel. Välj en mall och gör den till din egen med AI. Varje mall importeras som ett
              komplett projekt med sin egen kod.
            </p>
          </div>

          {/* Sök + kategori-galleri (client-side smart sök) */}
          <TemplatesBrowser />

          <section className="mx-auto mt-16 max-w-4xl" aria-labelledby="valj-hemsidemall">
            <h2
              id="valj-hemsidemall"
              className="text-foreground mb-6 text-center text-2xl font-semibold tracking-tight"
            >
              Så väljer du hemsidemall
            </h2>
            <div className="grid gap-4 md:grid-cols-3">
              {TEMPLATE_GUIDE.map((item) => (
                <div key={item.heading} className="border-border bg-card/60 rounded-2xl border p-5">
                  <h3 className="text-foreground mb-2 font-medium">{item.heading}</h3>
                  <p className="text-foreground/80 text-sm leading-relaxed">{item.text}</p>
                </div>
              ))}
            </div>
          </section>

          {/* CTA */}
          <div className="mt-16 text-center">
            <p className="text-foreground/80 mb-4 text-sm">
              Hittar du inte vad du söker? Beskriv din idé och låt AI skapa en unik design.
              Eller läs{" "}
              <Link href="/skapa-hemsida-med-ai" className="text-foreground underline-offset-4 hover:underline">
                hur du skapar hemsida med AI
              </Link>{" "}
              och{" "}
              <Link href="/hemsideprogram" className="text-foreground underline-offset-4 hover:underline">
                jämför hemsideprogram
              </Link>{" "}
              eller{" "}
              <Link
                href="/wordpress-alternativ"
                className="text-foreground underline-offset-4 hover:underline"
              >
                alternativ till WordPress
              </Link>
              .
            </p>
            <Link
              href="/"
              className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex items-center gap-2 rounded-lg px-6 py-3 text-sm font-medium transition-colors"
            >
              <Wand2 className="h-4 w-4" />
              Skapa med AI
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
