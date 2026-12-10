// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  storage: vi.fn(),
  credentials: vi.fn(),
  due: vi.fn(),
  advance: vi.fn(),
  images: vi.fn(),
}));
vi.mock("@/lib/db/services/media", () => ({ hasVideoGenerationStorage: mocks.storage }));
vi.mock("@/lib/media/video-generation-provider", () => ({ getVideoGenerationCredentials: mocks.credentials }));
vi.mock("@/lib/media/video-generation-runner", () => ({ advanceVideoGeneration: mocks.advance }));
vi.mock("@/lib/media/video-generation-store", () => ({ listDueVideoGenerationIds: mocks.due }));
vi.mock("@/lib/media/image-generation-store", () => ({ refundStaleImageGenerations: mocks.images }));

import { GET } from "./route";

const call = (authorization = "Bearer cron-secret") =>
  GET(new Request("http://localhost/api/media/video-generations/reconcile", { headers: { authorization } }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", "cron-secret");
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.credentials.mockReturnValue(null);
  mocks.storage.mockResolvedValue(false);
  mocks.due.mockResolvedValue([]);
  mocks.images.mockResolvedValue({ checked: 1, refunded: 1, errors: 0 });
});
afterEach(() => vi.unstubAllEnvs());

it("refunds dead image orders on every cron run, also without video generation", async () => {
  const response = await call();
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({
    checked: 0, errors: 0, images: { checked: 1, refunded: 1, errors: 0 },
  });
  expect(mocks.images).toHaveBeenCalledOnce();
  expect(mocks.due).not.toHaveBeenCalled();
});

it("keeps advancing videos when the image sweep fails, and reports the failure", async () => {
  mocks.credentials.mockReturnValue({ apiKey: "k" });
  mocks.due.mockResolvedValue(["job"]);
  mocks.images.mockRejectedValue(new Error("db"));
  const response = await call();
  expect(response.status).toBe(503);
  expect(mocks.advance).toHaveBeenCalledExactlyOnceWith("job");

  mocks.images.mockResolvedValue({ checked: 2, refunded: 1, errors: 1 });
  expect((await call()).status).toBe(503);
});

it("rejects calls without the cron secret", async () => {
  expect((await call("Bearer wrong")).status).toBe(401);
  expect(mocks.images).not.toHaveBeenCalled();
});
