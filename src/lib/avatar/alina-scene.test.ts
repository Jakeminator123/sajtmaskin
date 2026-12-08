// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";

function sceneFunctions(...names: string[]) {
  const source = readFileSync(path.join(process.cwd(), "public/video/alina/presenter-v2/SCEN/studio.js"), "utf8");
  const parsed = ts.createSourceFile("studio.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  // Execute the shipped request and queue functions, with only scene/media effects stubbed.
  return names.map(name => {
    const node = parsed.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (!node) throw Error(`Missing scene function: ${name}`);
    return node.getText(parsed);
  }).join("\n");
}

it("never warms on greeting or a stale timer in an inactive tab", () => {
  let now = 100_000;
  const api = vi.fn().mockResolvedValue({});
  const timers: Array<() => void> = [];
  const scene = {
    Date: {now: () => now}, document: {hidden: false}, api,
    config: {enabled: true, method: "musetalk", entrance: false}, connected: true,
    lastTouch: 0, lastWarmInput: 0, lastActivity: 0, touchTimer: 0, editing: false,
    wake: vi.fn(), scheduleSleep: vi.fn(), showRuntime: vi.fn(), clearTimeout: vi.fn(),
    setTimeout: (fn: () => void) => timers.push(fn), playIdle: vi.fn(), queueSpeech: vi.fn(),
  };
  const {greet, markActivity} = runInNewContext(
    sceneFunctions("markActivity", "greet") + "\n({greet,markActivity});", scene);
  greet();
  expect(api).not.toHaveBeenCalled();
  expect(timers).toHaveLength(0);
  markActivity(true);
  expect(api).toHaveBeenCalledTimes(1);
  now += 100;
  markActivity(true);
  now += 16 * 60_000;
  timers.pop()!();
  expect(api).toHaveBeenCalledTimes(1);
  expect(timers).toHaveLength(0);
  scene.config.method = "visemes";
  markActivity(true);
  expect(api).toHaveBeenCalledTimes(1);
});

it("retries a temporary job-read 503 without submitting or paying for a new speech job", async () => {
  const functions = sceneFunctions("api", "queueSpeech");
  const job = "a".repeat(32);
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({id: job, status: "pending", text: "Hej!"}))
    .mockResolvedValueOnce(Response.json({error: "Tillfälligt avbrott"}, {status: 503}))
    .mockResolvedValueOnce(Response.json({status: "ready", timings: {method: "visemes"}}));
  const readySpeech: Array<{url: string; text: string}> = [];
  const sleep = vi.fn().mockResolvedValue(undefined);
  const speakReady = vi.fn();
  const queueSpeech = runInNewContext(functions + "\nqueueSpeech;", {
    fetch, config: {enabled: true, method: "visemes"}, connected: true,
    epoch: 0, answerPending: true, speechInFlight: null, readySpeech,
    speechParts: (text: string) => [text], phase: "A-IDLE", editing: false,
    el: () => ({textContent: ""}), showTranscript: vi.fn(), sleep, speakReady, markActivity: vi.fn(),
  }) as (body: {kind: string; text: string}) => Promise<boolean>;

  expect(await queueSpeech({kind: "reply", text: "Hej!"})).toBe(true);
  expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    ["/api/alina/speech", "POST"],
    ["/api/alina/jobs/" + job + "?wait=1", "GET"],
    ["/api/alina/jobs/" + job + "?wait=1", "GET"],
  ]);
  expect(sleep).toHaveBeenCalledWith(500);
  expect(readySpeech).toMatchObject([{url: "/api/alina/media/" + job, text: "Hej!"}]);
  expect(speakReady).toHaveBeenCalledTimes(1);
});

it("hands a refused or failed reply back to the chat as text, never for a director's audition (H30)", async () => {
  const functions = sceneFunctions("api", "queueSpeech");
  const line = {textContent: ""};
  const unavailable = vi.fn();
  const fetch = vi.fn(async () => Response.json({error: "Alinas röst är inte tillgänglig just nu."}, {status: 429}));
  const queueSpeech = runInNewContext(functions + "\nqueueSpeech;", {
    fetch, config: {enabled: true, method: "visemes"}, connected: true, epoch: 0, readySpeech: [],
    speechParts: (text: string) => [text], el: () => line, unavailable,
  }) as (body: {kind: string; text: string}, options?: {audition: boolean}) => Promise<boolean>;
  expect(await queueSpeech({kind: "reply", text: "Hej!"})).toBe(false);
  expect(line.textContent).toBe("Alinas röst är inte tillgänglig just nu.");
  expect(unavailable).toHaveBeenCalledOnce();
  expect(await queueSpeech({kind: "reply", text: "Hej!"}, {audition: true})).toBe(false);
  expect(unavailable).toHaveBeenCalledOnce();
});

it.each([
  [true, false, 1],
  [false, false, 0],
  [true, true, 0],
])("tells only an embedding chat that the scene is text-only (embedded=%s, editing=%s)", (embedded, editing, posts) => {
  const parent = {postMessage: vi.fn()};
  const unavailable = runInNewContext(sceneFunctions("unavailable") + "\nunavailable;", {
    embedded, editing, parent, window: {}, location: {origin: "https://site.example"},
  }) as () => void;
  unavailable();
  expect(parent.postMessage).toHaveBeenCalledTimes(posts);
  if (posts) expect(parent.postMessage).toHaveBeenCalledWith({type: "alina:unavailable"}, "https://site.example");
});

it("sends a fitting spoken answer in a single clip and keeps every job within the speech API limit", () => {
  const split = runInNewContext(sceneFunctions("speechParts") + "\nspeechParts;") as (text: string) => string[];
  const sentence = "Jag vill gärna börja med menyn och sedan lägga till en bokningsknapp. ";
  const answer = sentence.repeat(4).trim();
  expect(split(answer)).toEqual([answer]);
  const long = sentence.repeat(15).trim();
  const parts = split(long);
  expect(parts.join(" ")).toBe(long);
  expect(parts.every(part => part.length <= 450)).toBe(true);
});

it("leaves the blue ledge clear in a conversation and preserves the director transcript", () => {
  const line = {textContent: ""};
  const scene = {embedded: true, el: () => line};
  const show = runInNewContext(sceneFunctions("showTranscript") + "\nshowTranscript;", scene);
  show("Det blir 4.");
  expect(line.textContent).toBe("");
  scene.embedded = false;
  show("Det blir 4.");
  expect(line.textContent).toBe("Det blir 4.");
});

it("mirrors the shipped speechParts exactly in alinaSpeechParts, so the campaign route sees what the scene sends (H30 PR B)", async () => {
  const { alinaSpeechParts } = await import("./alina-speech-parts");
  const shipped = runInNewContext(sceneFunctions("speechParts") + "\nspeechParts;") as (text: string) => string[];
  const sentence = "Jag vill gärna börja med menyn och sedan lägga till en bokningsknapp. ";
  for (const text of [
    "Hej Jakob, jag är Alina. Först har jag bara tre korta frågor, så att anpassningen blir så bra som möjligt. Vad ska besökarna se först?",
    "# Rubrik med *fetstil*, _kursiv_ och `kod`",
    "Café #1 AB  har   dubbla\tblanksteg\n och radbrytningar ",
    "Läs [vår meny](https://example.test/meny) först.",
    sentence.repeat(15).trim(),
    "x".repeat(451),
    ("ord ".repeat(130)).trim(),
    "   ",
    "",
  ]) {
    expect(alinaSpeechParts(text)).toEqual(shipped(text));
  }
});

it("skips its own welcome and entrance with greet=0 and goes straight to idle (H30 PR B)", () => {
  const run = (search: string, state: {connected: boolean; enabled: boolean; editing?: boolean}) => {
    const scene = {
      params: new URLSearchParams(search), connected: state.connected, config: {enabled: state.enabled},
      editing: state.editing ?? false, greet: vi.fn(), startSleep: vi.fn(), playIdle: vi.fn(), scheduleSleep: vi.fn(),
    };
    (runInNewContext(sceneFunctions("startScene") + "\nstartScene;", scene) as () => void)();
    return scene;
  };
  const welcomed = run("?embed=1", {connected: true, enabled: true});
  expect(welcomed.greet).toHaveBeenCalledOnce();
  expect(welcomed.playIdle).not.toHaveBeenCalled();
  const quiet = run("?embed=1&greet=0", {connected: true, enabled: true});
  expect(quiet.greet).not.toHaveBeenCalled();
  expect(quiet.playIdle).toHaveBeenCalledOnce();
  expect(quiet.scheduleSleep).toHaveBeenCalledOnce();
  // Unchanged: a scene that cannot speak idles, and the director's sleeping pose still works.
  expect(run("?embed=1", {connected: false, enabled: true}).playIdle).toHaveBeenCalledOnce();
  expect(run("?edit=1&pose=sova", {connected: true, enabled: true, editing: true}).startSleep).toHaveBeenCalledOnce();
});
