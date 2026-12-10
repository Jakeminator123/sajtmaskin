import { load, type CheerioAPI } from "cheerio";
import { buildCompleteProject } from "@/lib/gen/export/project-scaffold";
import type { CodeFile } from "@/lib/gen/parser";
import { renderQuickSiteHtml, type QuickSite } from "./quick-site";

/** One of the draft's photographs as the builder's version stores it. */
export type QuickDraftPhoto = {
  /** The address the page uses, such as `/bilder/foto-1.webp`. */
  src: string;
  alt: string;
  /** The ordinary image file under `public/`. */
  file: CodeFile;
};

/**
 * The page's photographs in the page's order (the hero's first, then the
 * offer's) as files, with each `<img>` pointed at its file. Themed drafts have none.
 */
function takeDraftPhotos($: CheerioAPI): QuickDraftPhoto[] {
  const photos: QuickDraftPhoto[] = [];
  $("body img").each((index, element) => {
    const photo = $(element);
    const data = /^data:image\/webp;base64,([A-Za-z0-9+/=]+)$/.exec(photo.attr("src") ?? "");
    if (!data) throw new Error("Bilden saknas i det förberedda sajtförslaget.");
    const src = `/bilder/foto-${index + 1}.webp`;
    photos.push({
      src,
      alt: photo.attr("alt") ?? "",
      file: { path: `public${src}`, language: "binary", content: `base64:${data[1]}` },
    });
    photo.attr("src", src);
  });
  return photos;
}

/**
 * The draft's photographs exactly as `buildQuickBuilderFiles` stores them in
 * the chat's first version. The campaign's first build carries the same files
 * (`campaign-first-build-phase.ts`).
 */
export function quickDraftPhotos(site: QuickSite): QuickDraftPhoto[] {
  return takeDraftPhotos(load(renderQuickSiteHtml(site)));
}

/** Materialize the reviewed page as editable JSX, CSS and ordinary image files. */
export function buildQuickBuilderFiles(site: QuickSite): CodeFile[] {
  const $ = load(renderQuickSiteHtml(site));
  const files: CodeFile[] = takeDraftPhotos($).map(({ file }) => file);
  $("body [class]").each((_index, element) => {
    element.attribs.className = element.attribs.class;
    delete element.attribs.class;
  });
  // The only markup comes from our renderer, which HTML-escapes every company
  // string. Keep literal braces as text when moving those strings into JSX.
  // Serialize the parsed nodes with JSX void tags and readable Swedish text.
  const output = { xmlMode: false, selfClosingTags: true, encodeEntities: "utf8" } as const;
  const markup = $.html($("body").contents().toArray(), { xml: output })
    .replaceAll("{", "&#123;")
    .replaceAll("}", "&#125;")
    .replace(/></g, ">\n<")
    .trim();
  const metadata = JSON.stringify(
    {
      title: $("title").text(),
      description: $("meta[name='description']").attr("content"),
    },
    null,
    2,
  );
  files.push(
    {
      path: "app/layout.tsx",
      language: "tsx",
      content: `import type { ReactNode } from "react";
import "./globals.css";

export const metadata = ${metadata};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="sv"><body id="start" className=${JSON.stringify($("body").attr("class") ?? site.template)}>{children}</body></html>;
}
`,
    },
    {
      path: "app/page.tsx",
      language: "tsx",
      content: `export default function HomePage() {
  return (
    <>
${markup
  .split("\n")
  .map((line) => "      " + line)
  .join("\n")}
    </>
  );
}
`,
    },
    { path: "app/globals.css", language: "css", content: $("head style").text() },
  );
  return buildCompleteProject(files);
}
