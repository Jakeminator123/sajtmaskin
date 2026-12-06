import type { ReactElement } from "react";
import { FaqAccordion } from "./blocks/faq-accordion";
import { PricingSection } from "./blocks/pricing-section";
import { RestaurantMenuList } from "./blocks/restaurant-menu-list";
import { RestaurantMenuTabs } from "./blocks/restaurant-menu-tabs";
import { SaasHero } from "./blocks/saas-hero";

/**
 * Live-previewns fixturer: ett renderat block per `@sajtmaskin`-item med
 * realistiska svenska props. Renderas av `src/app/registry-preview/[name]/page.tsx`.
 * `preview-fixtures.test.tsx` kräver en fixtur för varje namn i
 * `ITEM_DEFINITIONS` (`registry.ts`), så ett nytt block kan inte skeppas utan.
 */

const LUNCH_DISHES = [
  { id: "dagens-fisk", name: "Dagens fisk", description: "Torskrygg, brynt smör, pepparrot och dillpotatis", price: "145 kr" },
  { id: "kottbullar", name: "Köttbullar", description: "Gräddsås, lingon, pressgurka och potatismos", price: "135 kr" },
  { id: "vegetariskt", name: "Svamprisotto", description: "Kantareller, parmesan och citronzest", price: "129 kr" },
] as const;

const DINNER_DISHES = [
  { id: "ryggbiff", name: "Grillad ryggbiff", description: "Rödvinssky, rostade rotfrukter och bearnaise", price: "289 kr" },
  { id: "roding", name: "Röding från Jämtland", description: "Smörsås, sparris och färskpotatis", price: "265 kr" },
  { id: "pasta", name: "Pappardelle", description: "Långkokt högrev och gremolata", price: "215 kr" },
] as const;

const DESSERT_DISHES = [
  { id: "kladdkaka", name: "Kladdkaka", description: "Vispad grädde och hjortron", price: "95 kr" },
  { id: "creme-brulee", name: "Crème brûlée", description: "Vanilj från Madagaskar", price: "105 kr" },
] as const;

export const SAJTMASKIN_PREVIEW_FIXTURES: Record<string, () => ReactElement> = {
  "saas-hero": () => (
    <SaasHero
      eyebrow="Nyhet för 2027"
      title="Bokföring som sköter sig själv"
      description="Kvitton, fakturor och moms på ett ställe. Kontera automatiskt och få bokslutet klart på halva tiden."
      primaryAction={{ label: "Testa gratis i 30 dagar", href: "#" }}
      secondaryAction={{ label: "Boka demo", href: "#" }}
      highlights={[
        { label: "Företag", value: "4 200+" },
        { label: "Sparad tid", value: "6 h/mån" },
        { label: "Betyg", value: "4,8 av 5" },
      ]}
      preview={{
        title: "Översikt mars",
        description: "Uppdaterad i dag 08:14",
        badge: "Live",
        stats: [
          { label: "Intäkter", value: "412 800 kr" },
          { label: "Kostnader", value: "238 450 kr" },
          { label: "Moms att betala", value: "43 590 kr" },
        ],
        features: ["Kvitton matchade automatiskt", "Momsrapport klar för inskick", "Tre fakturor förfaller i veckan"],
      }}
    />
  ),
  "pricing-section": () => (
    <PricingSection
      eyebrow="Priser"
      title="Välj det paket som passar er"
      description="Alla priser är per månad exklusive moms. Byt eller avsluta när du vill."
      tiers={[
        {
          name: "Start",
          price: "199 kr",
          description: "För enskild firma som precis har kommit igång.",
          features: ["1 användare", "Fakturering", "E-postsupport"],
          action: { label: "Välj Start", href: "#" },
        },
        {
          name: "Företag",
          price: "449 kr",
          description: "För växande bolag med anställda.",
          features: ["5 användare", "Lön och utlägg", "Telefonsupport"],
          featured: true,
          badge: "Populärast",
          action: { label: "Välj Företag", href: "#" },
        },
        {
          name: "Premium",
          price: "899 kr",
          description: "För koncerner och byråer.",
          features: ["Obegränsat antal användare", "Flera bolag", "Egen kontaktperson"],
          action: { label: "Kontakta oss", href: "#" },
        },
      ]}
    />
  ),
  "faq-accordion": () => (
    <FaqAccordion
      eyebrow="Vanliga frågor"
      title="Har du frågor? Vi har svar."
      description="Hittar du inte det du letar efter når du oss på 08-123 45 67 vardagar 8–17."
      items={[
        { question: "Hur lång är bindningstiden?", answer: "Ingen. Du betalar månadsvis och kan säga upp när du vill." },
        { question: "Kan jag flytta min data från ett annat system?", answer: "Ja, vi importerar SIE-filer och hjälper dig kostnadsfritt med flytten." },
        { question: "Var lagras mina uppgifter?", answer: "All data lagras i datacenter inom EU och krypteras både vid lagring och överföring." },
        { question: "Ingår support?", answer: "Ja, support via e-post och chatt ingår i alla paket." },
      ]}
    />
  ),
  "restaurant-menu-list": () => (
    <RestaurantMenuList
      id="meny"
      title="Vår meny"
      groups={[
        { id: "lunch", title: "Lunch", dishes: LUNCH_DISHES },
        { id: "middag", title: "Middag", dishes: DINNER_DISHES },
      ]}
    />
  ),
  "restaurant-menu-tabs": () => (
    <RestaurantMenuTabs
      id="meny"
      title="Meny"
      categories={[
        { id: "lunch", title: "Lunch", dishes: LUNCH_DISHES },
        { id: "middag", title: "Middag", dishes: DINNER_DISHES },
        { id: "dessert", title: "Efterrätt", dishes: DESSERT_DISHES },
      ]}
    />
  ),
};

/** Fixturrenderat block, eller `null` för okänt namn. */
export function renderSajtmaskinPreviewFixture(name: string): ReactElement | null {
  const render = Object.hasOwn(SAJTMASKIN_PREVIEW_FIXTURES, name) ? SAJTMASKIN_PREVIEW_FIXTURES[name] : undefined;
  return render ? render() : null;
}
