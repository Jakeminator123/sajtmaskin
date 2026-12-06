import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const readDevLogEntries = vi.hoisted(() => vi.fn(() => []));

vi.mock("@/lib/auth/admin", () => ({
  requireAdminAccess: () => Promise.resolve({ ok: true, user: { id: "admin_1" } }),
}));
vi.mock("@/lib/logging/dev-log-reader", () => ({
  isDevLogViewerEnabled: () => true,
  readAvailableDevLogSlugs: () => [],
  readDevLogEntries,
}));

import { GET as getFrontlogs } from "./route";
import { GET as getDevLog } from "../../dev-log/route";

describe.each([
  { path: "/api/admin/frontlogs", get: getFrontlogs, defaultLimit: 120, maxLimit: 300 },
  { path: "/api/dev-log", get: getDevLog, defaultLimit: 200, maxLimit: 500 },
])("GET $path", ({ path, get, defaultLimit, maxLimit }) => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["", defaultLimit],
    ["?limit=invalid", defaultLimit],
    ["?limit=17", 17],
    ["?limit=999", maxLimit],
  ])("uses the expected limit for %s", async (query, expected) => {
    const response = await get(new NextRequest(`http://localhost${path}${query}`));

    expect(response.status).toBe(200);
    expect(readDevLogEntries).toHaveBeenCalledWith({ slug: null, limit: expected });
  });
});
