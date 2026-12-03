import { usePathname } from "next/navigation";
import { describe, expect, it, vi } from "vitest";
import { OpenClawChatLazy } from "./OpenClawChatLazy";

vi.mock("next/navigation", () => ({ usePathname: vi.fn() }));

describe("global Sajtagent", () => {
  it.each(["/demo", "/demo/builder", "/builder-lab", "/atlas/chatt", "/rosa"])("lämnar %s åt den simulerade agenten", (path) => {
    vi.mocked(usePathname).mockReturnValue(path);
    expect(OpenClawChatLazy()).toBeNull();
  });

  it.each(["/", "/builder", "/atlas"])("behåller den ordinarie agentintegrationen på %s", (path) => {
    vi.mocked(usePathname).mockReturnValue(path);
    expect(OpenClawChatLazy()).not.toBeNull();
  });
});
