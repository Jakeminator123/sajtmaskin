/**
 * H05 (helhetsgranskningen 2026-12-06): basic spam guard in the
 * resend-contact-form dossier. A honeypot or a too-fast submit answers like a
 * delivered message and sends nothing; a payload without the guard fields is
 * still delivered, so a restyled form never loses real messages.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }));

vi.mock("resend", () => ({
  Resend: vi.fn().mockImplementation(function Resend() {
    return { emails: { send: sendMock } };
  }),
}));

import { POST } from "../../../../data/dossiers/hard/resend-contact-form/components/api/contact/route";
import { ContactForm } from "../../../../data/dossiers/hard/resend-contact-form/components/contact-form";

const ENV_KEYS = ["RESEND_API_KEY", "EMAIL_FROM", "CONTACT_EMAIL_TO"] as const;

function post(body: Record<string, unknown>) {
  return POST(
    new Request("http://localhost/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
  );
}

const VALID = { name: "Anna", email: "anna@example.com", message: "Hej! Jag vill ha en offert." };

describe("resend contact route — spam guard (H05)", () => {
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const key of ENV_KEYS) saved.set(key, process.env[key]);
    process.env.RESEND_API_KEY = "re_areallylongrealkey0000000000000000";
    process.env.EMAIL_FROM = "Site <noreply@example.com>";
    process.env.CONTACT_EMAIL_TO = "owner@example.com";
    sendMock.mockReset();
    sendMock.mockResolvedValue({ data: { id: "email_1" }, error: null });
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.restoreAllMocks();
  });

  it("answers a filled honeypot like a delivered message and sends nothing", async () => {
    const res = await post({ ...VALID, _gotcha: "https://spam.example", elapsedMs: 9000 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("answers a submit under 3 seconds like a delivered message and sends nothing", async () => {
    const res = await post({ ...VALID, _gotcha: "", elapsedMs: 500 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("delivers a human submit and cuts the subject to 150 characters", async () => {
    const res = await post({ ...VALID, subject: "x".repeat(400), _gotcha: "", elapsedMs: 8000 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0].subject).toBe("x".repeat(150));
  });

  it("fails open: a payload without the guard fields is still delivered", async () => {
    const res = await post(VALID);
    expect(res.status).toBe(200);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("keeps field validation ahead of the guard", async () => {
    const res = await post({ name: "", email: "nope", message: "", _gotcha: "bot" });
    expect(res.status).toBe(422);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe("ContactForm — spam guard fields and visitor copy (H05)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the honeypot out of reach and sends it with elapsedMs", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ok: true, demo: true }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<ContactForm />);

    const honeypot = container.querySelector('input[name="_gotcha"]') as HTMLInputElement;
    expect(honeypot.tabIndex).toBe(-1);
    expect(honeypot.closest('[aria-hidden="true"]')).not.toBeNull();

    fireEvent.change(screen.getByLabelText("Namn"), { target: { value: "Anna" } });
    fireEvent.change(screen.getByLabelText("E-post"), { target: { value: "anna@example.com" } });
    fireEvent.change(screen.getByLabelText("Meddelande"), { target: { value: "Hej!" } });
    fireEvent.click(screen.getByRole("button", { name: "Skicka meddelande" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body._gotcha).toBe("");
    expect(typeof body.elapsedMs).toBe("number");

    const notice = await screen.findByText(/Demo: meddelandet skickades inte på riktigt/);
    expect(notice.textContent).not.toMatch(/Byggblock|byggaren|Resend|integration/i);
  });
});
