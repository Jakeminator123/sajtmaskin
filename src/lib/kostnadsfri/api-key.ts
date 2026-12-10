/** Machine key for the kostnadsfri register and its operator routes (`x-api-key`). */
export function hasKostnadsfriApiKey(request: Request): boolean {
  const expectedKey = process.env.KOSTNADSFRI_API_KEY;
  return Boolean(expectedKey) && request.headers.get("x-api-key") === expectedKey;
}
