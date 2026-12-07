import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";

/**
 * Response cancellation finishes before an engine's async start() finishes
 * persisting and settling. Track that execution separately from stream reads.
 * The context is per request, like the existing LLM usage context; no timers,
 * global account map, or provider cancellation assumptions are involved.
 */
const generationWork = new AsyncLocalStorage<Set<Promise<unknown>>>();

export function runWithGenerationWork<T>(
  run: (completion: () => Promise<void> | undefined) => Promise<T>,
): Promise<T> {
  const work = new Set<Promise<unknown>>();
  return generationWork.run(work, () => run(() =>
    work.size ? Promise.allSettled([...work]).then(() => undefined) : undefined,
  ));
}

/** Wrap the entire engine/plan execution, including finalize and billing. */
export function trackGenerationWork<T>(run: () => Promise<T>): Promise<T> {
  const promise = run();
  const work = generationWork.getStore();
  if (work) {
    work.add(promise);
    // A start() rejection also errors its stream. Mark it handled here until
    // the response owner attaches its allSettled observer.
    void promise.catch(() => {});
  }
  return promise;
}

/**
 * A client that leaves ends the response, and a serverless invocation may
 * freeze with it. Finalize, billing, the receipt's terminal state and the lock
 * releases then stopped halfway: the locks lived out their TTL and the receipt
 * stayed pending. Next's `after()` hands the promise to the platform's
 * `waitUntil`, so this cleanup runs to completion within the route's
 * `maxDuration`. It does not change whether the build itself stops.
 * Outside a request scope (scripts, tests) `after()` throws; nothing can
 * freeze there and the promise runs as before.
 */
export function keepGenerationCleanupAlive(pending: Promise<unknown>): void {
  const settled = pending.then(() => undefined, () => undefined);
  try {
    after(settled);
  } catch {
    void settled;
  }
}
