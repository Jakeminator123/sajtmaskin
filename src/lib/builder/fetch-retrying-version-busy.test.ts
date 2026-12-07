import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRetryingVersionBusy } from "./fetch-retrying-version-busy";

const busy = () =>
  new Response(JSON.stringify({ error: "busy", code: "version_busy", retryable: true }), { status: 409 });
const ok = () => new Response(JSON.stringify({ normalized: true }), { status: 200 });

function stubFetch(...responses: Array<() => Response>) {
  const fetchMock = vi.fn(async () => (responses.shift() ?? ok)());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const init = { method: "POST", body: JSON.stringify({ versionId: "v1", autoFix: true }) };

describe("fetchRetryingVersionBusy", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("retries a retryable version_busy 409 until the server accepts", async () => {
    const fetchMock = stubFetch(busy, busy, ok);
    const sleep = vi.fn(async () => {});

    const res = await fetchRetryingVersionBusy("/api/x", init, { delaysMs: [1, 2, 3], sleep });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ normalized: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.every((call) => (call as unknown[])[1] === init)).toBe(true);
    expect(sleep.mock.calls).toEqual([[1], [2]]);
  });

  it("is bounded: returns the last busy answer, body unread, after the last delay", async () => {
    const fetchMock = stubFetch(busy, busy, busy, busy);
    const sleep = vi.fn(async () => {});

    const res = await fetchRetryingVersionBusy("/api/x", init, { delaysMs: [1, 2], sleep });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "version_busy" });
  });

  it.each([
    ["a non-retryable 409", () => new Response(JSON.stringify({ code: "conflict" }), { status: 409 })],
    ["a 500", () => new Response(JSON.stringify({ error: "x" }), { status: 500 })],
    ["a 409 without JSON", () => new Response("busy", { status: 409 })],
  ])("does not retry %s", async (_label, response) => {
    const fetchMock = stubFetch(response);
    const sleep = vi.fn(async () => {});

    await fetchRetryingVersionBusy("/api/x", init, { delaysMs: [1], sleep });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
