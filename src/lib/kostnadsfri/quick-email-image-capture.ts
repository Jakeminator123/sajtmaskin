import { launchCaptureBrowser } from "@/lib/capture/browser";
import type { QuickSite } from "./quick-site";

// The email displays this viewport at about 600px. Keep the original masthead
// and hero together, including the barber page's split photograph.
const viewport = { width: 760, height: 600 };

export async function captureQuickEmailImage(html: string, site: QuickSite, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const browser = await launchCaptureBrowser();
  try {
    signal?.throwIfAborted();
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1.25,
      offline: true,
      javaScriptEnabled: false,
      serviceWorkers: "block",
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    await page.setContent(html, { waitUntil: "load" });
    const brand = page.locator(".wordmark");
    const box = await brand.boundingBox();
    // innerText följer CSS text-transform, och tre teman sätter rubrikerna i versaler.
    const visibleText = (text: string) => text.trim().replace(/\s+/gu, " ").toLocaleLowerCase("sv-SE");
    const name = visibleText(site.companyName.replace(/\s+AB$/iu, ""));
    const title = page.locator("#rubrik");
    const titleBox = await title.boundingBox();
    // Fotomallarna måste visa sitt fotografi. Branschtemana har en ritad
    // dekoryta i stället, och den räcker att den syns i bilden.
    const themed = (await page.locator("body.themed").count()) > 0;
    const photo = page.locator(themed ? ".hero .art" : ".hero-media img");
    const photoBox = await photo.boundingBox();
    const photoLoaded = themed || await photo.evaluate((image) =>
      image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0);
    if (visibleText(await brand.innerText()) !== name || !box || box.width < 1 || box.height < 1
      || box.x < 0 || box.y < 0 || box.x + box.width > viewport.width || box.y + box.height > viewport.height
      || !titleBox || titleBox.y + Math.min(32, titleBox.height) > viewport.height
      || !photoBox || (!themed && photoBox.y + Math.min(80, photoBox.height) > viewport.height) || !photoLoaded
      || visibleText(await title.innerText()) !== visibleText(site.heading)) {
      throw new Error("Incomplete quick email preview");
    }
    signal?.throwIfAborted();
    return await page.screenshot({ type: "jpeg", quality: 83, animations: "disabled" });
  } finally {
    await browser.close();
  }
}
