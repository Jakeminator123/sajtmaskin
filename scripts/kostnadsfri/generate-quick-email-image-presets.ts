// Run from the repository root with npx tsx scripts/kostnadsfri/generate-quick-email-image-presets.ts.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { captureQuickEmailImage } from "../../src/lib/kostnadsfri/quick-email-image-capture";
import { prepareQuickSite, renderQuickSiteHtml } from "../../src/lib/kostnadsfri/quick-site";

async function main() {
  const presets: Record<string, string> = {};
  for (const companyName of ["A&M Café AB", "Melvins Barbershop AB", "Jakobs Vildmarkshotell"]) {
    const site = prepareQuickSite({ companyName });
    if (!site) throw new Error("Missing pilot site");
    const html = renderQuickSiteHtml(site);
    const hash = createHash("sha256").update(html).digest("hex");
    const image = await captureQuickEmailImage(html, site);
    presets[hash] = image.toString("base64");
    console.log(companyName, image.byteLength, "bytes");
  }
  await writeFile("src/lib/kostnadsfri/quick-email-image-presets.json", JSON.stringify(presets, null, 2) + "\n");
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
