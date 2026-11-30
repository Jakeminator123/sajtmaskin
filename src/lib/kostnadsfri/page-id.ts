// pg returns the invitation's bigint primary key as text in hosted databases.
// Campaign foreign keys and the four-byte mail token use positive integer IDs.
function campaignPageId(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && /^[1-9]\d{0,9}$/.test(value))) {
    return null;
  }
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= 0x7fffffff ? id : null;
}

export function sameKostnadsfriPageId(left: unknown, right: unknown): boolean {
  const id = campaignPageId(left);
  return id !== null && id === campaignPageId(right);
}
