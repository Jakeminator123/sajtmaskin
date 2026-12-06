// Run from the checkout with: node --import tsx scripts/canvas/scaffold-previews.mjs
// Pass --check to verify coverage, source fingerprints and images without opening Chromium.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { build } from "esbuild";
import { chromium } from "playwright";
import sharp from "sharp";
import uiReader from "../../src/lib/gen/export/project-scaffold-ui-reader.ts";
import scaffoldFiles from "../../src/lib/gen/scaffolds/load-scaffold-files.ts";
import scaffoldRegistry from "../../src/lib/gen/scaffolds/registry.ts";

const { collectRequiredUiComponents } = uiReader;
const { loadScaffoldFiles } = scaffoldFiles;
const { getAllScaffolds } = scaffoldRegistry;

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = path.join(ROOT, "public/demo/scaffold-previews");
const INDEX = path.join(OUT, "index.json");
const SOURCE_ROOT = "src/lib/gen/scaffolds";
const URL_ROOT = "/demo/scaffold-previews";
const VIEWPORT = { width: 1120, height: 920 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };
const PREVIEW_URL = "http://scaffold-preview.invalid/";
const FONT_FALLBACK = ".starter-system-font { --font-sans: system-ui, sans-serif; }";
const SHA256 = /^[a-f0-9]{64}$/;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function pageLocation(files) {
  const rootPage = files.get("/app/page.tsx");
  if (!rootPage) throw new Error("Starter is missing app/page.tsx");
  // Auth's root is a redirect. Its visible page is the destination.
  const redirect = rootPage.match(/\bredirect\(["'](\/[\w/-]+)["']\)/);
  const route = redirect?.[1] ?? "/";
  const pagePath = route === "/" ? "app/page.tsx" : `app${route}/page.tsx`;
  if (!files.has(`/${pagePath}`)) throw new Error(`Missing visible starter page ${pagePath}`);
  return { route, pagePath };
}

async function collectStarter({ id }) {
  const starterFiles = loadScaffoldFiles(id);
  const files = new Map(starterFiles.map(({ path: filePath, content }) => [`/${filePath}`, content]));
  for (const { filename, content } of collectRequiredUiComponents(starterFiles)) {
    const filePath = `/components/ui/${filename}`;
    if (!files.has(filePath)) files.set(filePath, content);
  }
  files.set("/lib/utils.ts", await readFile(path.join(ROOT, "src/lib/utils.ts"), "utf8"));
  const { route, pagePath } = pageLocation(files);
  const sourceEntries = [...files.keys()].sort().map((filePath) => [
    filePath,
    files.get(filePath).replace(/\r\n/g, "\n"),
  ]);
  const sourceSha256 = sha256(JSON.stringify(sourceEntries));
  return {
    files,
    entry: {
      id,
      route,
      pagePath,
      sourcePath: `${SOURCE_ROOT}/${id}/files/${pagePath}`,
      sourceSha256,
      imagePath: `${URL_ROOT}/${id}.webp`,
      ...VIEWPORT,
    },
  };
}

function addPreviewModules(files, { route, pagePath }) {
  files.set("/__preview.tsx", `
    import { flushSync } from "react-dom";
    import { createRoot } from "react-dom/client";
    import Layout from "/app/layout.tsx";
    import Page from "/${pagePath}";
    const root = createRoot(document, {
      onUncaughtError: (error) => { window.starterError = String(error); },
    });
    flushSync(() => root.render(<Layout><Page /></Layout>));
    document.documentElement.dataset.starterMounted = "true";
  `);
  files.set("/__next-link.tsx", `
    export default function Link({ href, children, ...props }) {
      return <a href={href} {...props}>{children}</a>;
    }
  `);
  files.set("/__next-font.ts", `
    export function Inter() {
      return { className: "starter-system-font", variable: "starter-system-font" };
    }
  `);
  files.set("/__next-navigation.ts", `
    export function usePathname() { return ${JSON.stringify(route)}; }
    export function notFound() { throw new Error("Cannot render a 404 as a starter"); }
    export function redirect() { throw new Error("Unexpected redirect from visible starter route"); }
  `);
  files.set("/__next-image.tsx", `
    export default function Image({ alt, className, fill, height, width }) {
      return <span data-starter-image="" role="img" aria-label={alt} className={className} style={{
        position: fill ? "absolute" : "relative",
        inset: fill ? 0 : undefined,
        width: fill ? "100%" : width,
        height: fill ? "100%" : height,
        display: "grid",
        placeItems: "center",
        font: "500 12px system-ui, sans-serif",
        color: "#444b52",
        background: "repeating-linear-gradient(135deg, #e7e9ed 0 14px, #dde1e6 14px 28px)",
      }}>Extern bild</span>;
    }
  `);
}

function matchingFile(files, request) {
  return [request, `${request}.tsx`, `${request}.ts`, `${request}/index.tsx`, `${request}/index.ts`]
    .find((filePath) => files.has(filePath));
}

function starterPlugin(files) {
  const nextModules = new Map([
    ["next/font/google", "/__next-font.ts"],
    ["next/image", "/__next-image.tsx"],
    ["next/link", "/__next-link.tsx"],
    ["next/navigation", "/__next-navigation.ts"],
  ]);
  return {
    name: "starter-only",
    setup(builder) {
      builder.onResolve({ filter: /^starter-entry$/ }, () => ({
        path: "/__preview.tsx",
        namespace: "starter",
      }));
      builder.onResolve({ filter: /^(?:@\/|\.|\/|next\/)/, namespace: "starter" }, (args) => {
        let request = nextModules.get(args.path) ?? args.path;
        if (request.startsWith("@/")) request = request.slice(1);
        if (request.startsWith(".")) request = path.posix.resolve(path.posix.dirname(args.importer), request);
        const filePath = matchingFile(files, request);
        if (!filePath) return { errors: [{ text: `Unresolved starter import ${args.path} from ${args.importer}` }] };
        return { path: filePath, namespace: "starter" };
      });
      builder.onLoad({ filter: /./, namespace: "starter" }, (args) => {
        const extension = path.posix.extname(args.path).slice(1);
        // The actual stylesheet is compiled separately by Tailwind.
        if (extension === "css") return { loader: "empty", contents: "" };
        return { loader: extension, contents: files.get(args.path), resolveDir: ROOT };
      });
    },
  };
}

async function compileStarter({ files, entry }) {
  addPreviewModules(files, entry);
  const scanner = new Scanner({ sources: [] });
  const cssPath = "/app/globals.css";
  const stylesheet = files.get(cssPath);
  if (!stylesheet) throw new Error(`Missing stylesheet for ${entry.id}`);
  const [js, css] = await Promise.all([
    build({
      absWorkingDir: ROOT,
      entryPoints: ["starter-entry"],
      plugins: [starterPlugin(files)],
      bundle: true,
      write: false,
      format: "iife",
      jsx: "automatic",
      platform: "browser",
      define: {
        "process.env.NODE_ENV": '"production"',
        "process.env.SAJTMASKIN_PREVIEW_BASE_PATH": '"/"',
      },
    }),
    compile(stylesheet, { base: ROOT, onDependency() {} }),
  ]);
  const candidates = scanner.scanFiles([...files]
    .filter(([filePath]) => /\.tsx?$/.test(filePath))
    .map(([filePath, content]) => ({ extension: path.posix.extname(filePath).slice(1), content })));
  return { script: js.outputFiles[0].text, styles: css.build(candidates) + FONT_FALLBACK };
}

function launchOptions() {
  const chromeLocations = process.platform === "win32" ? [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    "C:/Program Files",
    "C:/Program Files (x86)",
  ]
    .filter(Boolean)
    .flatMap((base) => [
      path.join(base, "Google/Chrome/Application/chrome.exe"),
      path.join(base, "Microsoft/Edge/Application/msedge.exe"),
    ]) : [];
  const executablePath = [
    process.env.SCAFFOLD_PREVIEW_BROWSER,
    chromium.executablePath(),
    ...chromeLocations,
  ].find((location) => location && existsSync(location));
  return executablePath ? { executablePath } : {};
}

/** Element boxes intersecting the first viewport, measured in CSS pixels from its top left. */
function measureLayout(page) {
  return page.evaluate(() => {
    function firstVisible(selector) {
      for (const el of document.querySelectorAll(selector)) {
        const box = el.getBoundingClientRect();
        if (!el.checkVisibility() || box.width <= 0 || box.height <= 0 ||
            box.right <= 0 || box.bottom <= 0 || box.x >= innerWidth || box.y >= innerHeight) continue;
        return { x: Math.round(box.x), y: Math.round(box.y),
          width: Math.round(box.width), height: Math.round(box.height) };
      }
      return null;
    }
    return { width: innerWidth, height: innerHeight, heading: firstVisible("h1"),
      image: firstVisible("img, [data-starter-image]") };
  });
}

async function capture(browser, starter) {
  const { script, styles } = await compileStarter(starter);
  const context = await browser.newContext({
    viewport: VIEWPORT,
    offline: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  try {
    await context.route("**/*", (route) => {
      if (route.request().url() === PREVIEW_URL && route.request().isNavigationRequest()) {
        return route.fulfill({ contentType: "text/html", body: "<!doctype html><html lang=sv></html>" });
      }
      return route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(PREVIEW_URL);
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: script });
    const state = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        error: window.starterError,
        mounted: document.documentElement.dataset.starterMounted === "true",
        text: document.body.innerText.trim(),
      };
    });
    if (!state.mounted || !state.text || state.error || errors.length > 0) {
      throw new Error(`Could not capture ${starter.entry.id}: ${state.error ?? errors.join(", ")}`);
    }
    const png = await page.screenshot({ animations: "disabled" });
    const desktop = await measureLayout(page);
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return { image: await sharp(png).webp({ quality: 89 }).toBuffer(), layout: [desktop, await measureLayout(page)] };
  } finally {
    await context.close();
  }
}

async function verify(starters) {
  const index = JSON.parse(await readFile(INDEX, "utf8"));
  const { schemaVersion, previews } = index;
  if (schemaVersion !== 2 || previews.length !== starters.length) {
    throw new Error("Starter preview index does not match the runtime registry");
  }
  for (const { entry } of starters) {
    const recorded = previews.find(({ id }) => id === entry.id);
    for (const [key, value] of Object.entries(entry)) {
      if (recorded?.[key] !== value) throw new Error(`Stale ${entry.id} preview field ${key}`);
    }
    for (const [i, viewport] of [VIEWPORT, MOBILE_VIEWPORT].entries()) {
      const measurement = recorded.layout?.[i];
      if (measurement?.width !== viewport.width || measurement.height !== viewport.height) {
        throw new Error(`Missing ${entry.id} layout at ${viewport.width}px`);
      }
      for (const box of [measurement.heading, measurement.image]) {
        if (box === null) continue;
        if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) {
          throw new Error(`Invalid element box for ${entry.id}`);
        }
      }
    }
    const image = await readFile(path.join(OUT, `${entry.id}.webp`));
    const { width, height, format } = await sharp(image).metadata();
    if (format !== "webp" || width !== entry.width || height !== entry.height ||
        !SHA256.test(recorded.imageSha256) || sha256(image) !== recorded.imageSha256) {
      throw new Error(`Invalid ${entry.id} preview image`);
    }
  }
  console.log(`Verified ${starters.length} offline starter previews and source fingerprints.`);
}

async function generate(starters) {
  const browser = await chromium.launch(launchOptions());
  const shots = [];
  try {
    for (const starter of starters) {
      const { image, layout } = await capture(browser, starter);
      shots.push({ entry: { ...starter.entry, layout, imageSha256: sha256(image) }, image });
      console.log(`Captured ${starter.entry.id} ${starter.entry.route}`);
    }
  } finally {
    await browser.close();
  }
  await mkdir(OUT, { recursive: true });
  await Promise.all(shots.map(({ entry, image }) => writeFile(path.join(OUT, `${entry.id}.webp`), image)));
  const index = {
    schemaVersion: 2,
    capture: { kind: "offline-starter-render", scope: "desktop-viewport", layout: "desktop-and-mobile", font: "system", externalImages: "placeholders" },
    previews: shots.map(({ entry }) => entry),
  };
  await writeFile(INDEX, JSON.stringify(index, null, 2) + "\n");
}

if (path.resolve(process.cwd()) !== path.resolve(ROOT)) {
  throw new Error("Run scaffold-previews.mjs from the repository root");
}
const [argument, ...extraArguments] = process.argv.slice(2);
if ((argument && argument !== "--check") || extraArguments.length) throw new Error("Only --check is supported");
const starters = await Promise.all(getAllScaffolds().map(collectStarter));
if (argument !== "--check") await generate(starters);
await verify(starters);
