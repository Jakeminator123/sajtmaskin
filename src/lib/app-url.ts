import { isVercelPreviewOrProduction } from "@/lib/openai/service-tier";

const DEFAULT_APP_BASE_URL = "http://localhost:3000";
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeAppBaseUrl(value?: string | null): string {
  const candidate = value ? stripWrappingQuotes(value).replace(/\/+$/, "") : "";
  if (!candidate) return DEFAULT_APP_BASE_URL;

  try {
    return new URL(candidate).origin;
  } catch {
    return DEFAULT_APP_BASE_URL;
  }
}

export function getAppBaseUrl(): string {
  return normalizeAppBaseUrl(
    process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_BASE_URL,
  );
}

/**
 * Bas för länkar som lämnar appen (mejl). På Vercels preview och production
 * kastar den i stället för att tyst ge `http://localhost:3000` när
 * `NEXT_PUBLIC_APP_URL` saknas, är ogiltig eller inte är https.
 *
 * {@link getAppBaseUrl} behåller sitt reservvärde med flit: proxyn läser den
 * på varje anrop, så ett kast där skulle fälla hela sajten och inte bara den
 * döda länken. Lokalt (också med en hämtad `VERCEL_ENV=development`) gäller
 * http och localhost som förut.
 */
export function assertPublicLinkBaseUrl(
  baseUrl: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (!isVercelPreviewOrProduction(env)) return baseUrl;
  let url: URL | null = null;
  try {
    url = new URL(baseUrl);
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:" || LOOPBACK_HOSTNAMES.has(url.hostname)) {
    throw new Error(
      "NEXT_PUBLIC_APP_URL must be an https address on Vercel preview and production",
    );
  }
  return baseUrl;
}
