import { afterEach, describe, expect, it, vi } from "vitest";
import { readIntEnv } from "./env-read-int";

describe("readIntEnv", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns the fallback for unset, blank and non-numeric values", () => {
    vi.stubEnv("TEST_INT", "");
    expect(readIntEnv("TEST_INT", 7, 1, 10)).toBe(7);
    vi.stubEnv("TEST_INT", "   ");
    expect(readIntEnv("TEST_INT", 7, 1, 10)).toBe(7);
    vi.stubEnv("TEST_INT", "abc");
    expect(readIntEnv("TEST_INT", 7, 1, 10)).toBe(7);
    expect(readIntEnv("TEST_INT_UNSET", 7, 1, 10)).toBe(7);
  });

  it("floors and clamps numeric values", () => {
    vi.stubEnv("TEST_INT", "4.9");
    expect(readIntEnv("TEST_INT", 7, 1, 10)).toBe(4);
    vi.stubEnv("TEST_INT", "0");
    expect(readIntEnv("TEST_INT", 7, 1, 10)).toBe(1);
    vi.stubEnv("TEST_INT", "99");
    expect(readIntEnv("TEST_INT", 7, 1, 10)).toBe(10);
  });
});
