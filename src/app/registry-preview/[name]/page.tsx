import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { renderSajtmaskinPreviewFixture } from "@/lib/sajtmaskin-registry/preview-fixtures";
import styles from "./registry-preview.module.css";

/**
 * Live-preview av ETT `@sajtmaskin`-block med svenska fixturprops, i full
 * bredd och utan appens chrome. Bäddas in same-origin av `BlockPreview`
 * (`sajtmaskinPreviewFrameUrl`, `src/lib/sajtmaskin-registry/preview-url.ts`)
 * i en sandlådad iframe utan skript; sidan är därför en ren serverkomponent.
 * Rotlayoutens klientchrome (cookie-banner, Sajtagent) monteras först efter
 * hydrering och syns alltså inte i iframen. Rotlayoutens `<noscript>`-ruta
 * skulle däremot synas utan skript; `data-registry-preview` gömmer den
 * (`globals.css`).
 */

type RegistryPreviewPageProps = {
  params: Promise<{ name: string }>;
};

export const metadata: Metadata = {
  title: "Blockförhandsvisning",
  robots: { index: false, follow: false },
};

export default async function RegistryPreviewPage({ params }: RegistryPreviewPageProps) {
  const { name } = await params;
  const block = renderSajtmaskinPreviewFixture(name);
  if (!block) notFound();
  return (
    <main id="main-content" className={styles.surface} data-registry-preview>
      {block}
    </main>
  );
}
