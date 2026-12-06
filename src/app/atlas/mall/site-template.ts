import type { CanvasResult } from "@/app/demo/builder/canvas/session-types";

export type TemplateMedia = { kind: "image" | "video"; placement: "before" | "after"; url: string };
export type TemplateSection = { id: string; heading: string; text: string; media?: TemplateMedia };
export type SiteTemplate = {
  title: string;
  intro: string;
  sections: TemplateSection[];
  source?: string;
};

export function emptyTemplate(): SiteTemplate {
  return { title: "", intro: "", sections: [] };
}

export function templateFromPlan({ plan, sketch }: CanvasResult): SiteTemplate {
  const home = plan.brief?.pages?.find((page) => page.path === "/");
  const route = plan.routes.routes.find((page) => page.path === "/");
  const sections = home?.sections?.length
    ? home.sections
    : [{ heading: route?.name ?? "", bullets: [] }];
  return {
    title: plan.brief?.brandName || plan.brief?.projectTitle || "",
    intro: plan.brief?.oneSentencePitch || plan.prompt,
    source: [
      plan.scaffold?.label,
      plan.variant?.label,
      ...plan.dossiers.selected.map((entry) => entry.label),
    ]
      .filter(Boolean)
      .join(" · "),
    sections: sections.map((section, i) => {
      const edit = sketch["/#" + i];
      const media = /^(Bild|Video) (före|efter) rubrik$/.exec(edit?.media ?? "");
      return {
        id: crypto.randomUUID(),
        heading: edit?.heading ?? section.heading,
        text: section.bullets.join("\n"),
        ...(media && {
          media: {
            kind: media[1] === "Bild" ? "image" : "video",
            placement: media[2] === "före" ? "before" : "after",
            url: "",
          } as TemplateMedia,
        }),
      };
    }),
  };
}

export function templateKey(id: string) {
  return "atlas-mall:1:" + id;
}

export function storeNewTemplate(draft: SiteTemplate) {
  const id = crypto.randomUUID();
  sessionStorage.setItem(templateKey(id), JSON.stringify(draft));
  return id;
}

export function readTemplate(key: string): SiteTemplate | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null") as SiteTemplate | null;
    if (
      !value ||
      typeof value.title !== "string" ||
      typeof value.intro !== "string" ||
      (value.source !== undefined && typeof value.source !== "string") ||
      !Array.isArray(value.sections) ||
      !value.sections.every(
        (s) =>
          s &&
          typeof s.id === "string" &&
          typeof s.heading === "string" &&
          typeof s.text === "string" &&
          (!s.media ||
            (["image", "video"].includes(s.media.kind) &&
              ["before", "after"].includes(s.media.placement) &&
              typeof s.media.url === "string")),
      )
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function mediaUrl(url: string): string {
  try {
    const value = new URL(url);
    return ["http:", "https:"].includes(value.protocol) ? value.href : "";
  } catch {
    return "";
  }
}

const pageStyle = `
* { box-sizing: border-box }
html { color-scheme: light; scroll-behavior: smooth }
body { margin: 0; font: 1rem/1.6 system-ui, sans-serif; color: #30231f; background: #faf6ef; overflow-wrap: anywhere }
header, main { width: min(56rem, 100%); margin-inline: auto; padding-inline: clamp(1.2rem, 6vw, 4rem) }
header { padding-block: clamp(3rem, 10vw, 7rem) 2rem }
h1, h2 { margin: 0; font-family: Georgia, serif; font-weight: 500; line-height: 1.08 }
h1 { font-size: clamp(2.6rem, 7vw, 5.5rem); letter-spacing: -.045em }
h2 { font-size: clamp(1.6rem, 4vw, 2.7rem) }
p { max-width: 65ch; white-space: pre-line }
header p { font-size: 1.12rem }
nav { display: flex; gap: .6rem 1.2rem; flex-wrap: wrap; margin-top: 1.5rem }
a { color: #73412f; text-underline-offset: .23em }
section { padding-block: 2rem; border-top: 1px solid #d8cbbf }
img, video { display: block; width: 100%; height: auto; max-height: 34rem; object-fit: contain; margin: 1rem 0; border-radius: .6rem }
@media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto } }
`;

export function templateHtml(draft: SiteTemplate) {
  const title = escapeHtml(draft.title);
  const sections = draft.sections.filter(
    (s) => s.heading || s.text || mediaUrl(s.media?.url ?? ""),
  );
  const links = sections
    .map((s, i) => s.heading && `<a href="#avsnitt-${i + 1}">${escapeHtml(s.heading)}</a>`)
    .filter(Boolean)
    .join("\n");
  const content = sections
    .map((s, i) => {
      const url = escapeHtml(mediaUrl(s.media?.url ?? ""));
      let media = "";
      if (url && s.media)
        media =
          s.media.kind === "image"
            ? `<img src="${url}" alt="${escapeHtml(s.heading)}" loading="lazy">`
            : `<video src="${url}" controls playsinline preload="metadata"></video>`;
      const heading = s.heading ? `<h2>${escapeHtml(s.heading)}</h2>` : "";
      return `<section id="avsnitt-${i + 1}">${s.media?.placement === "before" ? media + heading : heading + media}${s.text ? "<p>" + escapeHtml(s.text) + "</p>" : ""}</section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${pageStyle}</style></head>
<body><header><h1>${title}</h1>${draft.intro ? "<p>" + escapeHtml(draft.intro) + "</p>" : ""}${links ? '<nav aria-label="Avsnitt">' + links + "</nav>" : ""}</header><main>${content}</main></body></html>`;
}
