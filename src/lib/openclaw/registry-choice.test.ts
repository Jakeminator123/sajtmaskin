import { describe, expect, it } from "vitest";
import { agentBuildOrderPart, filterBuildOrderSourceImages, parseAgentBuildOrder, type AgentBuildOrder } from "./agent-build-order";
import { sourceImageTextFilter } from "./source-page";
import {
  acceptedRegistryChoiceSchema, filterRegistryChoices, registryChoiceCustomerOrder,
  type AcceptedRegistryChoice,
} from "./registry-choice";
import { hasVerifiedRegistryChoice, resolveAcceptedRegistryBlock, registryBlockInstructions, wasRegistryChoiceSubmitted } from "./registry-choice.server";
import { registryAdviceContentDigest, signRegistryAdviceReceipt } from "./registry-advice-receipt.server";
import { readRegistryInstallation } from "@/lib/sajtmaskin-registry/installation";
import { prepareRegistrySection } from "@/lib/sajtmaskin-registry/customer-section";
import { verifyAcceptedRegistrySource } from "@/lib/gen/orchestrate/source-receipt";
import type { Message } from "@/lib/db/chat-repository/types";

const choice = {
  versionId: "v1",
  filesRevision: "a".repeat(32),
  planRevision: "b".repeat(64),
  itemId: "@sajtmaskin/restaurant-menu-tabs",
  route: "/meny",
  section: "Meny",
} satisfies AcceptedRegistryChoice;
const base = { versionId: choice.versionId, filesRevision: choice.filesRevision, planRevision: choice.planRevision, routes: ["/meny"] };
const page = { path: "app/meny/page.tsx", language: "tsx", content:
  'export default () => <main><section><h2>Meny</h2><h3>Middag</h3><p>Svamp</p><p>199 kr</p></section></main>;' };

describe("accepted registry menu", () => {
  it("only offers exact first-party pilot IDs and validates the bound order", () => {
    expect(filterRegistryChoices([
      "@sajtmaskin/restaurant-menu-list", "@sajtmaskin/restaurant-menu-tabs",
      "@shadcn/tabs", "@sajtmaskin/restaurant-menu-tabs", "@sajtmaskin/restaurant-menu-tabs-example",
    ])).toEqual([
      "@sajtmaskin/restaurant-menu-list", "@sajtmaskin/restaurant-menu-tabs",
    ]);
    expect(acceptedRegistryChoiceSchema.safeParse({ ...choice, route: "/meny/../kontakt" }).success).toBe(false);
    const order: AgentBuildOrder = { agentActionId: "a", agentCustomerTurnId: "u", originalCustomerPrompt: registryChoiceCustomerOrder(choice), registryChoice: choice };
    expect(parseAgentBuildOrder(order)).toEqual(order);
    expect(wasRegistryChoiceSubmitted([{ role: "user", ui_parts: [agentBuildOrderPart(order)] } as unknown as Message], order)).toBe(true);
    expect(wasRegistryChoiceSubmitted([{ role: "assistant", ui_parts: [agentBuildOrderPart(order)] } as unknown as Message], order)).toBe(false);
  });

  it("allows only a fresh design plan and route and preserves conflicting local files", () => {
    expect(resolveAcceptedRegistryBlock(choice, { ...base, planRevision: "c".repeat(64) }, [page])).toBeNull();
    expect(resolveAcceptedRegistryBlock(choice, { ...base, filesRevision: "b".repeat(32) }, [page])).toBeNull();
    expect(resolveAcceptedRegistryBlock(choice, { ...base, routes: ["/"] }, [page])).toBeNull();
    expect(resolveAcceptedRegistryBlock(choice, base, [{ ...page, path: "app/page.tsx" }])).toBeNull();
    const block = resolveAcceptedRegistryBlock(choice, base, [page])!;
    expect(resolveAcceptedRegistryBlock(choice, base, [page, { ...block.files[0], content: "Kundens egen kod" }])).toBeNull();
  });

  it("binds the actual page, registry files, package and plan revision to the result", () => {
    const block = resolveAcceptedRegistryBlock(choice, base, [page])!;
    expect(block.files.map(({ path }) => path)).toEqual([
      "components/blocks/restaurant-menu-tabs.tsx",
      "components/blocks/restaurant-menu-dish.tsx",
      "components/blocks/restaurant-menu-tabs.module.css",
    ]);
    expect(registryBlockInstructions(block)).toContain(choice.planRevision);
    const imports = 'import { RestaurantMenuTabs as Menu } from "@/components/blocks/restaurant-menu-tabs";';
    const categoryData = 'const categories = [{ id:"dinner", title:"Middag", dishes:[{id:"mushroom", name:"Svamp", price:"199 kr"}]}];';
    const menu = '<Menu title="Meny" categories={categories} />';
    const prepare = (body: string) => prepareRegistrySection(block, page.content, imports + categoryData + body);
    const prepared = prepare(`export default function Page() { return <main>${menu}</main>; }`)!;
    const mountedPage = { ...page, content: prepared.content };
    const manifest = { path: "package.json", content: '{"dependencies":{"radix-ui":"1.8.1"}}' };
    const files = [mountedPage, ...block.files, manifest];
    expect(verifyAcceptedRegistrySource(block, files, choice.planRevision, prepared)).toMatchObject({
      id: choice.itemId,
      planRevision: choice.planRevision,
      route: choice.route,
      section: choice.section,
      resultFile: page.path,
      installedFiles: block.files.map(({ path }) => path),
      packageVersions: { "radix-ui": "1.8.1" },
    });
    expect(verifyAcceptedRegistrySource(block, files, "c".repeat(64), prepared)).toBeNull();
    expect(verifyAcceptedRegistrySource(block, files.filter((file) => !file.path.endsWith(".css")), choice.planRevision, prepared)).toBeNull();
    expect(verifyAcceptedRegistrySource(block, files.filter((file) => file.path !== "package.json"), choice.planRevision, prepared)).toBeNull();
    expect(prepare(`const Page = () => ${menu}; export default Page;`)).not.toBeNull();
    expect(prepare(`const Page = function () { return ${menu}; }; export default Page;`)).not.toBeNull();
    expect(prepare(`const Preview = () => ${menu}; const Page = () => <h1>Meny</h1>; export default Page;`)).toBeNull();
    expect(prepare(`const Page = () => <main>{false && ${menu}}</main>; export default Page;`)).toBeNull();
  });
});

describe("customer-approved registry sections", () => {
  const fixtures = [
    {
      itemId: "@sajtmaskin/saas-hero", section: "Hero", route: "/", pagePath: "app/page.tsx", exportName: "SaasHero",
      source: '<Block title="Kontrollera resan" primaryAction={{label: "Boka", href: "/boka"}} />',
      baseline: '<section><h1>Kontrollera resan</h1><a href="/boka">Boka</a></section>',
      props: 'title=""', ui: "button", copy: "Kontrollera resan",
    },
    {
      itemId: "@sajtmaskin/pricing-section", section: "Priser", route: "/priser", pagePath: "app/priser/page.tsx", exportName: "PricingSection",
      source: '<Block title="Abonnemang" tiers={[{name: "Bas", price: "230 kr per månad"}]} />',
      baseline: '<section><h2>Abonnemang</h2><h3>Bas</h3><p>230 kr per månad</p></section>',
      props: 'title="Abonnemang" tiers={[]}', ui: "badge", copy: "Bas kostar 230 kr per månad.",
    },
    {
      itemId: "@sajtmaskin/faq-accordion", section: "FAQ", route: "/hjalp", pagePath: "src/app/(publik)/hjalp/page.jsx", exportName: "FaqAccordion",
      source: '<Block title="Hjälp" items={[{question: "Finns support?", answer: "Ring 010-123 44 00."}]} />',
      baseline: '<section id="faq"><h2>Hjälp</h2><details><summary>Finns support?</summary><p>Ring 010-123 44 00.</p></details></section>',
      props: 'title="Hjälp" items={[]}', ui: "accordion", copy: "Finns support? Ring 010-123 44 00.",
    },
  ] as const;

  it.each(fixtures)("binds $itemId to the measured source, dependencies, route and populated component", (fixture) => {
    const { itemId, section, route, pagePath, exportName, source, props, ui, copy } = fixture;
    const prompt = `Jämför ${section}. ${copy}`;
    const installation = readRegistryInstallation(itemId)!;
    const accepted = { ...choice, itemId, section, route, sourceRevision: installation.sourceRevision };
    const anchor = { ...base, routes: [route] };
    const page = { path: pagePath, language: "tsx", content: `export default () => <main>${fixture.baseline}</main>;` };
    const block = resolveAcceptedRegistryBlock(accepted, anchor, [page], prompt)!;
    expect(block).toMatchObject({ entryExport: exportName, pagePath, packages: expect.arrayContaining(["radix-ui", "lucide-react", "clsx", "tailwind-merge"]) });
    expect(registryBlockInstructions(block)).toContain(JSON.stringify(prompt));
    const imageUrl = "https://example.se/sparad-logga.jpg";
    const filteredInstructions = registryBlockInstructions({ ...block, customerRequest: prompt + " " + imageUrl }, [imageUrl]);
    expect(filteredInstructions).toContain(prompt);
    expect(filteredInstructions).not.toContain(imageUrl);
    expect(block.files).toContainEqual(expect.objectContaining({ path: `components/blocks/registry-ui/${ui}.tsx` }));
    expect(block.files.find(({ path }) => path === block.entryPath)?.content).toContain("./registry-ui/");
    expect(block.files.find(({ path }) => path === `components/blocks/registry-ui/${ui}.tsx`)?.content).toMatch(/^"use client"/);
    expect(resolveAcceptedRegistryBlock({ ...accepted, sourceRevision: "f".repeat(64) }, anchor, [page])).toBeNull();
    expect(acceptedRegistryChoiceSchema.safeParse({ ...accepted, section: "Meny" }).success).toBe(false);
    expect(acceptedRegistryChoiceSchema.safeParse({ ...accepted, sourceRevision: undefined }).success).toBe(false);
    const privateFile = block.files.find(({ path }) => path.endsWith("/registry-ui/utils.ts"))!;
    expect(resolveAcceptedRegistryBlock(accepted, anchor, [page, { ...privateFile, content: "conflict" }])).toBeNull();
    expect(resolveAcceptedRegistryBlock(accepted, anchor, [page, { ...privateFile, path: privateFile.path.replace(/\.ts$/, ".js") }])).toBeNull();
    expect(resolveAcceptedRegistryBlock(accepted, anchor, [page, privateFile])).toEqual(expect.objectContaining({ choice: accepted }));
    const pkg = { path: "package.json", content: JSON.stringify({ dependencies: Object.fromEntries(block.packages.map((name) => [name, "1.0.0"])) }) };
    const verify = (element: string, packageFile = pkg) => {
      const prepared = prepareRegistrySection(block, page.content,
        `import { ${exportName} as Block } from "${block.entryImport}"; export default () => <main>${element}</main>;`);
      return verifyAcceptedRegistrySource(block, [...block.files, packageFile, { ...page, content: prepared?.content ?? "" }],
        choice.planRevision, prepared);
    };
    expect(verify(source)).toMatchObject({
      resultFile: pagePath, entryExport: exportName, route, section, sourceRevision: installation.sourceRevision,
      customerRequestDigest: registryAdviceContentDigest(prompt),
    });
    expect(verify(`<Block ${props} />`)).toBeNull();
    expect(verify(source, { ...pkg, content: "{}" })).toBeNull();
    expect(verify(`{false && ${source}}`)).toBeNull();
  });

  it("authenticates the source and customer request and keeps old menu receipts compatible", () => {
    const itemId = "@sajtmaskin/faq-accordion";
    const sourceRevision = readRegistryInstallation(itemId)!.sourceRevision;
    const registryChoice = { ...choice, itemId, section: "FAQ", sourceRevision } as const;
    const previousImage = "https://example.se/old-logo.png";
    const registryCustomerRequest = `Föreslå ett FAQ-block. Leveransen tar två dagar. Tidigare bild: ${previousImage}`;
    const selection = { itemIds: [itemId], versionId: choice.versionId, filesRevision: choice.filesRevision };
    const identity = { chatId: "chat", assistantMessageId: "assistant" };
    const sign = (installation?: { sourceRevisions: Record<string, string>; customerRequestDigest: string }) =>
      signRegistryAdviceReceipt(identity, "Ett FAQ-block.", { ...selection, installation }, "key");
    const registryAdviceReceipt = sign({
      sourceRevisions: { [itemId]: sourceRevision },
      customerRequestDigest: registryAdviceContentDigest(registryCustomerRequest),
    });
    const order: AgentBuildOrder = {
      agentActionId: "assistant", agentCustomerTurnId: "customer",
      originalCustomerPrompt: registryChoiceCustomerOrder(registryChoice),
      registryChoice, registryCustomerRequest, registryAdviceReceipt,
    };
    const accepts = (input: AgentBuildOrder) => hasVerifiedRegistryChoice("chat", input, "key");
    expect(accepts(order)).toBe(true);
    const filtered = parseAgentBuildOrder(filterBuildOrderSourceImages(order, sourceImageTextFilter([], [], [previousImage])));
    expect(filtered?.registryCustomerRequest).toBe(registryCustomerRequest);
    expect(filtered?.registryImageRedactions).toEqual([previousImage]);
    expect(accepts(filtered!)).toBe(true);
    expect(accepts({ ...order, registryAdviceReceipt: sign() })).toBe(false);
    expect(accepts({ ...order, registryCustomerRequest: "Ersatt kunddata" })).toBe(false);
    expect(accepts({ ...order, registryChoice: { ...registryChoice, sourceRevision: "e".repeat(64) } })).toBe(false);
    expect(accepts({ ...order, registryAdviceReceipt: signRegistryAdviceReceipt(identity, "Meny", {
      ...selection, itemIds: [choice.itemId],
    }, "key"), registryChoice: choice, registryCustomerRequest: undefined })).toBe(true);
  });
});
