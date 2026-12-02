import { describe, expect, it } from "vitest";
import type { Message, Version } from "@/lib/db/chat-repository/types";
import { verifyAcceptedRegistrySource } from "@/lib/gen/orchestrate/source-receipt";
import {
  readRegistryChoicePreviousSourceParts,
  resolveAcceptedRegistryBlock,
  type AcceptedRegistryBlock,
} from "@/lib/openclaw/registry-choice.server";
import { REGISTRY_CHOICES, type RegistryChoiceId } from "@/lib/openclaw/registry-choice";
import type { CodeFile } from "@/lib/gen/parser";
import { readRegistryInstallation } from "./installation";
import legacyMenu from "./fixtures/legacy-menu-e31b625.json";
import { prepareRegistrySection, registryLinkContent } from "./customer-section";

const planRevision = "f".repeat(64);
const path = "app/page.tsx";
const list = "@sajtmaskin/restaurant-menu-list";
const tabs = "@sajtmaskin/restaurant-menu-tabs";
const pricing = "@sajtmaskin/pricing-section";

function base(versionNumber: number) {
  return {
    versionId: `v${versionNumber}`,
    filesRevision: versionNumber.toString(16).repeat(32),
    planRevision,
    routes: ["/"],
  };
}

function file(content: string): CodeFile {
  return { path, language: "tsx", content };
}

function pick(itemId: RegistryChoiceId, versionNumber: number, files: CodeFile[], legacy = false): AcceptedRegistryBlock {
  const snapshot = base(versionNumber);
  return resolveAcceptedRegistryBlock({
    versionId: snapshot.versionId, filesRevision: snapshot.filesRevision, planRevision: snapshot.planRevision,
    itemId, route: "/", section: REGISTRY_CHOICES[itemId].section,
    ...(!legacy && { sourceRevision: readRegistryInstallation(itemId)!.sourceRevision }),
  }, snapshot, files)!;
}

function proposal(block: AcceptedRegistryBlock, props: string) {
  return `import { ${block.entryExport} as Block } from "${block.entryImport}"; export default () => <main><Block ${props} /></main>;`;
}

function save(block: AcceptedRegistryBlock, existing: CodeFile[], prepared: NonNullable<ReturnType<typeof prepareRegistrySection>>, versionNumber: number) {
  const files = [...new Map([...existing, ...block.files, file(prepared.content), {
    path: "package.json", language: "json",
    content: JSON.stringify({ dependencies: Object.fromEntries(block.packages.map((name) => [name, "1.0.0"])) }),
  }].map((entry) => [entry.path, entry])).values()];
  const receipt = verifyAcceptedRegistrySource(block, files, planRevision, prepared);
  expect(receipt).not.toBeNull();
  const version = base(versionNumber);
  const part = {
    ...receipt!, type: "version-accepted-registry-source",
    versionId: version.versionId, filesRevision: version.filesRevision,
  };
  return { files, uiParts: [part], part };
}

const group = '[{ id: "middag", title: "Middag", dishes: [{ id: "svamp", name: "Skogssvamp", price: "199 kr" }] }]';
const nativeMenu = '<section id="meny"><h2>Meny</h2><h3>Middag</h3><p>Skogssvamp</p><p>199 kr</p></section>';
const nativePricing = '<section id="pricing"><h2>Våra planer</h2><h3>Bas</h3><p>230 kr</p><a href="/boka">Boka</a></section>';
const priceProps = 'title="Våra planer" tiers={[{name: "Bas", price: "230 kr", action: {label: "Boka", href: "/boka"}}]}';

describe("follow-ups targeting a previously verified registry section", () => {
  it("switches list to tabs and back across saved revisions without replacing customer data or accumulating imports", () => {
    const initial = file(`"use client";\nexport default () => <main><header>Välkommen</header>${nativeMenu}<footer>Kundens sidfot</footer></main>;`);
    const first = pick(list, 1, [initial], true);
    const listPage = prepareRegistrySection(first, initial.content, proposal(first, `title="Meny" groups={${group}}`))!;
    const savedList = save(first, [], listPage, 2);
    const second = pick(tabs, 2, savedList.files);
    const tabPage = prepareRegistrySection(second, listPage.content,
      proposal(second, `title="Meny" categories={${group.replace("middag", "modellens-id")}}`), savedList)!;
    expect(tabPage.visible).toEqual(["Skogssvamp"]);
    const { installedFileDigests: _installed, resultFileDigest: _result, sourceRevision: _revision, ...legacy } = savedList.part;
    expect(prepareRegistrySection(second, listPage.content, proposal(second, `title="Meny" categories={${group}}`),
      { files: savedList.files, uiParts: [legacy] })).toEqual(tabPage);
    expect(tabPage.content).toContain('"id":"middag"');
    expect(tabPage.content).toContain('id={"meny"}');
    expect(tabPage.content).toContain("<footer>Kundens sidfot</footer>");
    expect(tabPage.content).not.toContain("modellens-id");
    expect(tabPage.content).not.toContain("restaurant-menu-list");
    const savedTabs = save(second, savedList.files, tabPage, 3);

    const third = pick(list, 3, savedTabs.files);
    const again = prepareRegistrySection(third, tabPage.content, proposal(third, `title="Meny" groups={${group}}`), savedTabs)!;
    expect(again.content).toBe(listPage.content);
    save(third, savedTabs.files, again, 4);
  });

  it.each([
    { before: list, after: tabs, beforeProp: "groups", afterProp: "categories", beforeExport: "RestaurantMenuList" },
    { before: tabs, after: list, beforeProp: "categories", afterProp: "groups", beforeExport: "RestaurantMenuTabs" },
  ] as const)("switches from the exact e31b625 installation of $before to $after", ({
    before, after, beforeProp, afterProp, beforeExport,
  }) => {
    const historicalPaths = before === list
      ? ["components/blocks/restaurant-menu-list.tsx"]
      : ["components/blocks/restaurant-menu-tabs.tsx", "components/blocks/restaurant-menu-dish.tsx",
          "components/blocks/restaurant-menu-tabs.module.css"];
    const historical = legacyMenu.files.filter((source) => historicalPaths.includes(source.path));
    expect(historical.map(({ path }) => path)).toEqual(historicalPaths);
    const oldFiles = historical.map(({ path, content }) => ({
      path, content, language: path.endsWith(".css") ? "css" : "tsx",
    }));
    expect(oldFiles[0].content).not.toBe(readRegistryInstallation(before)!.files[0].content);
    const entry = oldFiles[0].path;
    const original = [
      `import { ${beforeExport} as Menu } from "@/${entry.slice(0, -4)}";`,
      `const storedMenu = ${group};`,
      `export default () => <main><Menu title="Meny" ${beforeProp}={storedMenu} /><footer>Kundens sidfot</footer></main>;`,
    ].join("\n");
    const snapshot = base(2);
    // Exact shape emitted by verifyAcceptedRegistrySource and the version store at e31b625.
    const receipt = {
      type: "version-accepted-registry-source", versionId: snapshot.versionId, filesRevision: snapshot.filesRevision,
      kind: "ui-recipe", id: before, origin: "sajtmaskin", authority: "krav", reachedPrompt: true,
      baseVersionId: "v1", baseFilesRevision: base(1).filesRevision,
      planRevision, route: "/", section: "Meny", resultFile: path, blockFile: entry,
      installedFiles: historicalPaths, packageVersions: before === tabs ? { "radix-ui": "1.8.1" } : {},
      renderVerification: "pending",
    };
    const previousFiles = [file(original), ...oldFiles];
    const block = pick(after, 2, previousFiles);
    const proposed = proposal(block, `title="Meny" ${afterProp}={${group}}`);
    const prepare = (files = previousFiles, page = original, prior = receipt) =>
      prepareRegistrySection(block, page, proposed, { files, uiParts: [prior] });

    const mounted = prepare();
    expect(mounted).toMatchObject({ visible: ["Skogssvamp"] });
    expect(mounted?.content).toContain(`from "${block.entryImport}"`);
    expect(mounted?.content).toContain(`${afterProp}={[{"id":"middag","title":"Middag"`);
    expect(mounted?.content).toContain('"price":"199 kr"');
    expect(mounted?.content).toContain("<footer>Kundens sidfot</footer>");

    const saved = save(block, previousFiles, mounted!, 3);
    expect(saved.files.find((source) => source.path === entry)?.content).toBe(oldFiles[0].content);
    const reselected = pick(before, 3, saved.files);
    expect(reselected).toMatchObject({
      sourceRevision: readRegistryInstallation(before)!.sourceRevision,
      choice: { versionId: "v3", filesRevision: base(3).filesRevision },
    });
    const final = prepareRegistrySection(reselected, mounted!.content,
      proposal(reselected, `title="Meny" ${beforeProp}={${group}}`), saved);
    expect(final?.content).toContain('"price":"199 kr"');
    expect(final?.content).toContain("<footer>Kundens sidfot</footer>");
    const updated = save(reselected, saved.files, final!, 4);
    expect(updated.files.find((source) => source.path === entry)?.content)
      .toBe(readRegistryInstallation(before)!.files[0].content);
    expect(pick(before, 3, saved.files, true)).toBeNull();

    for (const asset of oldFiles) {
      expect(pick(before, 3, saved.files.map((source) =>
        source.path === asset.path ? { ...source, content: source.content + "\n/* changed */" } : source,
      ))).toBeNull();
      expect(prepare(previousFiles.map((source) =>
        source.path === asset.path ? { ...source, content: source.content + "\n/* changed */" } : source,
      ))).toBeNull();
    }
    expect(prepare([...previousFiles, { ...oldFiles[0], path: entry.replace(/\.tsx$/, ".jsx") }])).toBeNull();
    expect(prepare(previousFiles, original, { ...receipt, installedFiles: historicalPaths.slice(1) })).toBeNull();
    const mutated = original.replace("export default", 'storedMenu[0].title = "Annat"; export default');
    expect(prepare([file(mutated), ...oldFiles], mutated)).toBeNull();
  });

  it("retains a selected price block and rejects changed facts, stale receipts and modified prior source", () => {
    const initial = file(`export default () => <main>${nativePricing}</main>;`);
    const first = pick(pricing, 1, [initial]);
    const pricePage = prepareRegistrySection(first, initial.content, proposal(first, priceProps))!;
    const saved = save(first, [], pricePage, 2);
    const second = pick(pricing, 2, saved.files);
    const verify = (content = priceProps, input = saved, current = pricePage.content) =>
      prepareRegistrySection(second, current, proposal(second, content), input);
    expect(verify()).toEqual(pricePage);
    expect(verify(priceProps.replace("230 kr", "1 kr"))).toBeNull();
    expect(verify(priceProps.replace("/boka", "/annan"))).toBeNull();
    expect(verify(priceProps, { ...saved, uiParts: [{ ...saved.part, filesRevision: "9".repeat(32) }] })).toBeNull();
    expect(verify(priceProps, { ...saved, uiParts: [{ ...saved.part, resultPlanRevision: "a".repeat(64) }] })).toBeNull();
    expect(verify(priceProps, { ...saved, files: saved.files.map((entry) =>
      entry.path === first.entryPath ? { ...entry, content: entry.content + "\n// ändrad källa" } : entry,
    ) })).toBeNull();
    const alteredPage = pricePage.content.replace("230 kr", "999 kr");
    expect(verify(priceProps, { ...saved, files: saved.files.map((entry) => entry.path === path ? file(alteredPage) : entry) }, alteredPage)).toBeNull();
    expect(prepareRegistrySection(second, pricePage.content, proposal(second, priceProps))).toBeNull();
  });

  it("updates a single private literal Pricing component and rejects imported and shared components", () => {
    const staticComponent = `const Pricing = () => (${nativePricing});`;
    const source = `${staticComponent} export default () => <main><Pricing /><aside>Oförändrat</aside></main>;`;
    const block = pick(pricing, 1, [file(source)]);
    const prepare = (original: string) => prepareRegistrySection(block, original, proposal(block, priceProps));
    const mounted = prepare(source);
    expect(mounted?.content).toContain("const Pricing = () => (<CustomerRegistryBlock");
    expect(mounted?.content).toContain("<main><Pricing /><aside>Oförändrat</aside></main>");
    expect(prepare(`const Page = () => <main>${nativePricing}</main>; export { Page as default };`))
      .toMatchObject({ visible: ["230 kr", registryLinkContent("Boka", "/boka")] });
    expect(prepare(`import Pricing from "./price"; export default () => <main><Pricing /></main>;`)).toBeNull();
    expect(prepare(source.replace("<Pricing />", "<Pricing /><Pricing />"))).toBeNull();
    expect(prepare("export " + source)).toBeNull();
    expect(prepare(source.replace("<Pricing />", "{featureFlag && <Pricing />}"))).toBeNull();
  });

  it("binds prior receipts to the pinned assistant and only inherits exact F3 forks", () => {
    const candidate = { type: "version-accepted-registry-source", versionId: "design", filesRevision: "3".repeat(32) };
    const parent = {
      id: "design", chat_id: "chat", message_id: "assistant", lifecycle_stage: "design",
      files_revision: candidate.filesRevision, version_number: 1,
    } as Version;
    const fork = {
      ...parent, id: "fork", message_id: null, lifecycle_stage: "integrations", parent_version_id: "design", version_number: 2,
    } as Version;
    const message: Message = {
      id: "assistant", chat_id: "chat", role: "assistant", ui_parts: [candidate],
      content: "", token_count: null, created_at: "2026-12-01T10:00:00Z",
    };
    expect(readRegistryChoicePreviousSourceParts(parent, [parent], [message])).toEqual([candidate]);
    expect(readRegistryChoicePreviousSourceParts(fork, [fork, parent], [message])).toEqual([{ ...candidate, versionId: "fork" }]);
    expect(readRegistryChoicePreviousSourceParts({ ...fork, files_revision: "4".repeat(32) }, [fork, parent], [message])).toEqual([]);
    expect(readRegistryChoicePreviousSourceParts(parent, [parent], [{ ...message, role: "user" }])).toEqual([]);
  });
});
