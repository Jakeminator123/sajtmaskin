import { describe, expect, it, vi } from "vitest";
// No database may be touched by old callers or by the public prompt API for private receipts.
vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: true }));
import { acceptBuildRequest, identifyBuildRequest, replayBuildRequest, validBuildRequestId } from "./build-request";
import { consumePromptHandoffForOwner, getPromptHandoffByIdForOwner } from "./projects";

describe("build request boundaries", () => {
  const key = "11111111-1111-4111-8111-111111111111";
  const req = (session = "old-session") => new Request("https://example.test/stream", { headers: { "x-build-request-id": key, cookie: session } });
  it("identifies a signed-in order independently of its rotatable session", () => {
    expect(identifyBuildRequest(req(), "u", "p", { message: "same" }))
      .toEqual(identifyBuildRequest(req("new-session"), "u", "p", { message: "same" }));
  });
  it("scopes the unique claim to the authenticated user and project", () => {
    const a = identifyBuildRequest(req(), "u", "p", {});
    expect(identifyBuildRequest(req(), "other", "p", {})?.id).not.toBe(a?.id);
    expect(identifyBuildRequest(req(), "u", "other", {})?.id).not.toBe(a?.id);
  });
  it("canonicalizes key ordering but detects a changed order", () => {
    expect(identifyBuildRequest(req(), "u", "p", { a: 1, b: 2 }))
      .toEqual(identifyBuildRequest(req(), "u", "p", { b: 2, a: 1 }));
    expect(identifyBuildRequest(req(), "u", "p", { message: "new" })?.digest)
      .not.toBe(identifyBuildRequest(req(), "u", "p", { message: "old" })?.digest);
  });
  it("preserves callers without a key without loading the database", async () => {
    expect(identifyBuildRequest(new Request("https://example.test"), "u", "p", {})).toBeNull();
    expect(await acceptBuildRequest(null)).toBeNull();
    expect(await replayBuildRequest(null)).toBeNull();
  });
  it("rejects malformed or empty ids", () => {
    expect(validBuildRequestId("")).toBe(false);
    expect(validBuildRequestId("not-an-id")).toBe(false);
    expect(validBuildRequestId(null)).toBe(true);
  });
  it("neither exposes nor consumes private build receipts through the ordinary prompt API", async () => {
    const id = identifyBuildRequest(req(), "u", "p", {})!.id;
    expect(await getPromptHandoffByIdForOwner(id, { userId: "u" })).toBeNull();
    expect(await consumePromptHandoffForOwner(id, { userId: "u" })).toBeNull();
  });
});
