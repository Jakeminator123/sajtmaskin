/**
 * Acceptance pages: one real App Router page per file-shipping dossier.
 *
 * `buildDossierAcceptanceProject` writes the entry for a dossier to
 * `app/dossier-acceptance/page.tsx`, so the keyless typecheck and production
 * build compile the dossier's components as a page uses them, not only as loose
 * files. Hard dossiers mount in their demo mode: the acceptance project has
 * only the pipeline's preview placeholders, never provider keys.
 *
 * Every dossier that ships files must have an entry here or in
 * `ACCEPTANCE_UNMOUNTED_DOSSIERS` with the reason; `acceptance-project.test.ts`
 * fails on a dossier in neither list, in both, or on a stale key.
 */
export const ACCEPTANCE_MOUNT_BY_DOSSIER_ID: Readonly<Record<string, string>> = {
  "animated-logo-lottie": `import { AnimatedLogoLottie } from "@/components/animated-logo-lottie";
export default function DossierAcceptancePage() {
  return <main><h1>Ateljé Nord</h1><AnimatedLogoLottie src="/logo.lottie" staticSrc="/logo.svg" label="Ateljé Nord" width={160} height={48} /></main>;
}
`,
  "animated-logo-rive": `import { AnimatedLogoRive } from "@/components/animated-logo-rive";
export default function DossierAcceptancePage() {
  return <main><h1>Ateljé Nord</h1><AnimatedLogoRive src="/logo.riv" staticSrc="/logo.svg" label="Ateljé Nord" width={160} height={48} stateMachine="Hover" /></main>;
}
`,
  "animated-logo-svg": `import { AnimatedLogoDraw, AnimatedLogoReveal } from "@/components/animated-logo";
export default function DossierAcceptancePage() {
  return <main>
    <AnimatedLogoDraw paths={["M4 36 L20 4 L36 36", "M44 36 L44 4 L64 36 L64 4"]} viewBox="0 0 68 40" label="Ateljé Nord" fill />
    <AnimatedLogoReveal delay={0.2}><svg role="img" aria-label="Ateljé Nord" viewBox="0 0 10 10" width={40} height={40}><circle cx="5" cy="5" r="4" /></svg></AnimatedLogoReveal>
    <h1>Ateljé Nord</h1>
  </main>;
}
`,
  "before-after-slider": `import { BeforeAfterSlider } from "@/components/before-after-slider";
export default function DossierAcceptancePage() {
  return <main><h1>Renovering</h1><BeforeAfterSlider
    before={{ src: "/images/kok-fore.jpg", alt: "Köket före renoveringen" }}
    after={{ src: "/images/kok-efter.jpg", alt: "Köket efter renoveringen" }}
    beforeLabel="Före"
    afterLabel="Efter"
    aspectRatio="4 / 3"
    caption="Köksrenovering i ett radhus"
  /></main>;
}
`,
  "calcom-booking": `import { BookingCalendar } from "@/components/booking-calendar";
export default function DossierAcceptancePage() {
  return <main><h1>Boka tid</h1><BookingCalendar title="Boka ett samtal" description="Välj en tid som passar dig." layout="month_view" /></main>;
}
`,
  "clerk-auth": `import { AuthButtons } from "@/components/auth-buttons";
import { ClerkProviderShell } from "@/components/clerk-provider-shell";
export default function DossierAcceptancePage() {
  return <ClerkProviderShell><main><h1>Mina sidor</h1><AuthButtons /></main></ClerkProviderShell>;
}
`,
  "cmdk-command-palette": `"use client";
import { CommandPalette } from "@/components/command-palette";
export default function DossierAcceptancePage() {
  return <main><h1>Tryck Ctrl+K för att söka</h1><CommandPalette
    groups={[{ heading: "Sidor", items: [
      { label: "Startsida", keywords: ["hem"], onSelect: () => window.location.assign("/") },
      { label: "Kontakt", shortcut: ["K"], onSelect: () => window.location.assign("/kontakt") },
    ] }]}
    placeholder="Sök sida"
    emptyMessage="Inget hittades"
  /></main>;
}
`,
  "content-comparison": `import { ContentComparison } from "@/components/content-comparison";
export default function DossierAcceptancePage() {
  return <main><h1>Abonnemang</h1><ContentComparison
    label="Välj abonnemang"
    options={["Bas", "Plus"]}
    rows={[
      { label: "Pris", values: ["99 kr/mån", "199 kr/mån"] },
      { label: "Support", values: ["E-post", "Telefon och e-post"] },
    ]}
  /></main>;
}
`,
  "cookie-consent": `import { ConsentGate, CookieConsent, CookieSettingsButton } from "@/components/cookie-consent";
export default function DossierAcceptancePage() {
  return <main><h1>Hitta hit</h1>
    <ConsentGate category="marketing" fallback={<p>Godkänn marknadsföringskakor för att se kartan. <CookieSettingsButton /></p>}>
      <p>Inbäddad karta</p>
    </ConsentGate>
    <CookieConsent policyHref="/integritetspolicy" />
  </main>;
}
`,
  "dashboard-charts": `import { ChartCard } from "@/components/chart-card";
import { DataLineChart } from "@/components/line-chart";
import { sampleSalesSeries } from "@/lib/chart-sample-data";
export default function DossierAcceptancePage() {
  return <main><h1>Översikt</h1><ChartCard title="Försäljning" description="Senaste veckan">
    <DataLineChart data={sampleSalesSeries} xKey="date" yKey="value" label="Försäljning per dag, senaste veckan" />
  </ChartCard></main>;
}
`,
  "data-table": `"use client";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/data-table";
type Order = { id: string; customer: string; total: number };
const columns: ColumnDef<Order, unknown>[] = [
  { accessorKey: "id", header: "Order" },
  { accessorKey: "customer", header: "Kund" },
  { accessorKey: "total", header: "Summa" },
];
const orders: Order[] = [
  { id: "A-01", customer: "Alva", total: 420 },
  { id: "A-02", customer: "Bo", total: 1250 },
];
export default function DossierAcceptancePage() {
  return <main><h1>Ordrar</h1><DataTable columns={columns} data={orders} caption="Senaste ordrar" filterColumnId="customer" filterLabel="Sök kund" pageSize={10} /></main>;
}
`,
  "embla-carousel": `import { Carousel } from "@/components/carousel";
export default function DossierAcceptancePage() {
  return <main><h1>Kundröster</h1><Carousel ariaLabel="Kundröster" autoplay={false} slidesPerView={1}>
    <blockquote>Snabb leverans och trevligt bemötande.</blockquote>
    <blockquote>Bästa bageriet i stan.</blockquote>
  </Carousel></main>;
}
`,
  "gallery-lightbox": `import { GalleryLightbox } from "@/components/gallery-lightbox";
export default function DossierAcceptancePage() {
  return <main><h1>Galleri</h1><GalleryLightbox
    title="Våra arbeten"
    items={[
      { src: "/images/arbete-1.jpg", alt: "Nylagt trägolv i ett vardagsrum", caption: "Vardagsrum" },
      { src: "/images/arbete-2.jpg", alt: "Kakel i ett badrum" },
    ]}
  /></main>;
}
`,
  "local-site-search": `import { SiteSearch } from "@/components/site-search";
export default function DossierAcceptancePage() {
  return <main><h1>Sök</h1><SiteSearch
    label="Sök på webbplatsen"
    items={[
      { id: "/", title: "Startsida", href: "/" },
      { id: "/meny", title: "Meny", description: "Dagens lunch och à la carte", href: "/meny", keywords: ["lunch", "mat"] },
    ]}
  /></main>;
}
`,
  "local-text-draft": `import { LocalTextDraft } from "@/components/local-text-draft";
export default function DossierAcceptancePage() {
  return <main><h1>Planering</h1><LocalTextDraft draftKey="planning" label="Planeringsanteckning" /></main>;
}
`,
  "mailchimp-newsletter": `import { NewsletterForm } from "@/components/newsletter-form";

export default function DossierAcceptancePage() {
  return <NewsletterForm />;
}
`,
  "maplibre-map": `import { MapDisplay } from "@/components/map-display";
export default function DossierAcceptancePage() {
  return <main><h1>Hitta hit</h1><MapDisplay
    title="Hitta till butiken"
    zoom={14}
    markers={[{ name: "Butiken", address: "Exempelgatan 1, Umeå", lng: 20.263, lat: 63.825 }]}
  /></main>;
}
`,
  "markdown-content": `import { MarkdownContent } from "@/components/markdown-content";
export default function DossierAcceptancePage() {
  return <main><h1>Om oss</h1><MarkdownContent content={"## Vår historia\\n\\nVi bakar bröd varje morgon.\\n\\n- Surdeg\\n- Kanelbullar\\n\\n| Dag | Öppet |\\n| --- | --- |\\n| Mån | 7-18 |"} /></main>;
}
`,
  "matter-physics-2d": `import { PhysicsStage } from "@/components/physics-stage";
export default function DossierAcceptancePage() {
  return <main><h1>Vårt sortiment</h1><PhysicsStage
    ariaLabel="Produkter som faller på plats"
    height={360}
    showControls
    items={[
      { id: "brod", shape: "box", children: <span>Bröd</span> },
      { id: "bulle", shape: "circle", children: <span>Bulle</span> },
    ]}
  /></main>;
}
`,
  "motion-reveal": `import { HoverLift, Reveal, Stagger, StaggerItem } from "@/components/motion-primitives";
export default function DossierAcceptancePage() {
  return <main>
    <Reveal><h1>Tjänster</h1></Reveal>
    <Stagger as="ul"><StaggerItem as="li">Planering</StaggerItem><StaggerItem as="li">Bygge</StaggerItem></Stagger>
    <HoverLift><a href="/kontakt">Kontakta oss</a></HoverLift>
  </main>;
}
`,
  "openai-chat": `import { ChatPanel } from "@/components/chat-panel";
export default function DossierAcceptancePage() {
  return <main><h1>Fråga oss</h1><ChatPanel title="Kundtjänst" placeholder="Skriv din fråga" starterPrompts={["Vilka öppettider har ni?"]} /></main>;
}
`,
  "password-requirements": `"use client";
import { useState } from "react";
import { PasswordRequirements } from "@/components/password-requirements";
export default function DossierAcceptancePage() {
  const [password, setPassword] = useState("");
  return <main><h1>Registrera</h1><label>Lösenord <input aria-describedby="password-rules" type="password" value={password} onChange={(event) => setPassword(event.currentTarget.value)} /></label>
    <PasswordRequirements id="password-rules" password={password} minimumLength={12} />
  </main>;
}
`,
  "postgres-drizzle": `import { DbConfigNotice } from "@/components/db-config-notice";
import { seedData } from "@/lib/db/seed-data";

export default function DossierAcceptancePage() {
  return (
    <main>
      <DbConfigNotice />
      <p>Seed rows: {seedData.length}</p>
    </main>
  );
}
`,
  "product-comparison": `import { ProductComparison } from "@/components/product-comparison";
export default function DossierAcceptancePage() {
  return <main><h1>Katalog</h1><ProductComparison
    products={[
      { id: "alva", name: "Alva", href: "/products/alva", facts: { material: "Ull" } },
      { id: "bo", name: "Bo", href: "/products/bo", facts: { material: "Linne" } },
    ]}
    attributes={[{ id: "material", label: "Material" }]}
  /></main>;
}
`,
  "qr-code": `import { QrCode } from "@/components/qr-code";
export default function DossierAcceptancePage() {
  return <main><h1>Meny</h1><QrCode value="https://example.se/meny" label="Skanna för att öppna menyn" size={192} /></main>;
}
`,
  "reading-progress": `import { ReadingProgress } from "@/components/reading-progress";
export default function DossierAcceptancePage() {
  return <main><ReadingProgress articleId="artikel" /><article id="artikel"><h1>Så väljer du golv</h1><p>Trä, klinker eller vinyl: varje material har sina styrkor.</p></article></main>;
}
`,
  "record-csv-export": `import { RecordCsvExport } from "@/components/record-csv-export";
export default function DossierAcceptancePage() {
  return <main><h1>Orderrapport</h1><RecordCsvExport headers={["Order", "Status"]} rows={[["A-01", "Öppen"], ["=1+1", "Frakt, lager"]]} filename="order.csv" /></main>;
}
`,
  "resend-contact-form": `import { ContactForm } from "@/components/contact-form";
import { IntegrationConfigNotice } from "@/components/integration-config-notice";
export default function DossierAcceptancePage() {
  return <main><h1>Kontakt</h1>
    <IntegrationConfigNotice title="E-post är inte aktiverad ännu" message="Formuläret visar en demo tills e-posttjänsten är kopplad." envKeys={["RESEND_API_KEY", "EMAIL_FROM"]} docHref="https://resend.com/docs" />
    <ContactForm subjectPrefix="Webbplatsen" />
  </main>;
}
`,
  "scroll-story-orchestrator": `import { ScrollStory } from "@/components/scroll-story";
export default function DossierAcceptancePage() {
  return <main><h1>Så bygger vi</h1><ScrollStory
    ariaLabel="Så går ett bygge till"
    steps={[
      { id: "planering", eyebrow: "Steg 1", title: "Planering", description: "Vi går igenom ritningen.", media: <div>Ritning</div> },
      { id: "bygge", eyebrow: "Steg 2", title: "Bygge", description: "Vi bygger på plats.", media: <div>Byggplats</div> },
    ]}
  /></main>;
}
`,
  "stripe-checkout": `import { CheckoutButton } from "@/components/checkout-button";

export default function DossierAcceptancePage() {
  return <CheckoutButton priceId="" />;
}
`,
  "supabase-auth": `import { SupabaseAuthNotice } from "@/components/supabase-auth-notice";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
export default function DossierAcceptancePage() {
  return <main><SupabaseAuthNotice /><h1>Logga in</h1><p>{isSupabaseAuthConfigured() ? "Inloggningen är aktiv." : "Inloggningen är i demoläge."}</p></main>;
}
`,
  "theme-toggle": `import { ThemeProvider } from "@/components/theme-provider";
import { ThemeToggle } from "@/components/theme-toggle";
export default function DossierAcceptancePage() {
  return <ThemeProvider><main><h1>Utseende</h1><ThemeToggle /></main></ThemeProvider>;
}
`,
  "three-fiber-canvas": `"use client";
import { ThreeCanvasShell } from "@/components/three-canvas-shell";
export default function DossierAcceptancePage() {
  return <main><h1>Välkommen</h1><ThreeCanvasShell
    className="h-40 w-40"
    ariaLabel="Dekorativ figur"
    fallback={<div className="h-40 w-40 rounded-full bg-muted" />}
  >
    <ambientLight intensity={0.7} />
    <mesh><sphereGeometry args={[0.6, 32, 32]} /><meshStandardMaterial color="#3b82f6" /></mesh>
  </ThreeCanvasShell></main>;
}
`,
  "vercel-analytics": `import { AnalyticsProviders } from "@/components/analytics-providers";
export default function DossierAcceptancePage() {
  return <main><h1>Välkommen</h1><AnalyticsProviders /></main>;
}
`,
  "vercel-blob-media": `import { MediaGallery } from "@/components/media-gallery";
export default function DossierAcceptancePage() {
  return <main><h1>Våra arbeten</h1><MediaGallery columns={3} emptyText="Inga bilder ännu." /></main>;
}
`,
  "visitor-counter": `import { VisitBeacon } from "@/components/visit-beacon";
import { VisitorStats } from "@/components/visitor-stats";
export default function DossierAcceptancePage() {
  return <main><VisitBeacon /><h1>Besökare</h1><VisitorStats /></main>;
}
`,
  "xyflow-spatial-canvas": `import { SpatialCanvas } from "@/components/spatial-canvas";
import { spatialCanvasSeed } from "@/components/spatial-canvas-seed";
export default function DossierAcceptancePage() {
  return <main><h1>Projektkarta</h1><SpatialCanvas nodes={spatialCanvasSeed.nodes} edges={spatialCanvasSeed.edges} ariaLabel="Projektkarta" height={480} /></main>;
}
`,
};

/**
 * File-shipping dossiers that the acceptance build deliberately does NOT mount
 * on a page, each with the reason. Empty means every file-shipping dossier is
 * mounted. Adding an entry is a finding to report, not a way to turn a red
 * build green.
 */
export const ACCEPTANCE_UNMOUNTED_DOSSIERS: Readonly<Record<string, string>> = {};
