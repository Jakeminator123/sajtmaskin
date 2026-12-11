import { beforeEach, expect, it, vi } from "vitest";

const { getVersionFiles, getLatestVersionFiles } = vi.hoisted(() => ({
  getVersionFiles: vi.fn(), getLatestVersionFiles: vi.fn(),
}));
vi.mock("@/lib/gen/version-manager", () => ({ getVersionFiles, getLatestVersionFiles }));

import { nonTextFileView } from "@/lib/gen/context/file-context-builder";
import { quickDraftPhotos } from "@/lib/kostnadsfri/quick-builder-files";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { buildOpenClawContextSystemMessage } from "./server-context";

// FOTO N1: «läs koden» gives Alina the whole version. The café photo draft's
// photographs are files in it; Alina sees one line each, never their base64.
const photos = quickDraftPhotos(prepareQuickSite({
  companyName: "A&M Café AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk.",
})!).map(({ file }) => file);
const page = { path: "app/page.tsx", language: "tsx", content: 'export default function Page() { return <img src="/bilder/foto-1.webp" alt="Kaffe" />; }' };

/** Characters of the photos' base64 found in `text`, counted in blocks of 64. */
function photoBase64CharsIn(text: string): number {
  let found = 0;
  for (const photo of photos) {
    const base64 = photo.content.slice("base64:".length);
    for (let at = 0; at + 64 <= base64.length; at += 64) if (text.includes(base64.slice(at, at + 64))) found += 64;
  }
  return found;
}

beforeEach(() => {
  getVersionFiles.mockReset().mockResolvedValue([page, ...photos]);
});

it("gives Alina the whole version with one line per photo and no base64", async () => {
  const { content, fullCode } = await buildOpenClawContextSystemMessage({
    messages: [{ role: "user", content: "Läs koden och säg var fotona används." }],
    context: { page: "builder", chatId: "chat-own", activeVersionId: "version-own" },
    fullCodeContextMaxChars: 180_000,
    verifyOwnership: async (chatId, versionId) => ({ chatId, versionId: versionId ?? "version-own" }),
  });

  expect(fullCode).toBe("requested");
  expect(content).toContain(page.content);
  for (const photo of photos) expect(content).toContain(`--- ${photo.path} ---\n${nonTextFileView(photo)}`);
  expect(photoBase64CharsIn(content)).toBe(0);
  expect(content).not.toContain("base64:");
});
