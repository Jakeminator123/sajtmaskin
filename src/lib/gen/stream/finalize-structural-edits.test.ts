// @vitest-environment node

import { transformSync } from "esbuild";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";
import { describe, expect, it, vi } from "vitest";

import { readCustomerIntentForPrompt, type CustomerStructuralEdit } from "@/lib/builder/customer-intent";
import { countUnfulfilledStructuralEdits } from "@/lib/gen/context/structural-edits";
import { prepareCustomerFormReplacement } from "@/lib/gen/context/customer-form-replacement";
import { assessFocusedIllustration, readFocusedIllustration } from "@/lib/gen/context/focused-illustration";
import type { DossierEntry } from "@/lib/gen/dossiers";
import { serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { resolveLocalImportPath } from "@/lib/gen/preview/utils";
import { prepareGeneratedProjectCandidate } from "./finalize-merge";
import { buildTurnSummaryReceipt, describeRevertedChange, TURN_SUMMARY_TECHNICAL_PREFIX } from "./turn-summary";

vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));

function code(path: string, content: string): CodeFile {
  return { path, language: "tsx", content };
}

function page(markup: string, path = "app/page.tsx", prefix = ""): CodeFile {
  return code(path, (prefix ? prefix + "\n" : "") + "export default function Page() { return " + markup + "; }");
}

function renderPage(files: CodeFile[], path = "app/page.tsx"): string {
  const sources = new Map(files.map((file) => [file.path, file.content]));
  function load(path: string): { default: ComponentType } {
    const source = sources.get(path)!;
    const { code: compiled } = transformSync(source, { loader: "tsx", jsx: "automatic", format: "cjs" });
    const compiledModule = { exports: {} as { default: ComponentType } };
    new Function("module", "exports", "require", compiled)(compiledModule, compiledModule.exports, (source: string) => {
      if (source === "react/jsx-runtime") return jsxRuntime;
      const dependency = resolveLocalImportPath(sources, path, source);
      if (!dependency) throw new Error("Missing render dependency: " + source);
      return load(dependency);
    });
    return compiledModule.exports;
  }
  return renderToStaticMarkup(createElement(load(path).default));
}

function finalize(
  previousFiles: CodeFile[],
  emittedFiles: CodeFile[],
  edit?: CustomerStructuralEdit,
  removedDossiers?: DossierEntry[],
) {
  const intent = edit ? readCustomerIntentForPrompt({
    subject: null, requested: [], excluded: [], preserve: [], references: [], structuralEdits: [edit],
  }, edit.evidence) : null;
  const structuralEdits = intent?.structuralEdits ?? [];
  const result = prepareGeneratedProjectCandidate({
    chatId: "follow-up-structural-acceptance", contentForVersion: serializeCodeProject(emittedFiles),
    resolvedScaffold: null, previousFiles, structuralEdits, removedDossiers,
  });
  const files = JSON.parse(result.filesJson) as CodeFile[];
  const receipt = buildTurnSummaryReceipt({
    generationMode: "followUp", files, previousFiles,
    rejectedStructural: result.rejectedStructural,
    unfulfilledStructuralEdits: countUnfulfilledStructuralEdits(previousFiles, files, structuralEdits),
  });
  return { files, result, html: renderPage(files), receipt };
}

const removeVideo: CustomerStructuralEdit = {
  action: "remove", kind: "video", route: "startsidan", instance: "videon",
  evidence: "Ta bort videon på startsidan", destination: null,
};

describe("exclusive homepage form replacement", () => {
  const prompt = "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +1 202 555 0147 och mejl atelje@example.org. Behåll hela sidan /kontakt precis som den är.";
  const contact = '<section id="kontakt"><h2>Kontakt</h2><form><input type="email" name="customerEmail" /><button>Skicka</button></form></section>';
  const newsletter = '<section id="nyheter"><form><input name="newsletter" /></form></section>';

  it("replaces a confirmed source range and preserves a second form on the same page", () => {
    const home = page("<main>" + contact + newsletter + "</main>", "src/app/(public)/page.js");
    const replacement = prepareCustomerFormReplacement(prompt, [home]);
    expect(replacement?.canonicalFile?.content).toContain(newsletter);
    expect(replacement?.canonicalFile?.content).not.toContain("Skicka");
    expect(replacement?.canonicalFile?.content).toContain('href="tel:+12025550147"');
    expect(replacement?.canonicalFile?.content).toContain('href="mailto:atelje@example.org"');
  });

  it.each([
    ["a second order", prompt + " Lägg till ett bildgalleri.", [page(contact)]],
    ["a contrast in a keep clause", prompt + " Behåll layouten men ändra introtexten.", [page(contact)]],
    ["an additional link-text order in a keep clause", prompt + " Behåll rubriken Kontakt och skriv Ring oss som telefonlänkens text.", [page(contact)]],
    ["an instruction about the button only", prompt.replace("kontaktformuläret", "knappen i kontaktformuläret"), [page(contact)]],
    ["ambiguous forms", prompt, [page("<main>" + contact + contact + "</main>")]],
    ["a form containing the heading", prompt, [page('<section id="kontakt"><form><h2>Kontakt</h2><input /></form></section>')]],
    ["a search form in the contact section", prompt, [page('<section id="kontakt"><form role="search" aria-label="Sök i kontaktkatalogen"><input type="search" /></form></section>')]],
    ["a homepage reused on another route", prompt, [
      page(contact),
      page("<Home />", "app/kontakt/page.tsx", 'import Home from "../page";'),
    ]],
    ["a homepage re-exported as another route", prompt, [
      page(contact),
      code("app/kontakt/page.tsx", 'export { default } from "../page";'),
    ]],
    ["a component actually shared by routes", prompt, [
      page("<Contact />", undefined, 'import Contact from "../components/contact";'),
      page("<Contact />", "app/kontakt/page.tsx", 'import Contact from "../../components/contact";'),
      page(contact, "components/contact.tsx"),
    ]],
  ])("does not synthesize a replacement for %s", (_label, order, files) => {
    expect(prepareCustomerFormReplacement(order, files)).toBeNull();
  });
});

describe("structural changes through normal project preparation and rendering", () => {
  const drawing = (title: string) => '<svg role="img" viewBox="0 0 640 360"><text x="20" y="60">' + title + '</text>' +
    '<path d="M0 0h640v360H0z" fill="none" stroke="black" />'.repeat(5) + '</svg>';
  const gallery = (selected: string, second = drawing("Forest"), third = drawing("River")) =>
    '<><section id="chosen-print"><div>' + selected + '</div></section><section id="forest">' + second +
    '</section><section id="river">' + third + '</section></>';
  const originalArt = code("components/gallery.tsx", 'export default () => ' + gallery(drawing("Harbour")) + ';');
  const galleryPage = page("<Gallery />", undefined, 'import Gallery from "../components/gallery";');
  const selectedOrder = 'Gör om denna bild så det står "New Harbour" istället.\n\n' +
    'Användarens markerade fokuspunkter i preview:\n- CSS-selector: #chosen-print > div > svg:nth-of-type(1) > path:nth-of-type(3)';
  const print = code("components/new-print.tsx", 'export default () => ' + drawing("New Harbour") + ';');
  const proposedArt = (second?: string, third?: string) => ({ ...originalArt,
    content: 'import NewPrint from "./new-print"; export default () => ' + gallery("<NewPrint />", second, third) + ';' });
  const baseGallery = [galleryPage, originalArt];

  function finalizeGallery(emittedFiles: CodeFile[], order = selectedOrder) {
    const focusedIllustration = readFocusedIllustration(order)!;
    expect(focusedIllustration).toMatchObject({ anchor: "chosen-print" });
    const result = prepareGeneratedProjectCandidate({
      chatId: "marked-artwork", contentForVersion: serializeCodeProject(emittedFiles), resolvedScaffold: null,
      previousFiles: baseGallery, focusedIllustration,
    });
    const files = JSON.parse(result.filesJson) as CodeFile[];
    const outcome = assessFocusedIllustration(focusedIllustration, baseGallery, files);
    const receipt = buildTurnSummaryReceipt({ generationMode: "followUp", files, previousFiles: baseGallery,
      rejectedStructural: result.rejectedStructural, focusedIllustration: outcome });
    return { files, receipt: receipt.fallbackSummary, outcome, html: renderPage(files) };
  }

  it("saves a mounted extraction for the selected illustration while preserving the other artwork", () => {
    const { files, html, outcome, receipt } = finalizeGallery([proposedArt(), print]);
    expect(files).toEqual([galleryPage, proposedArt(), print]);
    expect(html).toContain("New Harbour");
    expect(html).toContain('>Forest</text>');
    expect(html).toContain('>River</text>');
    expect(outcome).toBe("updated");
    expect(receipt).toMatch(/^Klart/);
  });

  it.each([
    "Byt titeln på den markerade bilden till Ny titel.",
    'Gör om denna bild så det står "Harbour" istället.',
    "Ändra stilen på den markerade bilden.",
  ])("does not certify a comment-only change for %s", (request) => {
    const saved = { ...originalArt, content: originalArt.content.replace(">Harbour</text>", ">{/* layout note */}Harbour</text>") };
    const order = request + selectedOrder.slice(selectedOrder.indexOf("\n\n"));
    const { files, html, outcome, receipt } = finalizeGallery([saved], order);
    expect(files).toContainEqual(saved);
    expect(html).toBe(renderPage(baseGallery));
    expect(outcome).toBe("unverified");
    expect(receipt).not.toMatch(/^Klart/);
    expect(receipt).toContain("Jag kunde inte bekräfta den beställda ändringen av den markerade illustrationen.");
  });

  it("keeps a style change unverified and rejects a different title that starts with the requested words", () => {
    const saved = { ...originalArt, content: originalArt.content.replace(drawing("Harbour"),
      drawing("Harbour").replace('stroke="black"', 'stroke="blue"')) };
    const order = "Ändra stilen på den markerade bilden." + selectedOrder.slice(selectedOrder.indexOf("\n\n"));
    const style = finalizeGallery([saved], order);
    expect(style.html).toContain('stroke="blue"');
    expect(style.outcome).toBe("unverified");

    const wrongTitle = finalizeGallery([proposedArt(), { ...print, content: print.content.replace("New Harbour", "New Harbours") }]);
    expect(wrongTitle.files).toEqual(baseGallery);
    expect(wrongTitle.receipt).not.toMatch(/^Klart/);
  });

  it("confirms a selected illustration forwarded as JSX children, and refuses a component that ignores the children", () => {
    const wrapper = code("components/print-trigger.tsx", 'export default function Trigger({ children }: { children: unknown }) { return <button>{children}</button>; }');
    const proposal = { ...originalArt, content: 'import Trigger from "./print-trigger"; export default () => ' +
      gallery('<Trigger>' + drawing("New Harbour") + '</Trigger>') + ';' };
    const order = selectedOrder.replace('Gör om denna bild så det står "New Harbour" istället.',
      'Byt den tryckta titeln på det markerade omslaget till ’New Harbour’.');
    const accepted = finalizeGallery([proposal, wrapper], order);
    expect(accepted.html).toContain('<button>');
    expect(accepted.html).toContain('>New Harbour</text>');
    expect(accepted.outcome).toBe("updated");

    const broken = finalizeGallery([proposal, { ...wrapper, content: wrapper.content.replace("{children}</button>", "x</button>") }], order);
    expect(broken.files).toEqual(baseGallery);
    expect(broken.html).toContain('>Harbour</text>');
    expect(broken.outcome).toBe("unchanged");
  });

  it("rejects unrelated artwork drift, drops the now unused helper and keeps an independent edit", () => {
    const contact = page("<h1>Kontakta oss</h1>", "app/contact/page.tsx");
    const { files, html, outcome, receipt } = finalizeGallery([proposedArt(drawing("Overwritten forest"), ""), print, contact]);
    expect(files).toEqual([contact, galleryPage, originalArt]);
    expect(html).toContain('>Forest</text>');
    expect(html).toContain('>River</text>');
    expect(html).not.toContain("New Harbour");
    expect(outcome).toBe("unchanged");
    expect(receipt).not.toMatch(/^Klart/);
    expect(receipt).toContain("Den markerade illustrationen är kvar som den var.");
    expect(receipt).not.toContain("new-print.tsx till");
    const helperOnly = finalizeGallery([print]);
    expect(helperOnly.files).toEqual(baseGallery);
    expect(helperOnly.receipt).not.toMatch(/^Klart/);
  });

  it("keeps a helper with a surviving consumer and keeps interaction unverified until observed", () => {
    const separateConsumer = page("<NewPrint />", "app/contact/page.tsx", 'import NewPrint from "../../components/new-print";');
    const rejected = finalizeGallery([proposedArt("", ""), print, separateConsumer]);
    expect(rejected.files).toContainEqual(print);
    expect(rejected.files).toContainEqual(separateConsumer);
    expect(rejected.html).not.toContain("New Harbour");
    expect(rejected.outcome).toBe("unchanged");
    const interactiveOrder = selectedOrder.replace("istället.", "istället och gör den interaktiv.");
    const { outcome, receipt } = finalizeGallery([proposedArt(), print], interactiveOrder);
    expect(outcome).toBe("interaction_unverified");
    expect(receipt).toContain("Interaktionen är ännu obekräftad.");
  });

  it("saves the requested new H1 together with the requested video removal", () => {
    const before = page('<main><h1>Välkommen</h1><video src="/intro.mp4" /></main>');
    const proposal = page("<main><h1>Sommarkväll vid kajen</h1></main>");
    const { files, result, html, receipt } = finalize([before], [proposal], removeVideo);
    expect(files).toEqual([proposal]);
    expect(result.rejectedStructural).toEqual([]);
    expect(html).toContain("<h1>Sommarkväll vid kajen</h1>");
    expect(html).not.toContain("<video");
    expect(receipt.outcomeSummary).toBeNull();
  });

  it("replaces a named contact form with the visible ordered email and phone", () => {
    const before = page('<main><section id="kontakt"><h2>Kontakt</h2><form><input name="email" /></form></section></main>');
    const proposal = page('<main><section id="kontakt"><h2>Kontakt</h2><p>031-123 45 67</p><p>kontakt@example.se</p></section></main>');
    const contact = "telefonnummer 031-123 45 67 och mejl kontakt@example.se";
    const { files, html, receipt } = finalize([before], [proposal], {
      action: "replace", kind: "form", route: null, instance: "formuläret",
      evidence: "Ersätt formuläret med " + contact, destination: contact,
    });
    expect(files).toEqual([proposal]);
    expect(html).toContain("031-123 45 67");
    expect(html).toContain("kontakt@example.se");
    expect(html).not.toContain("<form");
    expect(receipt.outcomeSummary).toBeNull();
  });

  it.each([
    ['src={heroPhoto}', "/kaj.jpg"],
    ['srcSet="/small.jpg 1x, /large.jpg 2x"', "/small.jpg 1x, /large.jpg 2x"],
    ['src="https://images.example.test/photo"', "https://images.example.test/photo"],
    ['src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"', "data:image/gif;base64,"],
  ])("saves a still image in the 3D hero section with %s", (source, renderedSource) => {
    const before = page('<main><section id="hero"><canvas aria-label="3D-modell" /></section></main>');
    const proposal = page('<main><section id="hero"><img ' + source + ' alt="Kajen i kvällsljus" /></section></main>',
      undefined, 'const heroPhoto = "/kaj.jpg";');
    const { files, html, receipt } = finalize([before], [proposal], {
      action: "replace", kind: "visual-3d", route: null, instance: "3D-öppningen",
      evidence: "Byt 3D-öppningen till en stillbild", destination: "stillbild",
    });
    expect(files).toEqual([proposal]);
    expect(html).toMatch(/<img [^>]+alt="Kajen i kvällsljus"/);
    expect(html).toContain(renderedSource);
    expect(html).not.toContain("<canvas");
    expect(receipt.outcomeSummary).toBeNull();
  });

  it("allows a still photo to replace one scene including its imported physics child", () => {
    const before = page('<main><section id="hero"><Canvas><Scene /></Canvas></section><section id="gallery"><Canvas><OtherScene /></Canvas></section></main>',
      undefined, 'import Scene from "@/components/scene"; import OtherScene from "@/components/other-scene"; const Canvas = "canvas";');
    const scene = page('<Physics><span>Hero physics</span></Physics>', "components/scene.tsx", 'const Physics = "div";');
    const otherScene = page('<Physics><span>Gallery physics</span></Physics>', "components/other-scene.tsx", 'const Physics = "div";');
    const photo = '<img src="/kaj.jpg" alt="Kajen i kvällsljus" />';
    const gallery = '<section id="gallery"><Canvas><OtherScene /></Canvas></section>';
    const candidate = page('<main><section id="hero">' + photo + '</section>' + gallery + '</main>',
      undefined, 'import OtherScene from "@/components/other-scene"; const Canvas = "canvas";');
    const edit = {
      action: "replace", kind: "visual-3d", route: null, instance: "hero",
      evidence: "Byt 3D-scenen i hero till en stillbild", destination: "stillbild",
    } as const;
    const result = finalize([before, scene, otherScene], [candidate], edit);
    expect(result.html).toContain(photo.slice(0, -3));
    expect(result.html).toContain("Gallery physics");
    expect(result.html).not.toContain("Hero physics");
    expect(result.receipt.outcomeSummary).toBeNull();
    const dropBoth = page('<main><section id="hero">' + photo + '</section></main>');
    expect(finalize([before, scene, otherScene], [dropBoth], edit).html).toContain("Gallery physics");
  });

  it.each([
    ['<img id="hero-photo" src="" alt="Kajen" />', ""],
    ['<img id="hero-photo" alt="Kajen" />', ""],
    ['<img id="hero-photo" src="#" alt="Kajen" />', ""],
    ['<img id="hero-photo" src="" srcSet="," alt="Kajen" />', ""],
    ['<img id="hero-photo" srcSet="/kaj.jpg 2q" alt="Kajen" />', ""],
    ['<Image id="hero-photo" src="/kaj.jpg" />', 'function Image() { return <span>Ingen bild</span>; }'],
  ])("keeps the existing 3D scene when %s cannot render a replacement photo", (image, prefix) => {
    const before = page('<main><section id="hero"><canvas aria-label="3D-modell" /></section></main>');
    const proposal = page('<main><section id="hero">' + image + '</section></main>', undefined, prefix);
    const { files, html, receipt } = finalize([before], [proposal], {
      action: "replace", kind: "visual-3d", route: null, instance: "3D-öppningen",
      evidence: "Byt 3D-öppningen till en stillbild", destination: "stillbild",
    });
    expect(files).toEqual([before]);
    expect(html).toContain("<canvas");
    expect(receipt.outcomeSummary).toContain("återstår att rätta");
  });

  it("finds the existing 3D scene loaded through Next dynamic in the current route", () => {
    const scene = page('<canvas aria-label="3D-modell" />', "components/old-scene.tsx");
    const before = page('<main><section id="hero"><HeroScene /></section></main>', undefined,
      'import dynamic from "next/dynamic";\nconst HeroScene = dynamic(() => import("@/components/old-scene"), { ssr: false });');
    const proposal = page('<main><section id="hero"><img src="/kaj.jpg" alt="Kajen" /></section></main>');
    const { html, receipt } = finalize([before, scene], [proposal], {
      action: "replace", kind: "visual-3d", route: null, instance: "hero",
      evidence: "Byt ut 3D i hero mot en stillbild", destination: "stillbild",
    });
    expect(html).toContain('<img src="/kaj.jpg"');
    expect(receipt.outcomeSummary).toBeNull();
  });

  it("follows a controlled form extraction into a rendered subcomponent", () => {
    const markup = '<form><input name="customerEmail" /><button>Skicka</button></form>';
    const before = page("<main><h1>Kontakt</h1>" + markup + "</main>");
    const component = page(markup, "components/contact-form.tsx");
    const proposal = page("<main><h1>Kontakt</h1><ContactForm /></main>", undefined,
      'import ContactForm from "@/components/contact-form";');
    const { files, html, receipt } = finalize([before], [component, proposal], {
      action: "move", kind: "form", route: null, instance: null,
      evidence: "Flytta formuläret till en underkomponent", destination: "underkomponent",
    });
    expect(files).toEqual([proposal, component]);
    expect(html).toContain("<form>");
    expect(html).toContain('name="customerEmail"');
    expect(html).toContain("Skicka");
    expect(receipt.outcomeSummary).toBeNull();
  });

  it("keeps a second video when a candidate drops it together with the ordered first one", () => {
    const before = page('<main><h1>Före</h1><section id="intro"><video src="/intro.mp4" /></section>' +
      '<section id="trailer"><video src="/trailer.mp4" /></section></main>');
    const oldContact = page("<main><h1>Gammal kontaktrubrik</h1></main>", "app/kontakt/page.tsx");
    const newContact = page("<main><h1>Kontakta oss</h1></main>", oldContact.path);
    const proposal = page("<main><h1>Ny titel</h1></main>");
    const { files, html, result, receipt } = finalize([before, oldContact], [newContact, proposal], {
      ...removeVideo, instance: "intro", evidence: "Ta bort intro-videon på startsidan",
    });
    expect(files).toEqual([newContact, before]);
    expect(html).toContain("/intro.mp4");
    expect(html).toContain("/trailer.mp4");
    expect(html).toContain("<h1>Före</h1>");
    expect(renderPage(files, oldContact.path)).toContain("Kontakta oss");
    expect(result.rejectedStructural).toEqual([{
      file: "app/page.tsx", droppedElements: [{ kind: "video", label: "<video> element" }],
    }]);
    expect(receipt.fallbackSummary).toContain("Jag utelämnade ändringarna i page.tsx");
    expect(receipt.outcomeSummary).toContain("Jag sparade de delar av ändringen som kunde genomföras.");
    expect(receipt.outcomeSummary).toContain("återstår att rätta");
  });

  it("accepts removing only the specified video with two instances of the same kind", () => {
    const trailer = '<section id="trailer"><video src="/trailer.mp4" /></section>';
    const before = page('<main><h1>Före</h1><section id="intro"><video src="/intro.mp4" /></section>' + trailer + "</main>");
    const proposal = page("<main><h1>Ny titel</h1>" + trailer + "</main>");
    const { files, html, result } = finalize([before], [proposal], {
      ...removeVideo, instance: "intro", evidence: "Ta bort intro-videon på startsidan",
    });
    expect(files).toEqual([proposal]);
    expect(html).toContain("/trailer.mp4");
    expect(html).not.toContain("/intro.mp4");
    expect(result.rejectedStructural).toEqual([]);
  });

  it("keeps an ordinary source change when two videos remain in separate sections", () => {
    const before = page('<main><h1>Gamla rubriken</h1><section id="hero"><video src="/old.mp4" /></section><section id="tour"><video src="/tour.mp4" /></section></main>');
    const proposal = page('<main><h1>Nya rubriken</h1><section id="hero"><video src="/new.mp4" /></section><section id="tour"><video src="/tour.mp4" /></section></main>');
    const { files, html, receipt } = finalize([before], [proposal]);
    expect(files).toEqual([proposal]);
    expect(html).toContain("Nya rubriken");
    expect(html).toContain('src="/new.mp4"');
    expect(html).toContain('src="/tour.mp4"');
    expect(receipt.outcomeSummary).toBeNull();
  });

  it.each(["page", "sibling"])("retains a rendered form moved to the %s during an ordinary edit", (destination) => {
    const form = '<form aria-label="Kontakt"><input name="email" /></form>';
    const previousPage = page('<main><h1>Gamla rubriken</h1><Contact /></main>', undefined,
      'import Contact from "@/components/contact";');
    const previousContact = page(form, "components/contact.tsx");
    const sibling = page(form, "components/customer-contact.tsx");
    const proposal = destination === "page" ? page('<main><h1>Nya rubriken</h1>' + form + '</main>') :
      page('<main><h1>Nya rubriken</h1><CustomerContact /></main>', undefined,
        'import CustomerContact from "@/components/customer-contact";');
    const { html, receipt } = finalize([previousPage, previousContact],
      destination === "page" ? [proposal] : [proposal, sibling]);
    expect(html).toContain("Nya rubriken");
    expect(html).toContain('<form aria-label="Kontakt"');
    expect(receipt.outcomeSummary).toBeNull();
  });

  it("unmounts the selected instance and preserves the same component on a different route", () => {
    const component = page('<video src="/delad.mp4" />', "components/shared-video.tsx");
    const shared = 'import SharedVideo from "@/components/shared-video";';
    const before = page("<main><SharedVideo /></main>", undefined, shared);
    const other = page("<main><SharedVideo /></main>", "app/om/page.tsx", shared);
    const proposal = page("<main><h1>Bytt</h1></main>");
    const dossier: DossierEntry = {
      id: "shared-video", class: "soft", label: "Delad video", capability: "video-embed",
      summary: "Video som används på två sidor", defaultForCapability: false, codeFidelity: "verbatim",
      complexity: "simple", files: [{ path: component.path, role: "shared" }], lastVerified: "2026-12-01",
    };
    const { files, html, receipt } = finalize([before, other, component], [proposal], removeVideo, [dossier]);
    expect(html).not.toContain("/delad.mp4");
    expect(renderPage(files, other.path)).toContain("/delad.mp4");
    expect(receipt.outcomeSummary).toBeNull();
  });

  it("keeps the shared component when an edit for one route would remove it on both", () => {
    const component = page('<video src="/delad.mp4" />', "components/shared-video.tsx");
    const shared = 'import SharedVideo from "@/components/shared-video";';
    const before = page("<main><SharedVideo /></main>", undefined, shared);
    const other = page("<main><SharedVideo /></main>", "app/om/page.tsx", shared);
    const proposal = page("<p>Video borttagen</p>", component.path);
    const { files, html, receipt } = finalize([before, other, component], [proposal], removeVideo);
    expect(html).toContain("/delad.mp4");
    expect(renderPage(files, other.path)).toContain("/delad.mp4");
    expect(receipt.outcomeSummary).toContain("återstår att rätta");
  });

  it("keys identical rendered component calls on the same route by their sections", () => {
    const component = page('<video src="/delad.mp4" />', "components/shared-video.tsx");
    const shared = 'import SharedVideo from "@/components/shared-video";';
    const intro = '<section id="intro"><SharedVideo /></section>';
    const trailer = '<section id="trailer"><SharedVideo /></section>';
    const before = page("<main>" + intro + trailer + "</main>", undefined, shared);
    const order = { ...removeVideo, instance: "intro-videon", evidence: "Ta bort intro-videon på startsidan" };
    const wrong = finalize([before, component], [page("<main>" + intro + "</main>", undefined, shared)], order);
    expect(wrong.html).toContain('<section id="trailer"><video');
    expect(wrong.receipt.outcomeSummary).toContain("återstår att rätta");
    const right = finalize([before, component], [page("<main>" + trailer + "</main>", undefined, shared)], order);
    expect(right.html).toContain('<section id="trailer"><video');
    expect(right.html).not.toContain('id="intro"');
    expect(right.receipt.outcomeSummary).toBeNull();
  });

  it("does not mistake an unused form component for a completed move", () => {
    const markup = '<form><input name="email" /></form>';
    const before = page(markup);
    const unused = page(markup, "components/unused.tsx");
    const proposal = page("<main><h1>Kontakt</h1></main>");
    const { html, receipt } = finalize([before], [unused, proposal], {
      action: "move", kind: "form", route: null, instance: null,
      evidence: "Flytta formuläret till en underkomponent", destination: "underkomponent",
    });
    expect(html).toContain("<form>");
    expect(receipt.outcomeSummary).toContain("återstår att rätta");
  });

  it("uses the section ID when two identical videos share a CSS class", () => {
    const video = (id: string) => '<section id="' + id + '" className="media"><video src="/shared.mp4" /></section>';
    const before = page("<main>" + video("trailer") + video("intro") + "</main>");
    const edit = { ...removeVideo, instance: "intro", evidence: "Ta bort intro-videon på startsidan" };
    const wrong = finalize([before], [page("<main>" + video("intro") + "</main>")], edit);
    expect(wrong.files).toEqual([before]);
    expect(wrong.html).toContain('id="trailer"');
    expect(wrong.receipt.outcomeSummary).toContain("återstår att rätta");
    const right = finalize([before], [page("<main>" + video("trailer") + "</main>")], edit);
    expect(right.html).toContain('id="trailer"');
    expect(right.html).not.toContain('id="intro"');
    expect(right.receipt.outcomeSummary).toBeNull();
  });

  it("requires the moved child to render from the route's actual export", () => {
    const form = '<form><input name="email" /></form>';
    const before = page(form);
    const child = page(form, "components/child.tsx");
    const prefix = 'import Child from "@/components/child";\nfunction Wrapper() { return <Child />; }';
    const conditions = prefix + '\nconst disabled = false as const;\nconst enabled = !disabled;\nconst panel = enabled && <Wrapper />;\nconst unknown = Boolean(0);';
    const edit: CustomerStructuralEdit = {
      action: "move", kind: "form", route: null, instance: null, destination: "underkomponent",
      evidence: "Flytta formuläret till en underkomponent",
    };
    for (const markup of ["<main>Tom</main>", "<main>{false && <Wrapper />}</main>", "<main hidden><Wrapper /></main>"]) {
      const wrong = finalize([before], [page(markup, undefined, prefix), child], edit);
      expect(wrong.files).toContainEqual(before);
      expect(wrong.html).toContain("<form>");
      expect(wrong.receipt.outcomeSummary).toContain("återstår att rätta");
    }
    for (const expression of ["(false) && <Wrapper />", "disabled && <Wrapper />", "unknown && <Wrapper />", "true || <Wrapper />"]) {
      const proposal = page("<main>{" + expression + "}</main>", undefined, conditions);
      expect(renderPage([proposal, child])).not.toContain("<form>");
      const wrong = finalize([before], [proposal, child], edit);
      expect(wrong.files).toContainEqual(before);
      expect(wrong.receipt.outcomeSummary).toContain("återstår att rätta");
    }
    const shadowed = code("app/page.tsx", conditions + '\nconst display = disabled;\nexport default function Page() {\n  const disabled = true;\n  return <main>{display && <Wrapper />}</main>;\n}');
    expect(renderPage([shadowed, child])).not.toContain("<form>");
    expect(finalize([before], [shadowed, child], edit).receipt.outcomeSummary).toContain("återstår att rätta");
    const earlyExit = code("app/page.tsx", conditions + '\nexport default function Page() {\n  if (!disabled) return null;\n  return <main><Wrapper /></main>;\n}');
    expect(renderPage([earlyExit, child])).toBe("");
    expect(finalize([before], [earlyExit, child], edit).receipt.outcomeSummary).toContain("återstår att rätta");
    for (const markup of ["<main><Wrapper /></main>", "<main>{panel}</main>", "<main>{disabled ? null : <Wrapper />}</main>"]) {
      const right = finalize([before], [page(markup, undefined, conditions), child], edit);
      expect(right.html).toContain("<form>");
      expect(right.receipt.outcomeSummary).toBeNull();
    }
  });

  it("protects a form which can render and does not certify uncertain replacement details", () => {
    const prefix = "const featureEnabled = Boolean(1);";
    const edit: CustomerStructuralEdit = {
      action: "replace", kind: "form", route: null, instance: null, destination: "telefonnummer och mejl",
      evidence: "Ersätt formuläret med telefonnummer och mejl",
    };
    const before = page('<section id="kontakt">{featureEnabled && <form><input name="email" /></form>}</section>', undefined, prefix);
    const maybe = page('<section id="kontakt">{featureEnabled && <div><p>031-123 45 67</p><p>kontakt@example.se</p></div>}</section>', undefined, prefix);
    const certain = page('<section id="kontakt"><p>031-123 45 67</p><p>kontakt@example.se</p></section>');
    const uncertainResult = finalize([before], [maybe], edit);
    expect(uncertainResult.html).toContain("<form>");
    expect(uncertainResult.receipt.outcomeSummary).toContain("återstår att rätta");
    const certainResult = finalize([before], [certain], edit);
    expect(certainResult.html).toContain("kontakt@example.se");
    expect(certainResult.html).not.toContain("<form>");
    expect(certainResult.receipt.outcomeSummary).toBeNull();
  });

  it("does not treat hidden attributes or ARIA as removal of a video from source", () => {
    const before = page('<main><video controls src="/welcome.mp4" /></main>');
    for (const attr of ["hidden={(false)}", "hidden={Boolean(0)}", 'aria-hidden="true"', "hidden"]) {
      const proposed = page('<main><video ' + attr + ' controls src="/welcome.mp4" /></main>');
      const result = finalize([before], [proposed], removeVideo);
      expect(result.html).toContain("<video");
      expect(result.receipt.outcomeSummary).toContain("återstår att rätta");
      if (attr !== "hidden") expect(result.html).not.toContain(' hidden=""');
    }
  });

  it("requires a visibly mounted component to complete the ordered move", () => {
    const form = '<form><input name="email" /></form>';
    const before = page(form);
    const child = page(form, "components/child.tsx");
    const prefix = 'import Child from "@/components/child"; const maybeStyle = { display: "none" };';
    const edit: CustomerStructuralEdit = {
      action: "move", kind: "form", route: null, instance: null, destination: "underkomponent",
      evidence: "Flytta formuläret till en underkomponent",
    };
    for (const ancestor of ['style={{ display: "none" }}', 'className="hidden"', "style={maybeStyle}"]) {
      const proposed = page("<main><div " + ancestor + "><Child /></div></main>", undefined, prefix);
      const result = finalize([before], [proposed, child], edit);
      expect(result.files).toContainEqual(before);
      expect(result.receipt.outcomeSummary).toContain("återstår att rätta");
    }
    const proposed = page('<main><div style={{ display: "block" }}><Child /></div></main>', undefined, prefix);
    const result = finalize([before], [proposed, child], edit);
    expect(result.html).toContain("<form>");
    expect(result.receipt.outcomeSummary).toBeNull();
  });

  it("counts replacement text only in a reachable and visible branch", () => {
    const before = page('<section id="kontakt"><form><input name="email" /></form></section>');
    const edit: CustomerStructuralEdit = {
      action: "replace", kind: "form", route: null, instance: null, destination: "telefonnummer och mejl",
      evidence: "Ersätt formuläret med telefonnummer och mejl",
    };
    const contact = "031-123 45 67 kontakt@example.se";
    const prefix = "const enabled = !false; const uncertain = Boolean(0);";
    for (const test of ["false", "(false)", "uncertain"]) {
      const proposed = page('<section id="kontakt"><div>{' + test + ' && <>' + contact + '</>}</div></section>', undefined, prefix);
      expect(renderPage([proposed])).not.toContain(contact);
      const result = finalize([before], [proposed], edit);
      expect(result.html).toContain("<form>");
      expect(result.receipt.outcomeSummary).toContain("återstår att rätta");
    }
    const hidden = page('<section id="kontakt"><div style={{ display: "none" }}>' + contact + '</div></section>');
    expect(finalize([before], [hidden], edit).receipt.outcomeSummary).toContain("återstår att rätta");
    const visible = page('<section id="kontakt"><div>{enabled && <>' + contact + '</>}</div></section>', undefined, prefix);
    const result = finalize([before], [visible], edit);
    expect(result.html).toContain(contact);
    expect(result.html).not.toContain("<form>");
    expect(result.receipt.outcomeSummary).toBeNull();
  });

  it("requires new contact details at the form even when its footer already has both", () => {
    const form = '<form><input name="email" /></form>';
    const details = '<p>031-123 45 67</p><p>kontakt@example.se</p>';
    const footer = "<footer>" + details + "</footer>";
    const before = page("<main>" + form + footer + "</main>");
    const edit: CustomerStructuralEdit = {
      action: "replace", kind: "form", route: null, instance: null, destination: "telefonnummer och mejl",
      evidence: "Ersätt formuläret med telefonnummer och mejl",
    };
    const wrong = finalize([before], [page("<main>" + footer + "</main>")], edit);
    expect(wrong.files).toEqual([before]);
    expect(wrong.html).toContain("<form>");
    expect(wrong.receipt.outcomeSummary).toContain("återstår att rätta");
    const right = finalize([before], [page("<main>" + details + footer + "</main>")], edit);
    expect(right.html).toContain("<main>" + details);
    expect(right.html).not.toContain("<form>");
    expect(right.receipt.outcomeSummary).toBeNull();
  });

  it("reports an incomplete replacement and keeps the original form", () => {
    const before = page('<form><input name="email" /></form>');
    const proposal = page('<main><p>kontakt@example.se</p></main>');
    const { html, receipt } = finalize([before], [proposal], {
      action: "replace", kind: "form", route: null, instance: null,
      evidence: "Ersätt formuläret med telefonnummer och mejl", destination: "telefonnummer och mejl",
    });
    expect(html).toContain("<form>");
    expect(receipt.outcomeSummary).toContain("återstår att rätta");
  });

  it("rejects a grounded quote when it says to keep the element", () => {
    const before = page('<video src="/intro.mp4" />');
    const proposal = page("<main>Ny text</main>");
    const { html, receipt } = finalize([before], [proposal], {
      ...removeVideo, evidence: "Ta inte bort videon på startsidan",
    });
    expect(html).toContain("<video");
    expect(receipt.outcomeSummary).toContain("återstår att rätta");
  });

  it("rejects a quote that orders removing a caption rather than the video", () => {
    const before = page('<video src="/intro.mp4" />');
    const proposal = page("<main>Ny text</main>");
    const { html, receipt } = finalize([before], [proposal], {
      ...removeVideo, evidence: "Ta bort texten under videon på startsidan",
    });
    expect(html).toContain("<video");
    expect(receipt.outcomeSummary).toContain("återstår att rätta");
  });
});

// Nattbyggena 2026-12-09 (spår O). Vakten backade hela följdändringen, men
// chatten kallade den sparade kopian av basversionen «klar». Fixturerna har
// samma form som de verkliga filerna och ger exakt samma vaktsignatur som
// serverloggen: bygge 1 (f215d840) och bygge 27 (b63a7ed8).
describe("a follow-up the guard reverts completely", () => {
  const demoForm = code("components/demo-form.tsx",
    "export default function DemoForm({ kind }: { kind: string }) {\n" +
    '  return <form data-kind={kind}><input name="namn" /><button>Skicka</button></form>;\n}');
  const contactSection = (rows: string, withForm: boolean) => code("components/contact-section.tsx",
    'import DemoForm from "./demo-form";\n' +
    'export default function ContactSection() { return <section id="kontakt"><h2>Kontakt</h2>' + rows +
    (withForm ? '<DemoForm kind="contact" />' : "") + "</section>; }");
  const home = (rows: string) => page(
    "<main><h1>Café vid kanalen</h1>" + rows + '<DemoForm kind="booking" /><ContactSection /></main>',
    "app/page.tsx",
    'import ContactSection from "../components/contact-section";\nimport DemoForm from "../components/demo-form";',
  );
  const contactPage = page("<ContactSection />", "app/contact/page.tsx",
    'import ContactSection from "../../components/contact-section";');
  const menuRows = "<ul><li>Från köket: Rätt anges senare</li><li>Från caféet: Produkt anges senare</li></ul>";
  const contactRows = "<ul><li>Telefon: anges senare</li><li>E-post: anges senare</li></ul>";
  const cafe = [home(menuRows), contactSection(contactRows, true), contactPage, demoForm];

  const survey = code("components/survey-illustrations.tsx",
    'export function SurveyMap() { return <svg role="img" viewBox="0 0 640 360">' +
    '<path d="M0 0h640v360H0z" fill="none" stroke="black" />'.repeat(5) + "</svg>; }");
  const hero = (withArt: boolean) => page(
    '<main><section id="hero"><h1>Drönarburen laserskanning</h1><a href="/offert">Be om en offert</a>' +
    (withArt ? "<SurveyMap />" : "") + "</section></main>",
    "app/page.tsx",
    withArt ? 'import { SurveyMap } from "../components/survey-illustrations";' : "",
  );
  const drone = [hero(true), survey];

  const mainText = (summary: string | null) => (summary ?? "").split(`\n\n${TURN_SUMMARY_TECHNICAL_PREFIX}`)[0];

  it("bygge 1: says why nothing changed when the rows edit also dropped the contact form", () => {
    const { files, result, receipt } = finalize(cafe, [home(""), contactSection("", false)]);
    // Samma ordning som telemetrin i DEV: page.tsx backades bara för att den
    // importerar contact-section.tsx, som tappade formuläret på / och /contact.
    expect(result.rejectedStructural).toEqual([
      { file: "app/page.tsx", droppedElements: [] },
      { file: "components/contact-section.tsx", droppedElements: [{ kind: "form", label: "form" }, { kind: "form", label: "form" }] },
    ]);
    expect(new Set(files.map(({ path, content }) => `${path}\n${content}`)))
      .toEqual(new Set(cafe.map(({ path, content }) => `${path}\n${content}`)));
    const reverted = describeRevertedChange({ files, previousFiles: cafe, rejectedStructural: result.rejectedStructural });
    expect(reverted).toEqual({
      reason: "Ändringsskyddet stoppade den eftersom den tog bort ett formulär, och jag kunde inte bekräfta att du bad om det.",
    });
    const main = mainText(receipt.fallbackSummary);
    expect(main).toContain("Jag kunde inte genomföra ändringen. Sajten är kvar som förut.");
    expect(main).toContain(reverted!.reason);
    expect(main).toContain("Säg till om du vill att jag försöker på ett annat sätt.");
    expect(main).not.toMatch(/\.tsx|Klart|Förhandsvisningen/);
    expect(receipt.fallbackSummary).toContain(`${TURN_SUMMARY_TECHNICAL_PREFIX} Återställda filer: page.tsx och contact-section.tsx.`);
    expect(receipt.outcomeSummary).toContain(reverted!.reason);
  });

  it("bygge 1, control: the same rows edit that keeps the form is saved and not called reverted", () => {
    const { files, result, receipt } = finalize(cafe, [home(""), contactSection("", true)]);
    expect(result.rejectedStructural).toEqual([]);
    expect(describeRevertedChange({ files, previousFiles: cafe, rejectedStructural: result.rejectedStructural })).toBeNull();
    expect(receipt.fallbackSummary).toContain("Klart — jag har sparat en ny version av sajten.");
  });

  it("bygge 27: says why nothing changed when the hero illustration was removed", () => {
    const { files, result, receipt } = finalize(drone, [hero(false)]);
    expect(result.rejectedStructural).toEqual([
      { file: "app/page.tsx", droppedElements: [{ kind: "svg-block", label: "inline SVG illustration" }] },
    ]);
    const reverted = describeRevertedChange({ files, previousFiles: drone, rejectedStructural: result.rejectedStructural });
    expect(reverted?.reason).toBe(
      "Ändringsskyddet stoppade den eftersom den tog bort en illustration, och jag kunde inte bekräfta att du bad om det.",
    );
    const main = mainText(receipt.fallbackSummary);
    expect(main).toContain("Jag kunde inte genomföra ändringen.");
    expect(main).toContain(reverted!.reason);
    expect(main).not.toContain("page.tsx");
    expect(receipt.fallbackSummary).toContain("Återställda filer: page.tsx.");
  });

  it("keeps the old wording when the guard reverted only part of the change", () => {
    const contact = page("<main><h1>Gammal kontaktrubrik</h1></main>", "app/kontakt/page.tsx");
    const { files, result, receipt } = finalize([...drone, contact],
      [hero(false), page("<main><h1>Kontakta oss</h1></main>", contact.path)]);
    expect(result.rejectedStructural).toHaveLength(1);
    expect(describeRevertedChange({ files, previousFiles: [...drone, contact], rejectedStructural: result.rejectedStructural }))
      .toBeNull();
    expect(receipt.fallbackSummary).toContain("Jag sparade de delar av ändringen som kunde genomföras.");
    expect(receipt.fallbackSummary).toContain("Jag utelämnade ändringarna i page.tsx");
  });
});

// Granskningen av #2176 (F5): en punkt med «rätt fil, osäker rad» har en säker fil.
it("readFocusedIllustration tar filen ur en Källfil med osäker rad", () => {
  const order = (source: string) => 'Gör om denna bild så det står "Ny hamn".\n\n' +
    "Användarens markerade fokuspunkter i preview:\n- CSS-selector: #tryck > svg:nth-of-type(1)\n  - Källfil: " + source;
  expect(readFocusedIllustration(order("components/gallery.tsx:12"))?.path).toBe("components/gallery.tsx");
  expect(readFocusedIllustration(order("components/gallery.tsx (osäker rad: en av raderna 12, 30)"))?.path)
    .toBe("components/gallery.tsx");
  expect(readFocusedIllustration(order("components/gallery.tsx (något annat)"))?.path).toBeUndefined();
});
