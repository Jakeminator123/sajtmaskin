import { describe, expect, it, vi } from "vitest";
import { mergePackageJsonContent, mergeVersionFilesWithWarnings } from "./version-file-merge";

vi.mock("@/lib/db/chat-repository-pg", () => {
  throw new Error("Pure file merge must not load the DB repository");
});

describe("pure version file merge", () => {
  it("merges dependencies and scripts without importing the DB owner", () => {
    const merged = mergePackageJsonContent(
      JSON.stringify({ dependencies: { react: "19" }, scripts: { build: "next build" } }),
      JSON.stringify({ dependencies: { three: "1" }, scripts: { dev: "next dev" } }),
    );
    expect(JSON.parse(merged)).toEqual({
      dependencies: { react: "19", three: "1" },
      scripts: { build: "next build", dev: "next dev" },
    });
  });

  it("retains omitted files and reports significant shrink without DB work", () => {
    const previous = [
      { path: "app/page.tsx", content: "x".repeat(1000), language: "tsx" },
      { path: "lib/imported.ts", content: "export const imported = true;", language: "ts" },
    ];
    const result = mergeVersionFilesWithWarnings(
      previous,
      [{ path: "app/page.tsx", content: "short", language: "tsx" }],
      { checkCompleteness: true },
    );
    expect(result.files).toEqual([{ ...previous[0], content: "short" }, previous[1]]);
    expect(result.warnings).toEqual([
      { type: "significant-shrink", file: "app/page.tsx", previousSize: 1000, newSize: 5 },
    ]);
  });
});

describe("size warnings and file completeness", () => {
  const guard = { checkCompleteness: true, rejectDroppedStructuralElements: true };
  const tsx = (path: string, content: string) => ({ path, content, language: "tsx" });
  const byPath = (files: Array<{ path: string; content: string }>, path: string) =>
    files.find((file) => file.path === path)?.content;
  const section = (name: string, filler: number) =>
    `export function ${name}() { return <section>${"x".repeat(filler)}</section>; }`;

  // Prod chat 92c84c88, v6: sections moved from the founder component into the
  // page. The component came back at 48 % of its size and was held back while
  // the page and eight new files were saved.
  it("accepts a file that shrank because its content moved elsewhere in the response", () => {
    const previous = [
      tsx("app/page.tsx", section("Page", 1000)),
      tsx("components/founder-profile.tsx", section("FounderProfile", 2000)),
    ];
    const page = tsx("app/page.tsx", section("Page", 2600));
    const founder = tsx("components/founder-profile.tsx", section("FounderProfile", 700));

    const result = mergeVersionFilesWithWarnings(previous, [page, founder], guard);

    expect(byPath(result.files, "components/founder-profile.tsx")).toBe(founder.content);
    expect(byPath(result.files, "app/page.tsx")).toBe(page.content);
    expect(result.incompleteFiles).toBeUndefined();
  });

  it("marks the whole candidate for repair when one file is cut off", () => {
    const previous = [
      tsx("app/page.tsx", section("Page", 1000)),
      tsx("components/founder-profile.tsx", section("FounderProfile", 2000)),
    ];
    const page = tsx("app/page.tsx", section("Page", 2600));
    const cutOff = tsx(
      "components/founder-profile.tsx",
      `export function FounderProfile() { return <section>${"x".repeat(700)}`,
    );

    const result = mergeVersionFilesWithWarnings(previous, [page, cutOff], guard);

    expect(result.incompleteFiles).toEqual([
      { path: cutOff.path, reason: "invalid_syntax" },
    ]);
    expect(byPath(result.files, page.path)).toBe(page.content);
    expect(byPath(result.files, cutOff.path)).toBe(cutOff.content);
    expect(result.warnings).toEqual([
      expect.objectContaining({ type: "significant-shrink", file: "components/founder-profile.tsx" }),
    ]);
  });

  it("accepts intentional removal despite a net drop, and preserves a new file and a small edit", () => {
    const previous = [
      tsx("app/page.tsx", section("Page", 1000)),
      tsx("components/founder-profile.tsx", section("FounderProfile", 2000)),
    ];
    const page = tsx("app/page.tsx", section("Page", 950));
    const founder = tsx("components/founder-profile.tsx", section("FounderProfile", 700));
    const newFile = tsx("components/about.tsx", section("About", 12));

    const result = mergeVersionFilesWithWarnings(previous, [page, founder, newFile], guard);

    expect(result.incompleteFiles).toBeUndefined();
    expect(result.files).toEqual([page, newFile, founder]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ type: "significant-shrink", file: "components/founder-profile.tsx" }),
    ]);
  });

  it("flags a new syntax-invalid file without any byte comparison", () => {
    const page = tsx("app/page.tsx", section("Page", 50));
    const truncated = tsx("components/new.tsx", "export const New = () => <div>");
    const result = mergeVersionFilesWithWarnings([page], [truncated], guard);

    expect(result.incompleteFiles).toEqual([{ path: truncated.path, reason: "invalid_syntax" }]);
    expect(result.warnings).toEqual([]);
  });

  it("only reports size when completeness checking is off", () => {
    const previous = [tsx("components/founder-profile.tsx", section("FounderProfile", 2000))];
    const founder = tsx("components/founder-profile.tsx", section("FounderProfile", 700));

    const result = mergeVersionFilesWithWarnings(previous, [founder]);

    expect(byPath(result.files, "components/founder-profile.tsx")).toBe(founder.content);
    expect(result.warnings).toEqual([
      expect.objectContaining({ type: "significant-shrink", file: "components/founder-profile.tsx" }),
    ]);
  });
});

describe("structural element guard", () => {
  const guard = { checkCompleteness: true, rejectDroppedStructuralElements: true };
  const tsx = (path: string, content: string) => ({ path, content, language: "tsx" });
  const byPath = (files: Array<{ path: string; content: string }>, path: string) =>
    files.find((file) => file.path === path)?.content;

  // Prod chat 92c84c88, v7: the old page carried a decorative `hero-grid`
  // class. The rewritten page had a hero too, named through id/aria instead of
  // a class, and was discarded as "hero section dropped" — together with the
  // logo story the owner had just asked for.
  it("keeps a rewritten page whose hero is no longer named in a class", () => {
    const previous = [
      tsx(
        "app/page.tsx",
        `<main><section id="start"><div className="hero-grid absolute inset-0" /><h1>Konsultstöd</h1></section></main>`,
      ),
    ];
    const rewritten = tsx(
      "app/page.tsx",
      `<main><section id="start" aria-labelledby="hero-title"><h1 id="hero-title">Berget</h1></section><section id="berattelsen"><h2>Mer än en logotyp</h2></section></main>`,
    );

    const result = mergeVersionFilesWithWarnings(previous, [rewritten], guard);

    expect(byPath(result.files, "app/page.tsx")).toBe(rewritten.content);
    expect(result.warnings).toEqual([]);
  });

  it("does not treat a word like play in an identifier as a removed element", () => {
    const previous = [tsx("components/intro.tsx", `<button aria-label="Play intro">Start</button>`)];
    const rewritten = tsx("components/intro.tsx", `<button aria-label="Starta introt">Start</button>`);

    const result = mergeVersionFilesWithWarnings(previous, [rewritten], guard);

    expect(byPath(result.files, "components/intro.tsx")).toBe(rewritten.content);
    expect(result.warnings).toEqual([]);
  });

  it("still keeps the previous file when a response removes a real element", () => {
    const previous = [tsx("app/page.tsx", `<main><video src="/intro.mp4" /><h1>Titel</h1></main>`)];
    const rewritten = tsx("app/page.tsx", `<main><h1>Titel</h1><p>Ny text om verksamheten.</p></main>`);

    const result = mergeVersionFilesWithWarnings(previous, [rewritten], guard);

    expect(byPath(result.files, "app/page.tsx")).toBe(previous[0].content);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        type: "structural-elements-dropped",
        file: "app/page.tsx",
        droppedElements: [{ kind: "video", label: "<video> element" }],
      }),
    ]);
  });

  it("accepts an element that moves into another file of the same response", () => {
    const previous = [
      tsx("app/page.tsx", `<main><h1>Kontakt</h1><form><input name="email" /></form></main>`),
    ];
    const page = {
      ...tsx("app/page.tsx", `<main><h1>Kontakt</h1><ContactForm /></main>`),
      content: `import ContactForm from "@/components/contact-form";\nexport default function Page() { return <main><h1>Kontakt</h1><ContactForm /></main>; }`,
    };
    const form = tsx("components/contact-form.tsx", `<form><input name="email" /><button>Skicka</button></form>`);

    const result = mergeVersionFilesWithWarnings(previous, [page, form], guard);

    expect(byPath(result.files, "app/page.tsx")).toBe(page.content);
    expect(byPath(result.files, "components/contact-form.tsx")).toBe(form.content);
    expect(result.warnings).toEqual([]);
  });

  it("keeps a form when the file it moved to was itself rejected", () => {
    const originalContact = tsx("app/contact/page.tsx", "<main><form><input /></form></main>");
    const originalHelp = tsx("app/help/page.tsx", '<main><iframe src="/help" /></main>');
    const contact = { ...originalContact, content: "<main>Ring oss.</main>" };
    const help = { ...originalHelp, content: "<main><form><input /></form></main>" };
    const independent = tsx("app/about/page.tsx", "<main>Om oss</main>");

    const { files, warnings } = mergeVersionFilesWithWarnings(
      [originalContact, originalHelp], [contact, help, independent], guard,
    );

    expect(files).toEqual([independent, originalContact, originalHelp]);
    expect(warnings.filter(({ type }) => type === "structural-elements-dropped")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: contact.path, droppedElements: [{ kind: "form", label: "form" }] }),
        expect.objectContaining({ file: help.path, droppedElements: [{ kind: "iframe", label: "<iframe> embed" }] }),
      ]),
    );
  });

  it("does not save changed importers and imported siblings when their dependent proposal is rejected", () => {
    const page = tsx("app/page.tsx", 'import { Previous, title } from "@/components/widget"; export default () => <main><Previous />{title}</main>;');
    const widget = tsx("components/widget.tsx", 'import { oldTitle } from "@/lib/facts"; export const title = oldTitle; export const Previous = () => <video src="/tour.mp4" />;');
    const facts = tsx("lib/facts.ts", 'export const oldTitle = "Before";');
    const helper = tsx("components/wrapper.tsx", 'export { Next as Wrapper } from "./widget";');
    const contact = tsx("app/contact/page.tsx", "export default () => <main>Om oss</main>;");
    const response = [
      { ...page, content: 'import { Wrapper } from "@/components/wrapper"; export default () => <main><Wrapper /></main>;' },
      { ...widget, content: 'export const Next = () => <p>After</p>;' },
      { ...facts, content: 'export const newTitle = "After";' },
      helper, contact,
    ];

    const { files, warnings } = mergeVersionFilesWithWarnings([page, widget, facts], response, guard);

    expect(files).toEqual([contact, page, widget, facts]);
    expect(warnings.filter(({ type }) => type === "structural-elements-dropped").map(({ file }) => file))
      .toEqual([page.path, widget.path, facts.path, helper.path]);
  });

  it("keeps the previous form when a changed document only shows it as a string", () => {
    const previous = [tsx("app/contact/page.tsx", "<form><input /></form>")];
    const page = tsx("app/contact/page.tsx", "<main>Ring oss.</main>");
    const docs = tsx("src/docs.tsx", `export default function Docs() { return <pre>{'<form method="post">'}</pre>; }`);

    const result = mergeVersionFilesWithWarnings(previous, [page, docs], guard);

    expect(result.files).toEqual([previous[0], docs]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ type: "structural-elements-dropped", file: page.path }),
    ]);
  });

  it("is not fooled by the same kind of element in a file the response did not touch", () => {
    const previous = [
      tsx("app/page.tsx", `<main><h1>Kontakt</h1><form><input name="email" /></form></main>`),
      tsx("components/site-footer.tsx", `<footer><form><input name="newsletter" /></form></footer>`),
    ];
    const page = tsx("app/page.tsx", `<main><h1>Kontakt</h1><p>Ring oss i stället.</p></main>`);

    const result = mergeVersionFilesWithWarnings(previous, [page], guard);

    expect(byPath(result.files, "app/page.tsx")).toBe(previous[0].content);
    expect(result.warnings).toEqual([
      expect.objectContaining({ type: "structural-elements-dropped", file: "app/page.tsx" }),
    ]);
  });

  it("leaves the element check off unless asked for", () => {
    const previous = [tsx("app/page.tsx", `<main><video src="/intro.mp4" /><h1>Titel</h1></main>`)];
    const rewritten = tsx("app/page.tsx", `<main><h1>Titel</h1><p>Ny text om verksamheten.</p></main>`);

    const result = mergeVersionFilesWithWarnings(previous, [rewritten]);

    expect(byPath(result.files, "app/page.tsx")).toBe(rewritten.content);
    expect(result.warnings).toEqual([]);
  });
});
