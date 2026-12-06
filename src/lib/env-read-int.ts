/**
 * Shared clamped integer env reader. Unset, blank or non-numeric values return
 * `fallback`; numeric values are floored and clamped to `[min, max]`.
 */
export function readIntEnv(name: string, fallback: number, min: number, max: number): number {
  const configured = process.env[name]?.trim();
  if (!configured) return fallback;
  const raw = Number(configured);
  if (!Number.isFinite(raw)) return fallback;
  const rounded = Math.floor(raw);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}
