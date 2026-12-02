/** Probe an allowlisted or provider-validated image without following redirects. */
export async function hasStockPhotoBytes(url: URL): Promise<boolean> {
  try {
    const response = await fetch(url, {
      headers: { Range: "bytes=0-63" },
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok || !response.body || !/^image\//i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      return false;
    }
    const stream = response.body.getReader();
    const signature = new Uint8Array(12);
    try {
      let offset = 0;
      while (offset < signature.length) {
        const { done, value } = await stream.read();
        if (done) return false;
        const bytes = value.subarray(0, signature.length - offset);
        signature.set(bytes, offset);
        offset += bytes.length;
      }
    } finally {
      await stream.cancel();
    }
    const bytes = Buffer.from(signature);
    return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii")) ||
      (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") ||
      bytes.subarray(4, 12).toString("ascii") === "ftypavif";
  } catch {
    return false;
  }
}
