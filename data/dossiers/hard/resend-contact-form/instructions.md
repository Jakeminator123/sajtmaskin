# When to use

Use for a real contact form delivered through Resend.

# How to integrate

Restyle the view, copy, and styles; keep `name`, `email`, and `message` in the server payload, plus the hidden `_gotcha` field and `elapsedMs`.

# Mock/demo mode

The route distinguishes two states:

- **No real key** (`RESEND_API_KEY` missing OR a preview stub like `re_placeholder_preview_not_a_real_key` — the guard requires the `re_` prefix and rejects placeholder/not_real values): the route returns `200 { ok: true, demo: true }` WITHOUT sending. `ContactForm` shows the normal thank-you plus a discreet "Demo: meddelandet skickades inte på riktigt" notice, so the form flow works in an F2/preview without real credentials.
- **Real key but missing `EMAIL_FROM` / `CONTACT_EMAIL_TO`**: a genuine configuration error → `503 { ok: false, error: "email-not-configured" }`. The form gates on that explicit error code (not the HTTP status alone, so a platform/proxy 503 still takes the retryable error path) and renders the shared `IntegrationConfigNotice` with the required env-key names + a Resend setup link.

Real delivery happens only once a genuine `re_...` key and both addresses are set. Keep both branches when you adapt the route.

# Spam protection

The route runs a basic spam guard after field validation and before the demo branch:

- **Honeypot:** `ContactForm` renders an off-screen `_gotcha` input that keyboard and screen-reader users never reach. A non-empty `_gotcha` means a bot filled it.
- **Time trap:** `ContactForm` sends `elapsedMs`, the time from the page starting to load to the submit (`performance.now()`). It counts from navigation start, not from mount, so a visitor who fills in the server-rendered form before hydration is never taken for a bot. Under 3 seconds counts as a bot.
- A tripped check returns `200 { ok: true }` exactly like a delivered message and sends nothing, so the bot learns nothing. The route logs `[contact] Dropped likely spam` with the reason only.
- Both checks fail open: a payload without `_gotcha` or `elapsedMs` is delivered as before, so a restyled form that drops them loses its spam protection, never its messages.
- Line breaks in the subject become single spaces, and the subject is cut to 150 characters.
- A body that is valid JSON but not an object (`null`, a list, a number) gets `400 { ok: false, error: "invalid-json" }`, never a 500.

This does not stop a script that posts straight to `/api/contact` with valid fields. Add rate limiting or a captcha if that happens.

# UX rules

- Always include `name`, `email`, and `message` fields. `subject` is optional but improves inbox triage.
- Validate email format on the client *and* the server. The server is the source of truth.
- Show a loading spinner or `Submitting…` label while the request is in flight.
- After success, replace the form with a thank-you confirmation that includes the submitted email so the user knows where the reply will go.
- After failure, keep the form contents intact and show a non-destructive error message — never throw away what the user typed.
- Honour `prefers-reduced-motion` for any transitions.

# Avoid

Never expose `RESEND_API_KEY` or rewrite the server route and email contract.

# Verification

- Submit the form with valid data — the configured inbox receives an email within a few seconds.
- Submit with an invalid email — the form shows an inline error, no API call is made.
- Submit with `RESEND_API_KEY` empty or a preview stub — the route returns `200 { ok: true, demo: true }` and the form shows the thank-you + "Demo: … skickades inte på riktigt" notice.
- Submit with a real `RESEND_API_KEY` but no `EMAIL_FROM` / `CONTACT_EMAIL_TO` — the route returns 503 `email-not-configured`, the form renders the `IntegrationConfigNotice` and disables submit, and no raw error/status code is shown.
- Fill the hidden `_gotcha` input (devtools) and submit — the route returns `200 { ok: true }`, the form shows the thank-you, the log shows `[contact] Dropped likely spam` and no email arrives.
- POST valid fields with `elapsedMs: 500` — same silent success, no email. Without `elapsedMs` the message is delivered.
- Submit a subject longer than 150 characters — the email subject is cut to 150.
- Server logs show `[POST] /api/contact 200` on success/demo or `[POST] /api/contact 503` on genuine config error.
- Reload the page — the form returns to its empty state cleanly.
