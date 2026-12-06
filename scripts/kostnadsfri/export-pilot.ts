import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import JSZip from "jszip";
import { prepareQuickSite, renderQuickSiteHtml } from "../../src/lib/kostnadsfri/quick-site";
import images from "../../src/lib/kostnadsfri/quick-site-images.json";

const examples = [
  { slug: "am-cafe", companyName: "A&M Café AB", industry: "Café", businessDescription: "Kaffe, bakverk, lättare måltider och drycker.", image: images.cafe, label: "Kafé" },
  { slug: "melvins-barbershop", companyName: "Melvins Barbershop AB", industry: "Barberare", businessDescription: "Barbering och herrfrisering, klippning, styling, skäggvård och rakning.", image: images.barber, label: "Barberare" },
  { slug: "jakobs-vildmarkshotell", companyName: "Jakobs Vildmarkshotell", industry: "Vildmarkshotell", businessDescription: "Fiktivt boende i svensk vildmark.", image: images.forest, label: "Hotell · Demobolag" },
] as const;

function indexPage() {
  const cards = examples.map((item) => `<a href="${item.slug}/index.html"><img src="data:image/webp;base64,${item.image}" alt=""><div><small>${item.label}</small><h2>${item.companyName.replaceAll("&", "&amp;")}</h2><span>Öppna webbplatsen <b aria-hidden="true">→</b></span></div></a>`).join("");
  return `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>Tre branschsajter · Sajtmaskin</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f8f6ef;color:#223a31;font:16px/1.55 "Segoe UI",Arial,sans-serif}main{max-width:1250px;margin:auto;padding:clamp(26px,6vw,82px) clamp(18px,4vw,50px)}header{border-bottom:1px solid #c8cfc2;padding-bottom:24px;margin-bottom:32px}h1,h2{font-family:Georgia,serif;font-weight:400;letter-spacing:-.045em;line-height:1.1}h1{font-size:clamp(2.55rem,6vw,5.25rem);margin:0 0 13px}p{margin:0;color:#4d5a51}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,255px),1fr));gap:19px}.cards a{display:block;color:inherit;text-decoration:none;border:1px solid #c8cfc2;background:#fffefa;border-radius:14px;overflow:hidden}.cards img{width:100%;aspect-ratio:1.5;object-fit:cover;display:block}.cards a>div{padding:20px}.cards small{color:#596454}.cards h2{font-size:1.9rem;margin:9px 0 20px}.cards span{font-size:.85rem;font-weight:600}.cards b{margin-left:8px}.cards a:hover h2{text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:5px}a:focus-visible{outline:4px solid #537da1;outline-offset:3px}
  </style></head><body><main><header><h1>Tre branschsajter</h1><p>Öppna ett av de tre utkasten. Bilder och innehåll fungerar utan internet.</p></header><div class="cards">${cards}</div></main></body></html>`;
}

async function main() {
  const directory = resolve(process.argv[2] || join(homedir(), "Downloads", "Sajtmaskin-kostnadsfri-pilot"));
  const archive = new JSZip();
  const index = indexPage();
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "index.html"), index, "utf8");
  archive.file("index.html", index);
  for (const example of examples) {
    const site = prepareQuickSite(example);
    if (!site) throw new Error(`Profilen kunde inte förberedas för ${example.companyName}.`);
    const html = renderQuickSiteHtml(site);
    const relative = `${example.slug}/index.html`;
    await mkdir(join(directory, example.slug), { recursive: true });
    await writeFile(join(directory, relative), html, "utf8");
    archive.file(relative, html);
  }
  await writeFile(`${directory}.zip`, await archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  console.log(`${directory}\n${directory}.zip`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
