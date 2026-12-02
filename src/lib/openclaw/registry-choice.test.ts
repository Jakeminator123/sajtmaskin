import { describe, expect, it } from "vitest";
import { agentBuildOrderPart, parseAgentBuildOrder, type AgentBuildOrder } from "./agent-build-order";
import {
  acceptedRegistryChoiceSchema, filterRestaurantMenuChoices, registryChoiceCustomerOrder,
  type AcceptedRegistryChoice,
} from "./registry-choice";
import { resolveAcceptedRegistryBlock, registryBlockInstructions, wasRegistryChoiceSubmitted } from "./registry-choice.server";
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
const page = { path: "app/meny/page.tsx", content: "", language: "tsx" };

describe("accepted registry menu", () => {
  it("only offers exact first-party pilot IDs and validates the bound order", () => {
    expect(filterRestaurantMenuChoices([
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
    const mountedPage = { ...page, content: imports + "export default function Page() { return <main><Menu title='Meny' categories={categories} /></main>; }" };
    const manifest = { path: "package.json", content: '{"dependencies":{"radix-ui":"1.8.1"}}' };
    const files = [mountedPage, ...block.files, manifest];
    expect(verifyAcceptedRegistrySource(block, files, choice.planRevision)).toMatchObject({
      id: choice.itemId,
      planRevision: choice.planRevision,
      route: choice.route,
      section: choice.section,
      resultFile: page.path,
      installedFiles: block.files.map(({ path }) => path),
      packageVersions: { "radix-ui": "1.8.1" },
    });
    expect(verifyAcceptedRegistrySource(block, files, "c".repeat(64))).toBeNull();
    expect(verifyAcceptedRegistrySource(block, files.filter((file) => !file.path.endsWith(".css")), choice.planRevision)).toBeNull();
    expect(verifyAcceptedRegistrySource(block, files.filter((file) => file.path !== "package.json"), choice.planRevision)).toBeNull();
    const unusedPage = { ...page, content: imports + "() => <Menu />; export default function Page() { return <h1>Meny</h1>; }" };
    expect(verifyAcceptedRegistrySource(block, [unusedPage, ...block.files, manifest], choice.planRevision)).toBeNull();
    const hiddenPage = { ...page, content: imports + "export default function Page() { return <main>{false && <Menu />}</main>; }" };
    expect(verifyAcceptedRegistrySource(block, [hiddenPage, ...block.files, manifest], choice.planRevision)).toBeNull();
    const verify = (content: string) => verifyAcceptedRegistrySource(
      block, [{ ...page, content: imports + content }, ...block.files, manifest], choice.planRevision,
    );
    expect(verify("const Page = () => <Menu categories={categories} />; export default Page;")).not.toBeNull();
    expect(verify("const Page = function () { return <Menu categories={categories} />; }; export default Page;")).not.toBeNull();
    expect(verify("const Preview = () => <Menu />; const Page = () => <h1>Meny</h1>; export default Page;")).toBeNull();
    expect(verify("const Page = () => <main>{false && <Menu />}</main>; export default Page;")).toBeNull();
  });
});
