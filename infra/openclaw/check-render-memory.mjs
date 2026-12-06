import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

// Run from the installed, pinned openclaw package root, including in imagebuild:
// node --test /tmp/check-render-memory.mjs
const packageRoot = process.cwd();
const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
assert.equal(manifest.name, "openclaw");
assert.equal(manifest.version, "2026.10.34", "re-audit hashed upstream owners on version changes");
const upstream = (name) => pathToFileURL(path.join(packageRoot, "dist", name)).href;
const memoryLimit = 2 * 1024 ** 3;
const observedRss = 1_931_137_024;
let importSequence = 0;

// Isolate all upstream config, router and stability-recorder initialization before imports.
const scratchParent = path.resolve(tmpdir());
const scratch = mkdtempSync(path.join(scratchParent, "openclaw-render-memory-test-"));
const isolatedEnvironment = {
  HOME: scratch, USERPROFILE: scratch, OPENCLAW_HOME: scratch,
  OPENCLAW_STATE_DIR: path.join(scratch, "state"),
  OPENCLAW_CONFIG_PATH: path.join(scratch, "openclaw.json"),
  OPENCLAW_LOG_LEVEL: "silent",
};
const previousEnvironment = new Map(Object.keys(isolatedEnvironment).map((key) => [key, process.env[key]]));
Object.assign(process.env, isolatedEnvironment);
after(() => {
  for (const [key, value] of previousEnvironment) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  assert.equal(path.dirname(path.resolve(scratch)), scratchParent);
  rmSync(scratch, { recursive: true, force: true });
});

async function heartbeatFixture(t, render) {
  // The upstream module captures constrainedMemory during import, not at each tick.
  t.mock.method(process, "constrainedMemory", () => memoryLimit);
  let rss = 0;
  t.mock.method(process, "memoryUsage", Object.assign(() => ({
    rss, heapTotal: 32 * 1024 ** 2, heapUsed: 16 * 1024 ** 2,
    external: 0, arrayBuffers: 0,
  }), { rss: () => rss }));
  const previousRender = process.env.RENDER;
  if (render === undefined) delete process.env.RENDER;
  else process.env.RENDER = render;
  t.after(() => {
    if (previousRender === undefined) delete process.env.RENDER;
    else process.env.RENDER = previousRender;
  });
  const diagnostics = await import(upstream("diagnostic-events-C91J-XX8.mjs"));
  const wasEnabled = diagnostics.t();
  diagnostics.b(true);
  t.after(() => diagnostics.b(wasEnabled));
  const pressure = [];
  const unsubscribe = diagnostics.g((event) => {
    if (event.type === "diagnostic.memory.pressure") pressure.push(event);
  });
  t.after(unsubscribe);
  const releases = [];
  const signal = channel("openclaw.memory.critical");
  const onRelease = () => releases.push(true);
  signal.subscribe(onRelease);
  t.after(() => signal.unsubscribe(onRelease));
  const heartbeat = await import(upstream("diagnostic-IOLFOMuf.mjs") + `?memory-regression=${++importSequence}`);
  const controller = new AbortController();
  let scheduled;
  const now = Date.now();
  const scheduler = {
    signal: controller.signal,
    now: () => now,
    schedule(job) {
      assert.equal(job.id, "diagnostic-heartbeat");
      assert.equal(typeof job.run, "function");
      scheduled = job;
      return { cancel() {} };
    },
  };
  t.after(() => { controller.abort(); heartbeat.p(); });
  heartbeat.f(scheduler, { diagnostics: { enabled: true } }, { sampleLiveness: () => null });
  assert.ok(scheduled, "the real upstream heartbeat must be scheduled");
  return {
    pressure, releases,
    tick(bytes) { rss = bytes; scheduled.run(); },
  };
}

test("RSS warning requests owner cleanup only on Render; upstream diagnostics stay intact", async (t) => {
  const cases = [
    { name: "below 80% on Render", render: "true", ratio: 0.79, level: undefined, releases: 0 },
    { name: "exactly 80% on Render", render: "true", ratio: 0.8, level: "warning", releases: 1 },
    { name: "observed warning RSS on Render", render: "true", rss: observedRss, level: "warning", releases: 1 },
    { name: "observed warning RSS outside Render", render: undefined, rss: observedRss, level: "warning", releases: 0 },
    { name: "Render flag must be exactly true", render: "false", rss: observedRss, level: "warning", releases: 0 },
    { name: "critical outside Render", render: undefined, ratio: 0.95, level: "critical", releases: 1 },
    { name: "critical on Render publishes once", render: "true", ratio: 0.95, level: "critical", releases: 1 },
  ];
  for (const entry of cases) await t.test(entry.name, async (subtest) => {
    const fixture = await heartbeatFixture(subtest, entry.render);
    const rss = entry.rss ?? Math.floor(memoryLimit * entry.ratio);
    fixture.tick(rss);
    assert.equal(fixture.pressure.length, entry.level ? 1 : 0);
    if (entry.level) {
      assert.equal(fixture.pressure[0].level, entry.level);
      assert.equal(fixture.pressure[0].reason, "rss_threshold");
      assert.equal(fixture.pressure[0].limitBytes, memoryLimit);
      assert.equal(fixture.pressure[0].usedBytes, rss);
    }
    assert.equal(fixture.releases.length, entry.releases, "owner cleanup publication count");
  });
});

async function waitFor(predicate, description) {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, description);
    await delay(10);
  }
}

async function createTestPool(maxWorkers) {
  const { t: WorkerTaskPool } = await import(upstream("worker-task-pool-B2ghcL8x.mjs"));
  const workerSource = `
    import { n as serveWorkerTasks } from ${JSON.stringify(upstream("worker-task-server-D07ypA-B.mjs"))};
    serveWorkerTasks(async ({ gate }) => {
      if (gate) {
        const state = new Int32Array(gate);
        Atomics.compareExchange(state, 0, 0, 1);
        while (Atomics.load(state, 0) === 1) await Atomics.waitAsync(state, 0, 1).value;
      }
      return "completed";
    });
  `;
  return new WorkerTaskPool({
    workerUrl: new URL("data:text/javascript," + encodeURIComponent(workerSource)),
    maxWorkers, idleTimeoutMs: 60_000,
  });
}

test("Render warning retires a real upstream idle worker and preserves its active sibling", { timeout: 25_000 }, async (t) => {
  const pool = await createTestPool(2);
  const gate = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const state = new Int32Array(gate);
  let active;
  t.after(async () => {
    Atomics.store(state, 0, 2);
    Atomics.notify(state, 0);
    await Promise.allSettled([pool.close(), active]);
  });
  active = pool.run({ gate }, {});
  // Cleanup may close admission before a slow worker starts; observe that rejection immediately.
  active.catch(() => {});
  await waitFor(() => Atomics.load(state, 0) === 1, "active upstream worker starts");
  assert.equal(await pool.run({}, {}), "completed");
  assert.equal(pool.getSnapshot().workers, 2);
  assert.equal(pool.getSnapshot().activeTasks, 1);
  const fixture = await heartbeatFixture(t, "true");
  fixture.tick(observedRss);
  assert.equal(fixture.releases.length, 1, "Render RSS warning reaches the actual pool owner");
  await waitFor(() => pool.getSnapshot().workers === 1, "idle upstream worker retires");
  assert.equal(pool.getSnapshot().activeTasks, 1, "active task remains admitted");
  Atomics.store(state, 0, 2);
  Atomics.notify(state, 0);
  assert.equal(await active, "completed", "active upstream task finishes normally");
});

test("a worker starting after gate release cannot overwrite cleanup's unlocked state", { timeout: 20_000 }, async (t) => {
  const pool = await createTestPool(1);
  t.after(() => pool.close());
  const gate = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const state = new Int32Array(gate);
  Atomics.store(state, 0, 2);
  assert.equal(await pool.run({ gate }, { timeoutMs: 10_000 }), "completed");
  assert.equal(Atomics.load(state, 0), 2, "late worker preserves the pre-released gate");
});
