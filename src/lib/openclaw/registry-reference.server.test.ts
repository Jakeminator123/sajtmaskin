import { describe, expect, it, vi } from "vitest";
import type { ShadcnRegistryItem } from "@/lib/shadcn/registry-types";
import type { AcceptedRegistryReference } from "./component-proposal";
import { readRegistryReferenceInstructions } from "./registry-reference.server";

const REFERENCE: AcceptedRegistryReference = {
  itemId: "@shadcnblocks/pricing3",
  title: "Pricing 3",
  section: "Priser",
  route: "/priser",
  placement: { mode: "after", anchor: "Tjänster" },
};

const ITEM: ShadcnRegistryItem = {
  name: "pricing3",
  type: "registry:block",
  registryDependencies: ["button", "card"],
  files: [{ path: "blocks/pricing3.tsx", type: "registry:block", content: "export function Pricing3() { return <section>Plans</section>; }" }],
};

describe("readRegistryReferenceInstructions", () => {
  it("reads the source on the server and wraps it as a placed registry insert", async () => {
    const read = vi.fn(async () => ITEM);
    const instructions = await readRegistryReferenceInstructions(REFERENCE, { read });
    expect(read).toHaveBeenCalledWith("@shadcnblocks", "pricing3", expect.any(AbortSignal));
    expect(instructions).toContain("**Pricing 3**");
    expect(instructions).toContain("Placering: /priser, direkt efter sektionen ”Tjänster”");
    expect(instructions).toContain("Ankare: Tjänster");
    expect(instructions).toContain("export function Pricing3()");
  });

  it("builds nothing when the registry gives no source code", async () => {
    const cases: Array<ShadcnRegistryItem | null> = [
      null,
      { name: "pricing3", docs: "Only docs" },
      { name: "pricing3", files: [{ path: "blocks/pricing3.tsx", type: "registry:block", content: "  " }] },
    ];
    for (const item of cases) {
      expect(await readRegistryReferenceInstructions(REFERENCE, { read: async () => item })).toBeNull();
    }
    expect(await readRegistryReferenceInstructions(REFERENCE, {
      read: async () => { throw new Error("registry down"); },
    })).toBeNull();
  });

  it("never reads a registry outside the allowed namespaces", async () => {
    const read = vi.fn(async () => ITEM);
    expect(await readRegistryReferenceInstructions({ ...REFERENCE, itemId: "@evil/pricing3" }, { read })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
