import { expect, it, vi } from "vitest";
import { resolveSourcePhotos } from "./source-photos.server";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/media", () => ({ getMediaLibraryItemById: read }));

const owner = { userId: "me", projectId: "proj" };
const url = "https://test.public.blob.vercel-storage.com/import.jpg";
const photo = { id: 8, url, sourceKey: "a".repeat(64) };
const row = { user_id: "me", project_id: "proj", file_type: "image", mime_type: "image/jpeg", blob_url: url, size_bytes: 987 };

it("verifies the approved file and resolves its metadata from the library", async () => {
  read.mockResolvedValueOnce(row);
  const id = "9007199254740993";
  expect(await resolveSourcePhotos([{ ...photo, id }], owner)).toMatchObject([{ type: "user_file", url, size: 987, mimeType: "image/jpeg" }]);
  expect(read).toHaveBeenCalledWith(id, "me");
});

it("normalizes the JPEG alias accepted by remote import", async () => {
  read.mockResolvedValueOnce({ ...row, mime_type: "image/jpg" });
  expect(await resolveSourcePhotos([photo], owner)).toMatchObject([{ mimeType: "image/jpeg", filename: "kundbild-1.jpg" }]);
});

it.each([{ user_id: "other" }, { project_id: "other" }, { blob_url: url + "2" }, { mime_type: "image/svg+xml" }, { file_type: "other" }, null])(
  "rejects the entire selection if a library entry is invalid or missing %j", async (change) => {
    read.mockResolvedValueOnce(row).mockResolvedValueOnce(change && { ...row, ...change });
    expect(await resolveSourcePhotos([photo, { ...photo, id: 2 }], owner)).toBeNull();
  },
);
