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
  const scene = {
    fetch, config: {enabled: true, method: "visemes"}, connected: true,
    epoch: 0, answerPending: true, speechInFlight: null as number | null, readySpeech,
    speechParts: (text: string) => [text], phase: "A-IDLE", editing: false,
    el: () => ({textContent: ""}), showTranscript: vi.fn(), sleep, speakReady, markActivity: vi.fn(),
    // The cube waits for this before it moves the scene (Bugbot #2080).
    reportBusy: vi.fn(() => inFlight.push(scene.speechInFlight)),
  };
  const inFlight: Array<number | null> = [];
  const queueSpeech = runInNewContext(functions + "\nqueueSpeech;", scene) as (body: {kind: string; text: string}) => Promise<boolean>;

  expect(await queueSpeech({kind: "reply", text: "Hej!"})).toBe(true);
  // Busy from the request on, and reported again when the request is done.
  expect(inFlight).toEqual([1, null]);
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
    speechParts: (text: string) => [text], el: () => line, unavailable, reportBusy: vi.fn(),
  }) as (body: {kind: string; text: string}, options?: {audition: boolean}) => Promise<boolean>;
  expect(await queueSpeech({kind: "reply", text: "Hej!"})).toBe(false);
  expect(line.textContent).toBe("Alinas röst är inte tillgänglig just nu.");
  expect(unavailable).toHaveBeenCalledOnce();
  expect(await queueSpeech({kind: "reply", text: "Hej!"}, {audition: true})).toBe(false);
  expect(unavailable).toHaveBeenCalledOnce();
});

it("skips only the line a campaign pass may not say and stays for the next one (Bugbot #2096)", async () => {
  const functions = sceneFunctions("api", "queueSpeech");
  const line = {textContent: ""};
  const unavailable = vi.fn();
  const speakReady = vi.fn();
  const readySpeech: Array<{text: string}> = [];
  const refused = (reason?: string) => Response.json({error: "Alinas röst är inte tillgänglig just nu.", ...(reason ? {reason} : {})}, {status: 403});
  const fetch = vi.fn()
    .mockResolvedValueOnce(refused("script"))
    .mockResolvedValueOnce(Response.json({status: "ready", text: "Första versionen är klar."}))
    .mockResolvedValueOnce(refused());
  const scene = {
    fetch, config: {enabled: true, method: "visemes"}, connected: true, epoch: 0, readySpeech, phase: "A-IDLE", editing: false,
    speechParts: (text: string) => [text], el: () => line, unavailable, reportBusy: vi.fn(),
    showTranscript: vi.fn(), markActivity: vi.fn(), speakReady,
  };
  const queueSpeech = runInNewContext(functions + "\nqueueSpeech;", scene) as (body: {kind: string; text: string}) => Promise<boolean>;
  // A chat reply outside the script: not said, and the scene does not go back to text.
  expect(await queueSpeech({kind: "reply", text: "Här är din sajt med en ny meny."})).toBe(false);
  expect(unavailable).not.toHaveBeenCalled();
  expect(line.textContent).toBe("");
  // The script's next line is still said.
  expect(await queueSpeech({kind: "reply", text: "Första versionen är klar."})).toBe(true);
  expect(readySpeech).toMatchObject([{text: "Första versionen är klar."}]);
  expect(speakReady).toHaveBeenCalledOnce();
  // A page with no script left still sends the scene back to text.
  expect(await queueSpeech({kind: "reply", text: "Första versionen är klar."})).toBe(false);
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

it("is shown in the builder cube without a paid speech job: only the welcome without greet=0 is one (2026-12-09)", async () => {
  // The real start, greeting and speech queue; `fetch` is the only way out of the scene.
  const show = async (search: string) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({status: "ready", text: "Hej, jag är Alina.", url: "/clip.mp4"}));
    const scene = {
      fetch, params: new URLSearchParams(search), connected: true, editing: false,
      config: {enabled: true, entrance: true, method: "visemes"}, reduced: {matches: false},
      epoch: 0, answerPending: false, speechInFlight: null, readySpeech: [], phase: "A-IDLE",
      markActivity: vi.fn(), play: vi.fn(), playIdle: vi.fn(), scheduleSleep: vi.fn(), startSleep: vi.fn(),
      showTranscript: vi.fn(), speakReady: vi.fn(), unavailable: vi.fn(), sleep: vi.fn(), el: () => ({value: ""}),
      reportBusy: vi.fn(),
    };
    (runInNewContext(sceneFunctions("api", "queueSpeech", "greet", "startScene") + "\nstartScene;", scene) as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      calls: fetch.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body)).kind]),
      scene,
    };
  };
  const shown = await show("?embed=1&greet=0");
  expect(shown.calls).toEqual([]);
  expect(shown.scene.play).not.toHaveBeenCalled();
  expect(shown.scene.playIdle).toHaveBeenCalledOnce();
  // The call a click started until now: the scene's own welcome, which the speech route charges.
  expect((await show("?embed=1")).calls).toEqual([["/api/alina/speech", "welcome"]]);
});

it("tells the embedding page when she starts and stops speaking, once per change (Bugbot #2080)", () => {
  const parent = {postMessage: vi.fn()};
  const scene = {
    parent, window: {}, location: {origin: "https://site.example"},
    busyReported: false, speechInFlight: null as number | null, readySpeech: [] as unknown[], phase: "A-IDLE",
    el: () => ({textContent: "", hidden: false}), stage: {dataset: {} as Record<string, string>},
  };
  const {reportBusy, reportState} = runInNewContext(
    sceneFunctions("reportState", "reportBusy") + "\n({reportBusy, reportState});", scene,
  ) as {reportBusy: (confirm?: boolean) => void; reportState: (value: string) => void};
  const busy = () => parent.postMessage.mock.calls.filter(([data]) => data.type === "alina:busy").map(([data]) => data.busy);

  reportBusy();
  expect(busy()).toEqual([]);
  scene.speechInFlight = 1;
  reportBusy();
  reportBusy();
  expect(busy()).toEqual([true]);
  scene.speechInFlight = null;
  reportState("A-TALK");
  expect(busy()).toEqual([true]);
  reportState("A-IDLE");
  expect(busy()).toEqual([true, false]);
  scene.readySpeech.push({});
  reportBusy();
  expect(busy()).toEqual([true, false, true]);
  // A reply from the page is always answered, also when nothing changed.
  reportBusy(true);
  expect(busy()).toEqual([true, false, true, true]);
  expect(parent.postMessage).toHaveBeenCalledWith({type: "alina:busy", busy: true}, "https://site.example");
});

it("holds a still frame instead of the breathing loop with reduced motion, but not for the director", () => {
  const run = ({reduced, editing = false, clip}: {reduced: boolean; editing?: boolean; clip?: string}) => {
    const film = {pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn()};
    const listen = {hidden: false};
    const scene = {
      reduced: {matches: reduced}, editing, film, anchor: {complete: true, naturalWidth: 540},
      sourceVersion: 1, mouth: {hidden: false}, listen,
      expressions: {glad: "Glad"}, idlePaths: {breath: "01-andetag.mp4", blink: "02-blinkning.mp4"},
      idle: "breath", stopTrack: vi.fn(), play: vi.fn(), draw: vi.fn(), reportState: vi.fn(),
      el: () => listen,
    };
    const playIdle = runInNewContext(sceneFunctions("holdStill", "playIdle") + "\nplayIdle;", scene) as (clip?: string) => void;
    playIdle(clip);
    return scene;
  };
  const still = run({reduced: true});
  expect(still.play).not.toHaveBeenCalled();
  expect(still.film.pause).toHaveBeenCalledOnce();
  expect(still.film.removeAttribute).toHaveBeenCalledWith("src");
  expect(still.draw).toHaveBeenCalledWith(still.anchor);
  expect(still.reportState).toHaveBeenCalledWith("A-IDLE");
  expect(still.mouth.hidden).toBe(true);
  expect(still.listen.hidden).toBe(true);
  expect(run({reduced: false}).play).toHaveBeenCalledWith("../IDLE/01-andetag.mp4", "A-IDLE");
  expect(run({reduced: true, editing: true}).play).toHaveBeenCalledWith("../IDLE/01-andetag.mp4", "A-IDLE");
  // A clip the director auditions still plays.
  expect(run({reduced: true, editing: true, clip: "blink"}).play).toHaveBeenCalledWith("../IDLE/02-blinkning.mp4", "A-IDLE");
});
