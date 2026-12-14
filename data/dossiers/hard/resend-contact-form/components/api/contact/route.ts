import { NextResponse, type NextRequest } from "next/server";
import { Resend } from "resend";

interface ContactPayload {
  name?: unknown;
  email?: unknown;
  subject?: unknown;
  message?: unknown;
  /** Honeypot: hidden from people, so any value means a bot filled it. */
  _gotcha?: unknown;
  /** Milliseconds from the page starting to load to the submit, measured in the browser. */
  elapsedMs?: unknown;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_SUBJECT_CHARS = 150;
/** A person needs a few seconds to fill in name, email and message. */
const MIN_FILL_MS = 3000;

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Basic spam guard. Both checks fail open: a payload without the fields (an
 * older or restyled form) is never dropped, only one that trips them.
 */
function spamReason(payload: ContactPayload): string | null {
  if (asTrimmedString(payload._gotcha)) return "honeypot";
  const elapsed = payload.elapsedMs;
  if (typeof elapsed === "number" && Number.isFinite(elapsed) && elapsed < MIN_FILL_MS) {
    return "too-fast";
  }
  return null;
}

/**
 * F2/preview injects the stub `re_placeholder_preview_not_a_real_key`; Resend
 * rejects it, so any placeholder-marked value counts as NOT a real key.
 * Mirrors the stub vocabulary (`placeholder` / `not_real` / `dummy`).
 */
function isPlaceholderValue(value: string | undefined | null): boolean {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return true;
  return /placeholder|not[_-]?a?[_-]?real|dummy|changeme|^your[_-]/i.test(trimmed);
}

function isLikelyValidResendApiKey(key: string | undefined): key is string {
  if (!key) return false;
  return key.startsWith("re_") && !isPlaceholderValue(key);
}

/** True when a value is a real (non-empty, non-placeholder) config value. */
function isConfiguredValue(value: string | undefined | null): value is string {
  return !isPlaceholderValue(value);
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  const to = process.env.CONTACT_EMAIL_TO;

  // Validate first so demo mode behaves exactly like the real path (same 400 /
  // 422 responses) — only the final delivery is faked when no real key is set.
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid-json" }, { status: 400 });
  }
  // `null`, en lista eller ett tal är giltig JSON men inget meddelande. Utan
  // kontrollen kastar `payload.name` och besökaren får 500 i stället för 400.
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return NextResponse.json({ ok: false, error: "invalid-json" }, { status: 400 });
  }
  const payload = parsed as ContactPayload;

  const name = asTrimmedString(payload.name);
  const email = asTrimmedString(payload.email);
  // Ämnesraden blir en rubrikrad i mejlet: radbrytningar från formuläret ska
  // aldrig kunna börja en ny rad där.
  const subject = Array.from(
    asTrimmedString(payload.subject).replace(/\s*[\r\n]+\s*/g, " ") || "Contact form submission",
  )
    .slice(0, MAX_SUBJECT_CHARS)
    .join("");
  const message = asTrimmedString(payload.message);

  if (!name || !email || !message) {
    return NextResponse.json(
      { ok: false, error: "missing-required-fields" },
      { status: 422 },
    );
  }
  if (!EMAIL_RE.test(email)) {
    return NextResponse.json(
      { ok: false, error: "invalid-email" },
      { status: 422 },
    );
  }
  if (message.length > 5000) {
    return NextResponse.json(
      { ok: false, error: "message-too-long" },
      { status: 422 },
    );
  }

  // Likely spam (honeypot filled or submitted too fast): answer exactly like a
  // delivered message so the bot learns nothing, and send nothing.
  const dropped = spamReason(payload);
  if (dropped) {
    console.info("[contact] Dropped likely spam", { reason: dropped });
    return NextResponse.json({ ok: true });
  }

  // Demo/mock mode (mock: success): no real Resend key (missing or an F2
  // preview stub) → return a believable success with `demo: true` so the form
  // shows a "not really sent" notice. The visual flow works in preview without
  // real credentials; real delivery happens only once a genuine `re_...` key
  // is configured.
  if (!isLikelyValidResendApiKey(apiKey)) {
    return NextResponse.json({ ok: true, demo: true });
  }

  // Genuine configuration error: a real key is set but the sender/recipient
  // addresses are missing OR still a preview placeholder. Placeholder-aware so
  // a seeded F2 stub (e.g. `email_from_placeholder_preview_not_real`) counts as
  // NOT configured and takes the calm 503 setup path — never a real send with
  // fabricated addresses (Codex/VADE P1 on #468).
  if (!isConfiguredValue(from) || !isConfiguredValue(to)) {
    return NextResponse.json(
      { ok: false, error: "email-not-configured" },
      { status: 503 },
    );
  }

  const resend = new Resend(apiKey);

  try {
    const result = await resend.emails.send({
      from,
      to,
      replyTo: email,
      subject,
      text: `From: ${name} <${email}>\n\n${message}`,
    });
    if ("error" in result && result.error) {
      console.error("[contact] Resend error", result.error);
      return NextResponse.json(
        { ok: false, error: "send-failed" },
        { status: 502 },
      );
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[contact] Unexpected error", err);
    return NextResponse.json(
      { ok: false, error: "send-failed" },
      { status: 502 },
    );
  }
}
