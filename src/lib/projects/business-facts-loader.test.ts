import { beforeEach, describe, expect, it, vi } from "vitest";

const getProjectData = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/projects", () => ({ getProjectData }));

import { loadBusinessFactsForProject, readBusinessFactsForProject } from "./business-facts-loader";

const META = { business: {
  hours: { mode: "unspecified", week: null },
  contact: { phone: "031-12 34 56", email: null, orgNumber: null, address: null },
} };

describe("business facts loader", () => {
  beforeEach(() => {
    getProjectData.mockReset();
  });

  it("reads the same facts both ways, and null when nothing is saved", async () => {
    getProjectData.mockResolvedValue({ meta: META });
    expect((await readBusinessFactsForProject("p1"))?.contact.phone).toBe("031-12 34 56");
    expect((await loadBusinessFactsForProject("p1"))?.contact.phone).toBe("031-12 34 56");
    getProjectData.mockResolvedValue({ meta: {} });
    expect(await readBusinessFactsForProject("p1")).toBeNull();
    expect(await readBusinessFactsForProject(" ")).toBeNull();
  });

  // B9, finding 3 on 0ab75dabb: the register address guard must tell a read
  // error from «nothing saved»; the generation's own read must never fail.
  it("throws on a DB error in the strict read, and gives null in the generation's read", async () => {
    getProjectData.mockImplementation(async () => { throw new Error("db down"); });
    let strict = "read";
    try {
      await readBusinessFactsForProject("p1");
    } catch (error) {
      strict = (error as Error).message;
    }
    expect(strict).toBe("db down");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await loadBusinessFactsForProject("p1")).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
