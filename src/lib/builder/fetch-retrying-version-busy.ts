/**
 * Waits between attempts, about two minutes in total: long enough for a normal
 * post-build verify/repair to release the version lock, bounded so a stuck
 * lock never keeps retrying.
 */
export const VERSION_BUSY_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000, 30_000, 60_000];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `fetch` that repeats the request while the server answers the retryable
 * 409 `version_busy` (a verify/repair job holds the version lock, nothing was
 * written). Any other answer, or the last busy answer, is returned unread so
 * the caller keeps its own handling. `init.body` must be re-sendable (a string).
 */
export async function fetchRetryingVersionBusy(
  url: string,
  init: RequestInit,
  options: { delaysMs?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<Response> {
  const { delaysMs = VERSION_BUSY_RETRY_DELAYS_MS, sleep = wait } = options;
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, init);
    if (response.status !== 409 || attempt >= delaysMs.length) return response;
    const payload = (await response
      .clone()
      .json()
      .catch(() => null)) as { code?: unknown; retryable?: unknown } | null;
    if (payload?.code !== "version_busy" || payload.retryable !== true) return response;
    await sleep(delaysMs[attempt]!);
  }
}
