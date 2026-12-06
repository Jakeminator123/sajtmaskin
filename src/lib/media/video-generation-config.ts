export function getVideoGenerationCredentials(
  onUnavailable?: (missing: { runway: boolean; blob: boolean }) => void,
) {
  const apiKey = process.env.RUNWAY_API_KEY?.trim();
  const blobToken = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (apiKey && blobToken) return { apiKey, blobToken };
  onUnavailable?.({ runway: !apiKey, blob: !blobToken });
  return null;
}
