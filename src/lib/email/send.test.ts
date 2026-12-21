import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  resendApiKey: "re_test_key",
  runtime: "development" as "development" | "preview" | "production",
}));
const send = vi.hoisted(() => vi.fn());

vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
  },
}));
vi.mock("@/lib/config", () => ({
  SECRETS: {
    get resendApiKey() {
      return state.resendApiKey;
    },
    emailFrom: "Sajtmaskin <noreply@example.test>",
  },
  URLS: { baseUrl: "https://app.example.test" },
  getRuntimeEnvironment: () => state.runtime,
}));

import { sendPasswordResetEmail, sendVerificationEmail } from "./send";

const TOKEN = "secret-token-abc123";

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "");
  state.resendApiKey = "re_test_key";
  state.runtime = "development";
  send.mockReset();
  send.mockResolvedValue({ data: { id: "mail_1" }, error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function sentHtml(): string {
  return (send.mock.calls[0]?.[0] as { html: string }).html;
}

describe("verifieringsmejlet (F-02, 8B-04)", () => {
  it("escapar namnet så att registreringen inte kan lägga in egen HTML", async () => {
    await sendVerificationEmail("kund@example.test", TOKEN, {
      name: '<a href="https://evil.test">Logga in här</a>',
      validHours: 24,
    });

    const html = sentHtml();
    expect(html).not.toContain('<a href="https://evil.test">');
    expect(html).toContain("&lt;a href=&quot;https://evil.test&quot;&gt;");
  });

  it("escapar länken i href och text, som återställningsmejlet", async () => {
    await sendVerificationEmail("kund@example.test", TOKEN, {
      returnTo: "/projects",
      validHours: 24,
    });

    const html = sentHtml();
    expect(html).toContain(`?token=${TOKEN}&amp;returnTo=`);
    expect(html).not.toMatch(/&returnTo=/);
  });

  it("säger samma giltighetstid som token skapas med", async () => {
    await sendVerificationEmail("kund@example.test", TOKEN, { validHours: 48 });
    expect(sentHtml()).toContain("Länken är giltig i 48 timmar.");
    expect(sentHtml()).not.toContain("24 timmar");
  });
});

describe("utan RESEND_API_KEY (F-08)", () => {
  beforeEach(() => {
    state.resendApiKey = "";
  });

  it.each(["preview", "production"] as const)(
    "skriver aldrig länken eller hela adressen i loggen på %s",
    async (runtime) => {
      state.runtime = runtime;
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      const verification = await sendVerificationEmail("kund@example.test", TOKEN, { validHours: 24 });
      const reset = await sendPasswordResetEmail("kund@example.test", TOKEN, { validMinutes: 60 });

      expect(verification).toMatchObject({ success: false, deliveryMode: "provider_missing" });
      expect(reset).toMatchObject({ success: false, deliveryMode: "provider_missing" });
      const logged = JSON.stringify([...info.mock.calls, ...warn.mock.calls]);
      expect(logged).not.toContain(TOKEN);
      expect(logged).not.toContain("kund@example.test");
      expect(logged).toContain("k***@example.test");
    },
  );

  it("behåller länken i en lokal process, med maskerad mottagare", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await sendPasswordResetEmail("kund@example.test", TOKEN, { validMinutes: 60 });

    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain(TOKEN);
    expect(logged).not.toContain("kund@example.test");
  });
});

describe("länkens bas på Vercel (F-25)", () => {
  it.each(["preview", "production"])(
    "skickar inget mejl med localhost-länk när VERCEL_ENV=%s",
    async (vercelEnv) => {
      vi.stubEnv("VERCEL_ENV", vercelEnv);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await sendVerificationEmail("kund@example.test", TOKEN, {
        baseUrl: "http://localhost:3000",
        validHours: 24,
      });

      expect(result).toMatchObject({ success: false, deliveryMode: "failed" });
      expect(send).not.toHaveBeenCalled();
      expect(JSON.stringify(error.mock.calls)).not.toContain(TOKEN);
    },
  );

  it("skickar med https-bas på Vercel", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const result = await sendPasswordResetEmail("kund@example.test", TOKEN, {
      baseUrl: "https://sajtmaskin.se",
      validMinutes: 60,
    });
    expect(result).toMatchObject({ success: true });
    expect(sentHtml()).toContain("https://sajtmaskin.se/api/auth/reset-password?token=");
  });

  it("godtar localhost lokalt, också med en hämtad VERCEL_ENV=development", async () => {
    vi.stubEnv("VERCEL_ENV", "development");
    const result = await sendVerificationEmail("kund@example.test", TOKEN, {
      baseUrl: "http://localhost:3000",
      validHours: 24,
    });
    expect(result).toMatchObject({ success: true });
  });
});
