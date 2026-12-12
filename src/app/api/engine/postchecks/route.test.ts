import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const select = vi.hoisted(() => vi.fn());
const run = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/chat-repository-pg", () => ({ listServerPostcheckCandidates: select }));
vi.mock("@/lib/gen/verify/server-verify", () => ({ runVersionPostchecks: run }));
import { GET, maxDuration } from "./route";

describe("unscheduled server postchecks entry", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "secret");
    vi.stubEnv("SAJTMASKIN_POSTCHECKS_SCHEDULE_ENABLED", "1");
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    select.mockReset().mockResolvedValue([{ chatId: "c1", versionId: "v1" }, { chatId: "c2", versionId: "v2" }]);
    run.mockReset().mockResolvedValue({ kind: "stop", reason: "starting", retryable: true });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const request = (auth = "Bearer secret") => new Request("https://example.com/api/engine/postchecks", { headers: { authorization: auth } });

  it.each(["", " "])("requires a nonempty secret even locally (%j)", async secret => {
    vi.stubEnv("CRON_SECRET", secret); vi.stubEnv("VERCEL_ENV", "");
    expect((await GET(request())).status).toBe(401);
    expect(select).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled();
  });
  it.each(["", "secret", "Bearer wrong", "Bearer secret-extra"])("rejects unauthorized credentials (%j)", async auth => {
    expect((await GET(request(auth))).status).toBe(401); expect(select).not.toHaveBeenCalled();
  });
  it.each([undefined, "", "0", "false", "true", "2026-10-14", "1 "])("does no work unless explicitly enabled (%j)", async value => {
    vi.stubEnv("SAJTMASKIN_POSTCHECKS_SCHEDULE_ENABLED", value);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, skipped: "disabled" });
    expect(select).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled();
  });
  it("still requires authentication when disabled", async () => {
    vi.stubEnv("SAJTMASKIN_POSTCHECKS_SCHEDULE_ENABLED", "0");
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect(select).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled();
  });
  it("runs at most two candidates serially with the same ORIGINAL request deadline", async () => {
    let running = false;
    run.mockImplementation(async () => { expect(running).toBe(false); running = true; await Promise.resolve(); running = false; return { kind: "continue" }; });
    select.mockResolvedValue([{ chatId: "c1", versionId: "v1" }, { chatId: "c2", versionId: "v2" }, { chatId: "c3", versionId: "v3" }]);
    expect((await GET(request())).status).toBe(200);
    const deadline = 1_000 + maxDuration * 1000 - 20_000;
    expect(select).toHaveBeenCalledWith(2, deadline);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.map(([input]) => input.deadlineEpochMs)).toEqual([deadline, deadline]);
    expect(run.mock.calls.map(([input]) => input.entry)).toEqual(["resume", "resume"]);
  });
  it("does not start another candidate after selection/previous work uses the batch budget", async () => {
    run.mockImplementationOnce(async input => { vi.mocked(Date.now).mockReturnValue(input.deadlineEpochMs); return { kind: "stop" }; });
    await GET(request()); expect(run).toHaveBeenCalledTimes(1);
  });
  it("an expired selection budget starts no candidate", async () => {
    select.mockImplementationOnce(async (_limit, deadline) => { vi.mocked(Date.now).mockReturnValue(deadline); return [{ chatId: "c", versionId: "v" }]; });
    await GET(request()); expect(run).not.toHaveBeenCalled();
  });
  it("fails closed on a selection error", async () => {
    select.mockRejectedValueOnce(new Error("database double unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await GET(request());
    expect(response.status).toBe(503); expect(run).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({ error: "Postchecks unavailable", runId: expect.stringMatching(UUID) });
  });
  it.each([undefined, ""])("denies a hosted preview without its own secret (%j)", async secret => {
    vi.stubEnv("CRON_SECRET", secret); vi.stubEnv("VERCEL_ENV", "preview");
    expect((await GET(request("Bearer "))).status).toBe(401);
    expect((await GET(request("Bearer undefined"))).status).toBe(401);
    expect(select).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled();
  });
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("bounded run status (F24)", () => {
  const log = vi.fn();
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "secret");
    vi.stubEnv("SAJTMASKIN_POSTCHECKS_SCHEDULE_ENABLED", "1");
    vi.spyOn(console, "info").mockImplementation(log.mockReset());
    select.mockReset().mockResolvedValue([{ chatId: "chat-a", versionId: "ver-a" }, { chatId: "chat-b", versionId: "ver-b" }]);
    // A gate stop carries the full HTTP projection the route used to serialize.
    run.mockReset()
      .mockResolvedValueOnce({ body: { passed: false, checks: [{ output: "src/app/page.tsx: secret-ish build log" }] }, status: 422,
        kind: "stop", reason: "quality_gate_failed", retryable: false, vmGatePassed: false, promoted: false })
      .mockResolvedValueOnce({ kind: "continue", filesRevision: "rev-b", vmGatePassed: true, promoted: true, advisory: false });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  const request = (headers: Record<string, string> = {}) => new Request("https://example.com/api/engine/postchecks",
    { headers: { authorization: "Bearer secret", ...headers } });

  it("returns a run ID and counts, never the outcome, versions or chats", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ ok: true, runId: expect.stringMatching(UUID), selected: 2, started: 2,
      outcomes: { continue: 1, stop: 1, superseded: 0 }, reasons: { quality_gate_failed: 1 } });
    const text = JSON.stringify(body);
    for (const leaked of ["outcome\"", "results", "checks", "secret-ish", "ver-a", "ver-b", "chat-a", "rev-b"]) {
      expect(text).not.toContain(leaked);
    }
  });
  it("each run has its own ID, and the per-version log lines carry it with the schedule's execution ID", async () => {
    const first = await (await GET(request({ "ce-id": "schx_abc123" }))).json();
    run.mockResolvedValue({ kind: "stop", reason: "lease_busy", retryable: true });
    const second = await (await GET(request())).json();
    expect(first.runId).not.toBe(second.runId);
    expect(second.reasons).toEqual({ lease_busy: 2 });
    const lines = log.mock.calls.map(([tag, json]) => ({ tag, ...JSON.parse(json as string) }));
    expect(lines.slice(0, 2)).toEqual([
      { tag: "[postchecks schedule]", runId: first.runId, executionId: "schx_abc123", chatId: "chat-a", versionId: "ver-a",
        kind: "stop", reason: "quality_gate_failed" },
      { tag: "[postchecks schedule]", runId: first.runId, executionId: "schx_abc123", chatId: "chat-b", versionId: "ver-b",
        kind: "continue", reason: null },
    ]);
    expect(lines.slice(2).every(line => line.runId === second.runId && line.executionId === null)).toBe(true);
  });
  it("counts an unexpected reason or cause shape as `other` instead of echoing it", async () => {
    run.mockReset()
      .mockResolvedValueOnce({ kind: "stop", reason: "contains spaces and /path", retryable: true })
      .mockResolvedValueOnce({ kind: "superseded", cause: "newer_version", forceBuildCheck: false, contextRetryUsed: false });
    const body = await (await GET(request({ "ce-id": "x".repeat(200) }))).json();
    expect(body.outcomes).toEqual({ continue: 0, stop: 1, superseded: 1 });
    expect(body.reasons).toEqual({ other: 1, newer_version: 1 });
    expect(JSON.parse(log.mock.calls[0][1] as string).executionId).toBeNull();
  });
  it("marks its wakes as scheduled and counts the restart-cap stop under its fixed code", async () => {
    run.mockReset().mockResolvedValue({ kind: "stop", reason: "resume_scheduled_restarts_exhausted", retryable: false });
    const body = await (await GET(request())).json();
    expect(run.mock.calls.map(([input]) => input.trigger)).toEqual(["schedule", "schedule"]);
    expect(body.reasons).toEqual({ resume_scheduled_restarts_exhausted: 2 });
  });
  it("caps the run at two versions even if selection returns more", async () => {
    run.mockReset().mockResolvedValue({ kind: "stop", reason: "lease_busy", retryable: true });
    select.mockResolvedValue([1, 2, 3, 4].map(n => ({ chatId: `c${n}`, versionId: `v${n}` })));
    const body = await (await GET(request())).json();
    expect(run).toHaveBeenCalledTimes(2);
    expect(body).toMatchObject({ selected: 2, started: 2 });
  });
});
