import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";

/**
 * Response cancellation finishes before an engine's async start() finishes
 * persisting and settling. Track that execution separately from stream reads.
 * The context is per request, like the existing LLM usage context; no global
 * account map or provider cancellation assumptions are involved.
 *
 * H24: the run also owns the build's abort signal. A build with a durable
 * receipt (`outlivesClient`) no longer stops when its client leaves: only an
 * explicit stop (Avbryt, through the receipt) aborts it. Without a receipt
 * there is no way to reach the build again, so it still follows the client.
 */
type GenerationRun = {
  work: Set<Promise<unknown>>;
  controller: AbortController;
  clientSignal?: AbortSignal;
  outlivesClient: boolean;
  watchers: Set<() => void>;
};

const generationWork = new AsyncLocalStorage<GenerationRun>();

export type GenerationRunOptions = {
  /** The request's own signal: it fires when the client's connection closes. */
  clientSignal?: AbortSignal;
  /** The build has a receipt the customer can come back to and stop through. */
  outlivesClient?: boolean;
};

/** Why a build stopped when the customer pressed Avbryt. Abort-shaped, with no provider code. */
export class GenerationStoppedError extends Error {
  override name = "AbortError";
  constructor() {
    super("Bygget stoppades av kunden");
  }
}

async function settleAll(work: Set<Promise<unknown>>): Promise<void> {
  let seen = -1;
  while (work.size !== seen) {
    seen = work.size;
    await Promise.allSettled([...work]);
  }
}

export function runWithGenerationWork<T>(
  run: (completion: () => Promise<void> | undefined) => Promise<T>,
  options: GenerationRunOptions = {},
): Promise<T> {
  const state: GenerationRun = {
    work: new Set(),
    controller: new AbortController(),
    clientSignal: options.clientSignal,
    outlivesClient: options.outlivesClient === true,
    watchers: new Set(),
  };
  const client = options.clientSignal;
  const followClient = () => state.controller.abort(client?.reason);
  if (client && !state.outlivesClient) {
    if (client.aborted) followClient();
    else client.addEventListener("abort", followClient, { once: true });
  }
  let ended!: () => void;
  const lifetime = new Promise<void>((resolve) => { ended = resolve; });
  // Registered before any work starts. A platform that ends the invocation
  // when the client disconnects keeps it alive for promises handed to
  // waitUntil (Vercel's `supportsCancellation`), so the pre-stream phase
  // (brief, orchestration) survives a closed tab too.
  if (state.outlivesClient) keepGenerationCleanupAlive(lifetime);
  const completion = () =>
    state.work.size ? Promise.allSettled([...state.work]).then(() => undefined) : undefined;
  return generationWork.run(state, async () => {
    try {
      return await run(completion);
    } finally {
      void settleAll(state.work).then(() => {
        for (const stop of state.watchers) stop();
        state.watchers.clear();
        client?.removeEventListener("abort", followClient);
        ended();
      });
    }
  });
}

/**
 * An order that got no receipt (no project to key it by) cannot be followed
 * or stopped again, so its build stops with its client after all.
 */
export function followClientAfterAll(): void {
  const state = generationWork.getStore();
  if (!state?.outlivesClient) return;
  state.outlivesClient = false;
  const client = state.clientSignal;
  if (!client) return;
  const follow = () => state.controller.abort(client.reason);
  if (client.aborted) follow();
  else client.addEventListener("abort", follow, { once: true });
}

/** Wrap the entire engine/plan execution, including finalize and billing. */
export function trackGenerationWork<T>(run: () => Promise<T>): Promise<T> {
  const promise = run();
  const work = generationWork.getStore()?.work;
  if (work) {
    work.add(promise);
    // A start() rejection also errors its stream. Mark it handled here until
    // the response owner attaches its allSettled observer.
    void promise.catch(() => {});
  }
  return promise;
}

/**
 * The signal a build's own work stops on: models, pre-stream calls, metrics.
 * Inside a run that outlives its client it fires only on Avbryt. Outside a
 * run (scripts, direct calls in tests) it is the request's signal, as before.
 */
export function generationAbortSignal(req: Request): AbortSignal {
  return generationWork.getStore()?.controller.signal ?? req.signal;
}

/** How often a running build reads its receipt for Avbryt from another instance. */
export const GENERATION_STOP_POLL_MS = 2_000;
/** A read still unanswered after this many intervals no longer holds back the next one. */
const STOP_READ_PATIENCE_INTERVALS = 5;
/** Reads given up on may each still hold a database connection the build needs, so they stay few. */
const MAX_ABANDONED_STOP_READS = 2;
const runsHere = new Map<string, AbortController>();
const unref = (timer: unknown) => (timer as { unref?: () => void }).unref?.();

/**
 * Follow the build's receipt for an explicit stop. Avbryt may land on any
 * instance, so the stop is written to shared state and read here; the poll
 * ends with the run. Read errors are ignored: a build is never stopped on a
 * guess, and the next read tries again. A read that never answers (a
 * connection the pooler dropped silently) is given up on after a few
 * intervals, so one hung read cannot make the build impossible to stop; its
 * late answer still counts.
 */
export function watchGenerationStop(
  id: string,
  stopRequested: () => Promise<boolean>,
  intervalMs = GENERATION_STOP_POLL_MS,
): void {
  const state = generationWork.getStore();
  if (!state) return;
  const { controller } = state;
  if (controller.signal.aborted) return;
  runsHere.set(id, controller);
  let reading = false;
  let abandoned = 0;
  let patience: ReturnType<typeof setTimeout> | null = null;
  const timer = setInterval(() => {
    if (reading || abandoned >= MAX_ABANDONED_STOP_READS || controller.signal.aborted) return;
    reading = true;
    let givenUp = false;
    const waiting = setTimeout(() => {
      givenUp = true;
      abandoned += 1;
      reading = false;
    }, intervalMs * STOP_READ_PATIENCE_INTERVALS);
    unref(waiting);
    patience = waiting;
    // Started inside the chain: a reader that throws at once is a failed read too.
    void Promise.resolve().then(stopRequested)
      .then((stop) => { if (stop) controller.abort(new GenerationStoppedError()); }, () => {})
      .finally(() => {
        clearTimeout(waiting);
        if (givenUp) abandoned -= 1;
        else reading = false;
      });
  }, intervalMs);
  unref(timer);
  const stop = () => {
    clearInterval(timer);
    if (patience) clearTimeout(patience);
    if (runsHere.get(id) === controller) runsHere.delete(id);
  };
  controller.signal.addEventListener("abort", stop, { once: true });
  state.watchers.add(stop);
}

/** Avbryt that reaches the instance running the build stops it at once. */
export function stopGenerationHere(id: string): boolean {
  const controller = runsHere.get(id);
  if (!controller) return false;
  controller.abort(new GenerationStoppedError());
  return true;
}

/**
 * The build no longer depends on the client reading its stream. A pump reads
 * the build's SSE body to its end, so the lock releases at its end and the
 * engine's cancel path never runs because a tab closed. The client gets the
 * bytes while it is connected; once it leaves, writes stop and nothing throws.
 * Avbryt (the run's signal) cancels the body like a disconnect did before, so
 * a stopped build finishes, bills and releases exactly as it did then.
 * Responses of runs that follow their client are returned untouched.
 */
export function detachGenerationFromClient(response: Response): Response {
  const state = generationWork.getStore();
  const source = response.body;
  if (!state?.outlivesClient || !source) return response;
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return response;
  const client = state.clientSignal;
  const buildSignal = state.controller.signal;
  const reader = source.getReader();
  let downstream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const leave = () => {
    const controller = downstream;
    downstream = null;
    try { controller?.close(); } catch { /* already closed */ }
  };
  const stopBuild = () => {
    leave();
    reader.cancel(buildSignal.reason).catch(() => {});
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) { downstream = controller; },
    cancel() { downstream = null; },
  });
  // A client already gone gets an ended body, never one left open for good.
  if (client?.aborted) leave();
  else client?.addEventListener("abort", leave, { once: true });
  if (buildSignal.aborted) stopBuild();
  else buildSignal.addEventListener("abort", stopBuild, { once: true });
  const pump = trackGenerationWork(async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        try { downstream?.enqueue(value); } catch { downstream = null; }
      }
      leave();
    } catch (error) {
      const controller = downstream;
      downstream = null;
      try { controller?.error(error); } catch { /* already closed */ }
    } finally {
      client?.removeEventListener("abort", leave);
      buildSignal.removeEventListener("abort", stopBuild);
    }
  });
  keepGenerationCleanupAlive(pump);
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/**
 * A client that leaves ends the response, and a serverless invocation may
 * freeze with it. Finalize, billing, the receipt's terminal state and the lock
 * releases then stopped halfway: the locks lived out their TTL and the receipt
 * stayed pending. Next's `after()` hands the promise to the platform's
 * `waitUntil`, so this cleanup runs to completion within the route's
 * `maxDuration`. Outside a request scope (scripts, tests) `after()` throws;
 * nothing can freeze there and the promise runs as before.
 */
export function keepGenerationCleanupAlive(pending: Promise<unknown>): void {
  const settled = pending.then(() => undefined, () => undefined);
  try {
    after(settled);
  } catch {
    void settled;
  }
}
