// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";

const blob = vi.hoisted(() => ({ put: vi.fn(), del: vi.fn() }));
vi.mock("@vercel/blob", () => blob);

import {
  generateOpenAiImage,
  getImageGenerationCredentials,
  ImageModerationError,
  InvalidImageOutputError,
  storeGeneratedImage,
} from "./image-generation-provider";

const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([16, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(8)]);

function openAi(body: object, status = 200) {
  const fetchMock = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("asks gpt-image-2 for one WebP at the chosen size with OpenAI's own moderation and no service tier", async () => {
  const fetchMock = openAi({
    data: [{ b64_json: webp.toString("base64") }],
    model: "gpt-image-2-2026-04-21",
    usage: { input_tokens: 40, output_tokens: 1300 },
  });
  const image = await generateOpenAiImage("key", { prompt: "Ett kafé", format: "portrait", quality: "medium", userId: "u1" });
  expect(Buffer.from(image.bytes).equals(webp)).toBe(true);
  expect(image).toMatchObject({ model: "gpt-image-2-2026-04-21", usage: { inputTokens: 40, outputTokens: 1300 } });

  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://api.openai.com/v1/images/generations");
  const body = JSON.parse(String(init.body));
  expect(body).toMatchObject({
    model: "gpt-image-2", prompt: "Ett kafé", n: 1, size: "1024x1536", quality: "medium",
    output_format: "webp", moderation: "auto",
  });
  expect(body).not.toHaveProperty("service_tier");
  expect(body.safety_identifier).toMatch(/^[0-9a-f]{64}$/);
  expect(body.safety_identifier).not.toContain("u1");
});

it("turns OpenAI's moderation refusal into its own error", async () => {
  openAi({ error: { code: "moderation_blocked", message: "blocked", type: "image_generation_user_error" } }, 400);
  await expect(generateOpenAiImage("key", { prompt: "x", format: "square", quality: "medium", userId: "u" }))
    .rejects.toBeInstanceOf(ImageModerationError);
});

it("does not echo the provider body for other failures", async () => {
  openAi({ error: { code: "server_error", message: "secret detail" } }, 500);
  const failure = generateOpenAiImage("key", { prompt: "x", format: "square", quality: "medium", userId: "u" });
  await expect(failure).rejects.toThrow("OpenAI image request failed: 500");
  await expect(failure).rejects.not.toBeInstanceOf(ImageModerationError);
});

it("refuses output that is not WebP", async () => {
  openAi({ data: [{ b64_json: Buffer.from("\x89PNG\r\n\x1a\n0000").toString("base64") }] });
  await expect(generateOpenAiImage("key", { prompt: "x", format: "square", quality: "medium", userId: "u" }))
    .rejects.toBeInstanceOf(InvalidImageOutputError);
});

it("stores the image under the site's media-library path with a fixed name", async () => {
  blob.put.mockResolvedValue({ url: "https://x.public.blob.vercel-storage.com/u/projects/p/media-library/bild-r.webp" });
  const stored = await storeGeneratedImage("token", webp, { userId: "u", projectId: "p", filename: "bild-r.webp" });
  expect(blob.put).toHaveBeenCalledWith("u/projects/p/media-library/bild-r.webp", expect.any(Buffer), expect.objectContaining({
    access: "public", contentType: "image/webp", addRandomSuffix: false, token: "token",
  }));
  expect(stored).toMatchObject({ filename: "bild-r.webp", path: "u/projects/p/media-library/bild-r.webp", size: webp.byteLength });
});

it("is enabled only with both the existing OpenAI key and Blob storage", () => {
  const onUnavailable = vi.fn();
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "b");
  expect(getImageGenerationCredentials(onUnavailable)).toBeNull();
  expect(onUnavailable).toHaveBeenCalledWith({ openai: true, blob: false });
  vi.stubEnv("OPENAI_API_KEY", "k");
  expect(getImageGenerationCredentials()).toEqual({ apiKey: "k", blobToken: "b" });
});
