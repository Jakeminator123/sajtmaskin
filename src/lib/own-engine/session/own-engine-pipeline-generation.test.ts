// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pipeline: vi.fn(),
  stream: vi.fn(),
  prefetch: vi.fn(),
  keepAlive: vi.fn(),
}));
vi.mock("@/lib/gen/stream/generation-work", async (original) => ({
  ...await original<typeof import("@/lib/gen/stream/generation-work")>(),
  keepGenerationCleanupAlive: mocks.keepAlive,
}));
vi.mock("@/lib/gen/engine", () => ({ createGenerationPipeline: mocks.pipeline }));
vi.mock("@/lib/providers/own-engine/generation-stream", () => ({ createOwnEngineGenerationStream: mocks.stream }));
vi.mock("@/lib/gen/post-process/opening-image-prefetch", () => ({ startOpeningImagePrefetch: mocks.prefetch }));
vi.mock("@/lib/gen/agent-tools", () => ({ getAgentTools: () => ({}) }));
vi.mock("@/lib/gen/data/shadcn-composition-recipe-tools", () => ({ getCompositionRecipeTools: () => ({}) }));

import { runWithGenerationWork } from "@/lib/gen/stream/generation-work";
import {
  createOwnEnginePipelineAndGenerationStream,
  type OwnEnginePipelineAndGenerationInput,
} from "./own-engine-pipeline-generation";

const buildSpec = { generationMode: "init", changeScope: "redesign" };
function input(overrides: Partial<OwnEnginePipelineAndGenerationInput> = {}): OwnEnginePipelineAndGenerationInput {
  return {
    requestDeadlineEpochMs: 0,
    chatId: "c",
    resolvedTier: "pro",
    pipeline: { prompt: "p", systemPrompt: "s", model: "m", thinking: false, abortSignal: new AbortController().signal },
    meta: { modelId: "m", modelTier: "pro", buildProfileId: "d", buildProfileLabel: "D", enginePath: "own-engine", thinking: false },
    engineModel: "m",
    optimizedMessage: "optimized",
    rawPrompt: "raw order",
    engineIntent: "website",
    generationInput: { buildSpec, imageGenerations: true } as unknown as OwnEnginePipelineAndGenerationInput["generationInput"],
    urlMap: {},
    commitCredits: async () => {},
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.pipeline.mockReturnValue(new ReadableStream());
  mocks.stream.mockReturnValue(new ReadableStream());
});

// BILD 2 B: the opening image starts with the code generation, on the build's signal.
it("starts the opening image before the code generation and hands it to the stream", () => {
  const session = { generate: vi.fn(), prefetch: vi.fn(), settle: vi.fn() };
  mocks.prefetch.mockImplementation(() => {
    expect(mocks.pipeline).not.toHaveBeenCalled();
    return session;
  });
  const build = input();
  createOwnEnginePipelineAndGenerationStream(build);
  expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith({
    chatId: "c", systemPrompt: "s", imageGenerations: true, buildSpec, originalPrompt: "raw order",
    isFollowUp: false, isRepair: false, signal: build.pipeline.abortSignal,
  });
  expect(mocks.stream.mock.calls[0][0].openingAiImageSession).toBe(session);
});

// SKISSREF: the campaign draft's picture rides the same reference list as every system picture.
it("hands the route's reference pictures to the code generation unchanged", () => {
  const draft = { type: "image" as const, url: "data:image/jpeg;base64,AA==", purpose: "campaign-draft-reference" };
  const build = input();
  createOwnEnginePipelineAndGenerationStream({ ...build, pipeline: { ...build.pipeline, referenceAttachments: [draft] } });
  expect(mocks.pipeline.mock.calls[0][0].referenceAttachments).toEqual([draft]);
});

it("tells the prefetch about follow-ups and repairs", () => {
  createOwnEnginePipelineAndGenerationStream(input({ previousFiles: [{ path: "a.tsx", content: "", language: "tsx" }] }));
  createOwnEnginePipelineAndGenerationStream(input({
    generationInput: { buildSpec: { ...buildSpec, generationMode: "followUp" } } as unknown as OwnEnginePipelineAndGenerationInput["generationInput"],
  }));
  createOwnEnginePipelineAndGenerationStream(input({ targetVersionId: "v1", rawPrompt: undefined }));
  expect(mocks.prefetch.mock.calls.map(([call]) => [call.isFollowUp, call.isRepair, call.originalPrompt])).toEqual([
    [true, false, "raw order"],
    [true, false, "raw order"],
    [false, true, "optimized"],
  ]);
});

// F07 step 5: the route's report toward the unbilled-order cap reaches the stream.
it("hands the route's unbilled-order report to the stream unchanged", () => {
  const onUnbilledWithoutVersion = vi.fn(async (_reason: string) => {});
  createOwnEnginePipelineAndGenerationStream(input({ onUnbilledWithoutVersion }));
  createOwnEnginePipelineAndGenerationStream(input());
  expect(mocks.stream.mock.calls[0][0].onUnbilledWithoutVersion).toBe(onUnbilledWithoutVersion);
  expect(mocks.stream.mock.calls[1][0].onUnbilledWithoutVersion).toBeUndefined();
});

it("passes no image session to the stream when nothing was started", () => {
  mocks.prefetch.mockReturnValue(undefined);
  createOwnEnginePipelineAndGenerationStream(input());
  expect(mocks.stream.mock.calls[0][0]).not.toHaveProperty("openingAiImageSession");
});

// The stream settles the image when its run ends. A build that never reaches
// its stream would leave a paid image without a cost row, outside the cap: it
// is settled here, outside the work the build's lock and receipt wait for, and
// the platform keeps the invocation alive until the image's row is written.
it.each([
  ["the code generation", mocks.pipeline],
  ["the stream", mocks.stream],
])("settles a started image when %s cannot start, without holding the build's lock", async (_name, broken) => {
  let landImage!: () => void;
  const settle = vi.fn(() => new Promise<void>((resolve) => { landImage = resolve; }));
  mocks.prefetch.mockReturnValue({ generate: vi.fn(), prefetch: vi.fn(), settle });
  const failure = new Error("cannot start");
  broken.mockImplementation(() => { throw failure; });
  await runWithGenerationWork(async (completion) => {
    expect(() => createOwnEnginePipelineAndGenerationStream(input())).toThrow(failure);
    expect(settle).toHaveBeenCalledOnce();
    expect(completion()).toBeUndefined();
  });
  expect(mocks.keepAlive).toHaveBeenCalledOnce();
  const kept = vi.fn();
  void mocks.keepAlive.mock.calls[0][0].then(kept);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(kept).not.toHaveBeenCalled();
  landImage();
  await vi.waitFor(() => expect(kept).toHaveBeenCalledOnce());
});

it("rethrows a start failure untouched when no image was started", () => {
  mocks.prefetch.mockReturnValue(undefined);
  const failure = new Error("cannot start");
  mocks.pipeline.mockImplementation(() => { throw failure; });
  expect(() => createOwnEnginePipelineAndGenerationStream(input())).toThrow(failure);
});
