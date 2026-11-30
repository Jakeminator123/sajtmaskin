// @vitest-environment node
import { expect, it } from "vitest";
import { getStaticCoreFromWorkspace } from "./static-core-loader";

it("carries the filtered-list round trip into the generation contract for root and preview URLs", () => {
  const core = getStaticCoreFromWorkspace();
  expect(core).toContain("preserve the current pathname and list filters");
  expect(core).toMatch(/current query on Back and Forward.*preview basePath/);
  expect(core).toMatch(/popstate handler.*mounted page path/);
  expect(core).toMatch(/Back to the filtered rows.*site root and a prefixed URL/);
});
