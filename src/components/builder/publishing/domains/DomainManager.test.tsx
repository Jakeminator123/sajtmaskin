/**
 * UI-tests for DomainManager error/status surfacing (G#75 / U#11 / U#12).
 *
 * Covers the regression that search- and save-failures were hidden:
 * - Search error → visible error banner (NOT "Inga resultat hittades").
 * - Empty results → "Inga resultat hittades" (unchanged happy path).
 * - Link success + save failure → non-blocking saveWarning banner in the
 *   verify step, while the verify flow still renders.
 * - Link failure → existing linkError banner, stays on the connect step.
 *
 * fetch is mocked per-endpoint via a URL switch (mirrors SeoOptInPanel.test).
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DomainManager } from "./DomainManager";
import { CENTENARIAN_ID_ERROR } from "@/lib/domains/registrant";

type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function mockFetch(handler: FetchHandler) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    return handler(url, init);
  }) as unknown as typeof fetch;
}

const AVAILABLE_RESULT = {
  domain: "mittforetag.se",
  available: true,
  price: 99,
  currency: "SEK",
  provider: "loopia" as const,
  purchaseUrl: null,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DomainManager error/status surfacing", () => {
  beforeEach(() => {
    // Clipboard is touched by copy buttons in some steps.
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn(async () => undefined) },
    });
  });

  it("follows a registered order until the worker confirms DNS and HTTPS", async () => {
    const originalUrl = window.location.href;
    const order = { id: "o", domain: "exempel.se", status: "registered" };
    const orders = vi.fn().mockReturnValueOnce({ ...order, connectionPending: true })
      .mockReturnValueOnce({ ...order, linkedToProject: true });
    mockFetch(() => json({ order: orders() }));
    vi.useFakeTimers();
    window.history.replaceState({}, "", "/builder?domainOrder=o");
    try {
      await act(async () => { render(<DomainManager open onClose={() => {}} chatId="chat_1" />); });
      expect(screen.getByText(/Vi kontrollerar DNS och HTTPS/)).toBeTruthy();
      const stages = () => screen.getAllByRole("listitem").map((item) => item.textContent);
      expect(stages()).toEqual(expect.arrayContaining(["Betalning klar", "Registrering hos Loopia klar", "Koppling till din sajt pågår"]));
      expect(screen.queryByRole("button", { name: /Besök exempel\.se/ })).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
      expect(screen.getByText(/din sajt är tillgänglig via HTTPS/)).toBeTruthy();
      expect(stages()).toContain("Koppling till din sajt klar");
      expect(screen.getByRole("button", { name: /Besök exempel\.se/ })).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(24_000); });
      expect(orders).toHaveBeenCalledTimes(2);
    } finally {
      window.history.replaceState({}, "", originalUrl);
      vi.useRealTimers();
    }
  });

  it.each([
    // [stored order, the step shown as current, steps shown as done]
    [{ status: "pending_payment" }, "Betalning", 2],
    [{ status: "registering" }, "Registrering", 3],
    [{ status: "paid" }, "Registrering", 3],
    [{ status: "registered", linkedToProject: true }, null, 4],
  ])("never shows the purchase further along than the stored order (%o)", async (stored, current, done) => {
    const originalUrl = window.location.href;
    mockFetch(() => json({ order: { id: "o", domain: "exempel.se", ...stored } }));
    window.history.replaceState({}, "", "/builder?domainOrder=o");
    try {
      await act(async () => { render(<DomainManager open onClose={() => {}} chatId="chat_1" />); });
      const stepper = screen.getByRole("list", { name: "Steg i domänköpet" });
      expect(stepper.textContent).not.toContain("Klart");
      const currentStep = within(stepper).queryByRole("listitem", { current: "step" });
      expect(currentStep?.textContent ?? null).toBe(current === null ? null : String(done + 1) + current);
      expect(stepper.querySelectorAll("svg")).toHaveLength(done);
    } finally {
      window.history.replaceState({}, "", originalUrl);
    }
  });

  it.each([
    { status: "refunded" },
    { status: "registration_failed" },
    { status: "expired" },
    { status: "registering", needsReview: true },
    { status: "registration_failed", refundPending: true },
  ])("shows no purchase steps for a stopped order (%o)", async (stored) => {
    const originalUrl = window.location.href;
    mockFetch(() => json({ order: { id: "o", domain: "exempel.se", ...stored } }));
    window.history.replaceState({}, "", "/builder?domainOrder=o");
    try {
      await act(async () => { render(<DomainManager open onClose={() => {}} chatId="chat_1" />); });
      expect(screen.queryByRole("list", { name: "Steg i domänköpet" })).toBeNull();
      expect(screen.queryByRole("list", { name: "Så långt har köpet kommit" })).toBeNull();
    } finally {
      window.history.replaceState({}, "", originalUrl);
    }
  });

  describe("after the customer left Stripe without paying", () => {
    const started = { id: "o", domain: "exempel.se", status: "pending_payment", priceSek: 200, renewalSek: 300, currency: "SEK" };
    let originalUrl = "";
    const checkout = vi.fn<(body: Record<string, unknown>) => void>();

    function returnCanceled(answer: (body: Record<string, unknown>) => Response) {
      checkout.mockClear();
      mockFetch((url, init) => {
        if (url.startsWith("/api/domains/purchase?orderId=")) return json({ order: started });
        if (url === "/api/domains/purchase") {
          const body = JSON.parse(String(init?.body));
          checkout(body);
          return answer(body);
        }
        if (url.includes("/api/domains/check")) {
          return json({ results: [{ ...AVAILABLE_RESULT, domain: "exempel.se", price: 200, purchasable: true, renewalSek: 300 }] });
        }
        return json({}, 404);
      });
      window.history.replaceState({}, "", "/builder?domainOrder=o&domainPurchase=canceled");
    }

    beforeEach(() => { originalUrl = window.location.href; });
    afterEach(() => { window.history.replaceState({}, "", originalUrl); });

    it("shows the started purchase and continues to the same payment page", async () => {
      returnCanceled(() => json({ success: true, resumed: true,
        url: `${window.location.origin}/builder?domainOrder=o&domainPurchase=canceled#betalning-cs_0` }));
      await act(async () => { render(<DomainManager open onClose={() => {}} chatId="chat_1" />); });
      expect(screen.getByText("Köpet av exempel.se är påbörjat")).toBeTruthy();
      const resume = screen.getByRole("button", { name: "Fortsätt till betalningen" });
      const change = screen.getByRole("button", { name: "Ändra uppgifter" });
      for (const button of [resume, change]) expect(button.className).toMatch(/(?:^|\s)max-sm:h-11(?:\s|$)/);
      fireEvent.click(resume);
      await waitFor(() => expect(window.location.hash).toBe("#betalning-cs_0"));
      // Only the order id travels: the holder details stay on the server.
      expect(checkout).toHaveBeenCalledWith({ resumeOrderId: "o" });
    });

    it("lets the customer change the details and start over with the new holder", async () => {
      returnCanceled(() => json({ error: "Testkvittot" }, 409));
      await act(async () => { render(<DomainManager open onClose={() => {}} chatId="chat_1" />); });
      fireEvent.click(screen.getByRole("button", { name: "Ändra uppgifter" }));
      expect(screen.getByText(/Du har redan ett påbörjat köp av exempel\.se/)).toBeTruthy();
      const form = screen.getByRole("button", { name: /Till betalning · 200 kr/ }).closest("form")!;
      fireEvent.click(screen.getByRole("radio", { name: "Privatperson" }));
      const fields = { firstname: "Ny", lastname: "Innehavare", orgno: "800101-0000", street: "Nyvägen 2", zip: "123 45", city: "Teststad", phone: "070-0000000", email: "ny@example.test" };
      for (const [name, value] of Object.entries(fields)) fireEvent.change(form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!, { target: { value } });
      fireEvent.click(screen.getByRole("checkbox"));
      fireEvent.submit(form);
      await screen.findByText("Testkvittot");
      expect(checkout).toHaveBeenCalledWith(expect.objectContaining({
        domain: "exempel.se", chatId: "chat_1", priceSek: 200, renewalSek: 300,
        registrant: expect.objectContaining({ street: "Nyvägen 2" }),
      }));
    });

    it("shows the started purchase again when the customer searches the same name", async () => {
      returnCanceled(() => json({}, 404));
      await act(async () => { render(<DomainManager open onClose={() => {}} chatId="chat_1" />); });
      fireEvent.click(screen.getByRole("button", { name: /Tillbaka till domänsök/ }));
      fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "exempel.se" } });
      fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
      const notice = await screen.findByText("Du har ett påbörjat köp av exempel.se");
      const box = notice.closest("[role=status]") as HTMLElement;
      expect(within(box).getByRole("button", { name: "Fortsätt till betalningen" })).toBeTruthy();
      expect(within(box).getByRole("button", { name: "Ändra uppgifter" })).toBeTruthy();
    });

    it("keeps the reason the payment page could not be opened while the order is still followed", async () => {
      const reason = "Vi når inte betalningen just nu. Ditt påbörjade köp finns kvar, försök igen om en stund.";
      returnCanceled(() => json({ error: reason, reason: "checkout_unavailable" }, 503));
      vi.useFakeTimers();
      try {
        await act(async () => { render(<DomainManager open onClose={() => {}} chatId="chat_1" />); });
        fireEvent.click(screen.getByRole("button", { name: "Fortsätt till betalningen" }));
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(screen.getByRole("alert").textContent).toBe(reason);
        // The next successful read of the order must not wipe an answer it did not give.
        await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
        expect(screen.getByRole("alert").textContent).toBe(reason);
        expect((screen.getByRole("button", { name: "Fortsätt till betalningen" }) as HTMLButtonElement).disabled).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("follows a payment that already went through instead of asking for another", async () => {
      returnCanceled(() => json({ success: true, outcome: "already_paid", orderId: "o", domain: "exempel.se" }));
      await act(async () => { render(<DomainManager open onClose={() => {}} chatId="chat_1" />); });
      fireEvent.click(screen.getByRole("button", { name: "Fortsätt till betalningen" }));
      expect(await screen.findByText("Köpet är redan betalt. Du behöver inte betala igen.")).toBeTruthy();
      expect(screen.getByText("Betalningen är mottagen")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Fortsätt till betalningen" })).toBeNull();
    });
  });

  it("gives every control in the search and holder form a 44 px touch height on mobile", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return json({ results: [
          { ...AVAILABLE_RESULT, purchasable: true, renewalSek: 159 },
          { ...AVAILABLE_RESULT, domain: "mittforetag.nu", available: false },
        ] });
      }
      return json({}, 404);
    });
    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "mittforetag" } });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    await screen.findByRole("button", { name: "Köp" });
    const dialog = screen.getByRole("dialog");
    const tall = (element: Element) => /(?:^|\s)max-sm:(?:min-)?h-11(?:\s|$)/.test(element.className);
    const short = () => [...dialog.querySelectorAll("button, input")].filter((element) => !tall(element))
      .map((element) => element.textContent || element.getAttribute("name") || element.getAttribute("placeholder"));
    // The dialog's own close cross gets its 44 px from the dialog's classes.
    expect(dialog.className).toMatch(/max-sm:\[&>\[data-slot=dialog-close\]\]:size-11/);
    expect(short()).toEqual(["Close"]);

    fireEvent.click(screen.getByRole("button", { name: "Köp" }));
    const terms = dialog.querySelector('input[name="terms"]')!;
    expect(terms.className).toMatch(/max-sm:size-5/);
    // The terms box is enlarged and its whole label row, 44 px tall, toggles it.
    expect(tall(terms.closest("label")!)).toBe(true);
    expect(short()).toEqual(["terms", "Close"]);
  });

  it("shows the personnummer format to a private holder and the organisation number to a company", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/check")) return json({ results: [{ ...AVAILABLE_RESULT, purchasable: true, renewalSek: 159 }] });
      return json({}, 404);
    });
    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "mittforetag.se" } });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Köp" }));
    const form = screen.getByRole("button", { name: /Till betalning/ }).closest("form")!;
    const orgno = () => form.querySelector<HTMLInputElement>('input[name="orgno"]')!;
    expect(orgno().placeholder).toBe("556677-8899");
    fireEvent.click(screen.getByRole("radio", { name: "Privatperson" }));
    expect(orgno().placeholder).toBe("ÅÅMMDD-XXXX");
    // The rule is the same; only the example in the message follows the holder.
    fireEvent.change(orgno(), { target: { value: "12345" } });
    fireEvent.submit(form);
    expect(screen.getByText("Skriv tio siffror, till exempel ÅÅMMDD-XXXX.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Företag" }));
    expect(orgno().placeholder).toBe("556677-8899");
    expect(screen.getByText("Skriv tio siffror, till exempel 556677-8899.")).toBeTruthy();
  });

  it("opens the holder form with both prices and waits for consent before checkout", async () => {
    const checkout = vi.fn();
    mockFetch((url, init) => {
      if (url.includes("/api/domains/check")) return json({ results: [{ ...AVAILABLE_RESULT, purchasable: true, renewalSek: 159 }] });
      checkout(JSON.parse(String(init?.body)));
      return json({ error: "Testkvittot" }, 409);
    });
    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "mittforetag.se" } });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Köp" }));
    const summary = screen.getByText("Första året").closest("dl")!;
    expect(summary.textContent).toMatch(/Första året99 kr.*Därefter159 kr per år/);
    expect(screen.getByRole("listitem", { current: "step" }).textContent).toContain("Dina uppgifter");
    expect(checkout).not.toHaveBeenCalled();
    const pay = screen.getByRole("button", { name: /Till betalning · 99 kr/ });
    const form = pay.closest("form")!;
    fireEvent.submit(form);
    expect(checkout).not.toHaveBeenCalled();
    expect(screen.getByText("Fyll i företagets namn.")).toBeTruthy();
    expect(screen.getByText("Godkänn villkoren för att gå vidare.")).toBeTruthy();
    // Typed the way people type: the form rewrites separators, never digits.
    const fields = { company: "Test AB", firstname: "Test", lastname: "Person", orgno: "5566778899", street: "Testgatan 1", zip: "12345", city: "Teststad", phone: "+46 70 000 00 00", email: "Test@Example.test" };
    for (const [name, value] of Object.entries(fields)) fireEvent.change(form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!, { target: { value } });
    fireEvent.submit(form);
    expect(checkout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.submit(form);
    await screen.findByText("Testkvittot");
    expect(checkout).toHaveBeenCalledWith(expect.objectContaining({
      priceSek: 99,
      renewalSek: 159,
      registrant: { ...fields, orgno: "556677-8899", zip: "123 45", phone: "070-0000000", email: "test@example.test", acceptedTerms: true },
    }));
  });

  it("registers a private holder without a company name", async () => {
    const checkout = vi.fn();
    mockFetch((url, init) => {
      if (url.includes("/api/domains/check")) return json({ results: [{ ...AVAILABLE_RESULT, purchasable: true, renewalSek: 159 }] });
      checkout(JSON.parse(String(init?.body)));
      return json({ error: "Testkvittot" }, 409);
    });
    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "mittforetag.se" } });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Köp" }));
    const form = screen.getByRole("button", { name: /Till betalning/ }).closest("form")!;
    fireEvent.change(form.querySelector<HTMLInputElement>('input[name="company"]')!, { target: { value: "Ska inte följa med" } });
    fireEvent.click(screen.getByRole("radio", { name: "Privatperson" }));
    expect(form.querySelector('input[name="company"]')).toBeNull();
    expect(screen.getByLabelText("Personnummer")).toBeTruthy();
    const fields = { firstname: "Test", lastname: "Person", orgno: "19800101-0000", street: "Testgatan 1", zip: "123 45", city: "Teststad", phone: "070-0000000", email: "test@example.test" };
    for (const [name, value] of Object.entries(fields)) fireEvent.change(form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!, { target: { value } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.submit(form);
    await screen.findByText("Testkvittot");
    expect(checkout.mock.calls[0][0].registrant).toEqual({ ...fields, orgno: "800101-0000", company: "", acceptedTerms: true });
  });

  it("never rewrites the personnummer of a holder over 100 and sends nothing", async () => {
    const checkout = vi.fn();
    mockFetch((url, init) => {
      if (url.includes("/api/domains/check")) return json({ results: [{ ...AVAILABLE_RESULT, purchasable: true, renewalSek: 159 }] });
      checkout(JSON.parse(String(init?.body)));
      return json({ error: "Testkvittot" }, 409);
    });
    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "mittforetag.se" } });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Köp" }));
    const form = screen.getByRole("button", { name: /Till betalning/ }).closest("form")!;
    fireEvent.click(screen.getByRole("radio", { name: "Privatperson" }));
    const fields = { firstname: "Test", lastname: "Person", street: "Testgatan 1", zip: "123 45", city: "Teststad", phone: "070-0000000", email: "test@example.test" };
    for (const [name, value] of Object.entries(fields)) fireEvent.change(form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!, { target: { value } });
    fireEvent.click(screen.getByRole("checkbox"));
    const orgno = form.querySelector<HTMLInputElement>('input[name="orgno"]')!;
    for (const typed of ["260101+0000", "19160101-0000"]) {
      fireEvent.change(orgno, { target: { value: typed } });
      fireEvent.blur(orgno);
      expect(orgno.value).toBe(typed);
      fireEvent.submit(form);
      expect(screen.getByText(CENTENARIAN_ID_ERROR)).toBeTruthy();
    }
    await act(async () => {});
    expect(checkout).not.toHaveBeenCalled();
  });

  it("starts the holder form from the account and the site's saved company details", async () => {
    const { useAuthStore } = await import("@/lib/auth/auth-store");
    const previous = useAuthStore.getState().user;
    useAuthStore.setState({ user: { id: "u", name: "Anna Maria Exempel", email: "konto@example.test" } as never });
    try {
      mockFetch((url) => {
        if (url.includes("/api/domains/check")) return json({ results: [{ ...AVAILABLE_RESULT, purchasable: true, renewalSek: 159 }] });
        if (url.includes("/api/projects/proj_1/preferences")) {
          return json({ success: true, preferences: { business: { hours: { mode: "unspecified", week: null }, lastSetAt: null,
            contact: { phone: "+46 8 123 456 78", email: "info@example.test", orgNumber: "556677-8899", address: { street: "Testgatan 1", postalCode: "123 45", city: "Teststad" } } } } });
        }
        return json({}, 404);
      });
      render(<DomainManager open onClose={() => {}} chatId="chat_1" projectId="proj_1" />);
      fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "mittforetag.se" } });
      fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
      fireEvent.click(await screen.findByRole("button", { name: "Köp" }));
      const form = screen.getByRole("button", { name: /Till betalning/ }).closest("form")!;
      const read = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value;
      fireEvent.change(form.querySelector<HTMLInputElement>('input[name="city"]')!, { target: { value: "Egen ort" } });
      await waitFor(() => expect(read("orgno")).toBe("556677-8899"));
      expect(read("firstname")).toBe("Anna Maria");
      expect(read("lastname")).toBe("Exempel");
      expect(read("email")).toBe("konto@example.test");
      expect(read("phone")).toBe("08-12345678");
      expect(read("street")).toBe("Testgatan 1");
      expect(read("zip")).toBe("123 45");
      expect(read("city")).toBe("Egen ort");
      expect(read("company")).toBe("");
      expect(screen.getByText(/Vi har fyllt i det vi redan vet/)).toBeTruthy();
    } finally {
      useAuthStore.setState({ user: previous });
    }
  });

  it("never puts the site's organisation number in a private holder's personnummer", async () => {
    let release: () => void = () => {};
    const factsArrive = new Promise<void>((resolve) => { release = resolve; });
    mockFetch(async (url) => {
      if (url.includes("/api/domains/check")) return json({ results: [{ ...AVAILABLE_RESULT, purchasable: true, renewalSek: 159 }] });
      if (url.includes("/api/projects/proj_1/preferences")) {
        await factsArrive;
        return json({ success: true, preferences: { business: { hours: { mode: "unspecified", week: null }, lastSetAt: null,
          contact: { phone: null, email: null, orgNumber: "556677-8899", address: { street: "Testgatan 1", postalCode: "123 45", city: "Teststad" } } } } });
      }
      return json({}, 404);
    });
    render(<DomainManager open onClose={() => {}} chatId="chat_1" projectId="proj_1" />);
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "mittforetag.se" } });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Köp" }));
    const form = screen.getByRole("button", { name: /Till betalning/ }).closest("form")!;
    const read = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value;
    // Chosen before the site's details arrive: the late prefill skips the number.
    fireEvent.click(screen.getByRole("radio", { name: "Privatperson" }));
    await act(async () => { release(); });
    await waitFor(() => expect(read("street")).toBe("Testgatan 1"));
    expect(read("orgno")).toBe("");
    // Företag brings the organisation number back; Privatperson empties it again.
    fireEvent.click(screen.getByRole("radio", { name: "Företag" }));
    expect(read("orgno")).toBe("556677-8899");
    fireEvent.click(screen.getByRole("radio", { name: "Privatperson" }));
    expect(read("orgno")).toBe("");
    // A number the customer typed is theirs and survives the switch.
    fireEvent.change(form.querySelector<HTMLInputElement>('input[name="orgno"]')!, { target: { value: "800101-0000" } });
    fireEvent.click(screen.getByRole("radio", { name: "Företag" }));
    expect(read("orgno")).toBe("800101-0000");
  });

  it("guides to a registrar when a free domain cannot be bought here, and links a taken one the customer owns", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return json({ results: [
          { ...AVAILABLE_RESULT, priceEstimated: true, purchasable: false, purchaseUrl: "https://registrar.example/kop" },
          { ...AVAILABLE_RESULT, domain: "mittforetag.nu", available: false },
        ] });
      }
      return json({}, 404);
    });
    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), { target: { value: "mittforetag" } });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    await screen.findByText(/Köp direkt här är inte öppet ännu/);
    expect(screen.queryByRole("button", { name: "Köp" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Välj" }));
    const link = screen.getByRole("link", { name: /Köp mittforetag\.se hos registrar/ });
    expect(link.getAttribute("href")).toBe("https://registrar.example/kop");
    expect(screen.getByText(/priset ovan är en uppskattning/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Till betalning/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Tillbaka/ }));
    fireEvent.click(screen.getByRole("button", { name: "Den är min" }));
    expect((screen.getByPlaceholderText("exempel.se") as HTMLInputElement).value).toBe("mittforetag.nu");
    expect(screen.getByRole("button", { name: /Koppla mittforetag\.nu/ })).toBeTruthy();
  });

  it("shows a search error banner instead of 'Inga resultat hittades'", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return json({ error: "Sökmotorn svarade inte" }, 500);
      }
      return json({}, 200);
    });

    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);

    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), {
      target: { value: "mittforetag.se" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));

    await waitFor(() => {
      expect(screen.getByText(/Sökmotorn svarade inte/i)).toBeTruthy();
    });
    expect(screen.queryByText(/Inga resultat hittades/i)).toBeNull();
  });

  it("shows 'Inga resultat hittades' when the search returns empty", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return json({ results: [] }, 200);
      }
      return json({}, 200);
    });

    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);

    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), {
      target: { value: "mittforetag.se" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));

    await waitFor(() => {
      expect(screen.getByText(/Inga resultat hittades/i)).toBeTruthy();
    });
    expect(screen.queryByText(/Inga resultat hittades/i)).toBeTruthy();
  });

  it("ignores a stale out-of-order search result/error from an earlier search", async () => {
    // First /api/domains/check is deferred and will later fail; the second
    // search resolves immediately with results. The stale first response
    // must not overwrite the newer results nor flash an error banner.
    let resolveStaleSearch: ((res: Response) => void) | null = null;
    const staleSearch = new Promise<Response>((resolve) => {
      resolveStaleSearch = resolve;
    });
    let checkCalls = 0;

    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        checkCalls += 1;
        return checkCalls === 1
          ? staleSearch
          : json({ results: [AVAILABLE_RESULT] }, 200);
      }
      return json({}, 200);
    });

    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);

    const input = screen.getByPlaceholderText(/mittforetag\.se/i);
    fireEvent.change(input, { target: { value: "mittforetag.se" } });

    // Fire two searches before React can flush the disabled state (mirrors a
    // real double-click): #1 is the slow/stale one, #2 resolves fast.
    const searchBtn = screen.getByRole("button", { name: /Sök/i });
    await act(async () => {
      searchBtn.click();
      searchBtn.click();
      await Promise.resolve();
    });

    // Search #2 resolves with results.
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Välj" })).toBeTruthy();
    });

    // Now the stale search #1 fails — the guard must drop it.
    await act(async () => {
      resolveStaleSearch?.(
        new Response(JSON.stringify({ error: "stale" }), { status: 500 }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByText(/^stale$/i)).toBeNull();
    expect(screen.queryByText(/Sökning misslyckades/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Välj" })).toBeTruthy();
  });

  it("resets the search spinner when the dialog closes mid-search", async () => {
    // The first /api/domains/check is deferred (still in flight when the
    // dialog closes). A stuck isSearching would leave the reopened Sök button
    // disabled forever, because handleSearch's finally only clears it when the
    // captured generation still matches.
    let resolveSearch: ((res: Response) => void) | null = null;
    const pending = new Promise<Response>((resolve) => {
      resolveSearch = resolve;
    });

    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return pending;
      }
      return json({}, 200);
    });

    const { rerender } = render(
      <DomainManager open onClose={() => {}} chatId="chat_1" />,
    );

    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), {
      target: { value: "mittforetag.se" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));

    // Search is in flight → Sök is disabled.
    await waitFor(() => {
      expect((screen.getByRole("button", { name: /Sök/i }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    });

    // Close while the search is still pending, then reopen fresh.
    rerender(<DomainManager open={false} onClose={() => {}} chatId="chat_1" />);
    rerender(<DomainManager open onClose={() => {}} chatId="chat_1" />);

    // Type a fresh query; the button must be enabled again (isSearching reset).
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), {
      target: { value: "annat.se" },
    });
    expect((screen.getByRole("button", { name: /Sök/i }) as HTMLButtonElement).disabled).toBe(
      false,
    );

    // Resolve the stale search so it does not leak; the guard drops it.
    await act(async () => {
      resolveSearch?.(json({ results: [AVAILABLE_RESULT] }, 200));
      await Promise.resolve();
    });
  });

  it("surfaces a non-blocking save warning when /api/domains/save fails after link", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return json({ results: [AVAILABLE_RESULT] }, 200);
      }
      if (url.includes("/api/domains/link")) {
        return json(
          {
            success: true,
            domain: AVAILABLE_RESULT.domain,
            verified: false,
            dnsSetup: null,
            dnsInstructions: null,
          },
          200,
        );
      }
      if (url.includes("/api/domains/save")) {
        // Bodyless 500 → exercises the default save-warning copy.
        return json({}, 500);
      }
      if (url.includes("/api/domains/verify")) {
        return json({ verified: false, verification: [] }, 200);
      }
      return json({}, 200);
    });

    render(
      <DomainManager
        open
        onClose={() => {}}
        chatId="chat_1"
        deploymentId="dep_1"
      />,
    );

    // Search → results
    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), {
      target: { value: "mittforetag.se" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Välj" })).toBeTruthy();
    });

    // Select → connect step
    fireEvent.click(screen.getByRole("button", { name: "Välj" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Koppla mittforetag\.se/i }),
      ).toBeTruthy();
    });

    // Link → verify step + save failure surfaced
    fireEvent.click(screen.getByRole("button", { name: /Koppla mittforetag\.se/i }));

    await waitFor(() => {
      expect(screen.getByText(/kunde inte sparas på publiceringen/i)).toBeTruthy();
    });
    // Verify step still rendered (non-blocking).
    expect(screen.getByText(/Väntar på DNS-propagering/i)).toBeTruthy();
  });

  it("does not warn from a stale background save after the dialog is reset", async () => {
    // First /api/domains/save is deferred (simulates a slow save from an
    // earlier link); later saves succeed immediately.
    let resolveStaleSave: ((res: Response) => void) | null = null;
    const staleSave = new Promise<Response>((resolve) => {
      resolveStaleSave = resolve;
    });
    let saveCalls = 0;

    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return json({ results: [AVAILABLE_RESULT] }, 200);
      }
      if (url.includes("/api/domains/link")) {
        return json(
          {
            success: true,
            domain: AVAILABLE_RESULT.domain,
            verified: false,
            dnsSetup: null,
            dnsInstructions: null,
          },
          200,
        );
      }
      if (url.includes("/api/domains/save")) {
        saveCalls += 1;
        return saveCalls === 1 ? staleSave : json({ success: true }, 200);
      }
      if (url.includes("/api/domains/verify")) {
        return json({ verified: false, verification: [] }, 200);
      }
      return json({}, 200);
    });

    const linkToVerify = async () => {
      fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), {
        target: { value: "mittforetag.se" },
      });
      fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Välj" })).toBeTruthy();
      });
      fireEvent.click(screen.getByRole("button", { name: "Välj" }));
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /Koppla mittforetag\.se/i }),
        ).toBeTruthy();
      });
      fireEvent.click(
        screen.getByRole("button", { name: /Koppla mittforetag\.se/i }),
      );
      await waitFor(() => {
        expect(screen.getByText(/Väntar på DNS-propagering/i)).toBeTruthy();
      });
    };

    const { rerender } = render(
      <DomainManager open onClose={() => {}} chatId="chat_1" deploymentId="dep_1" />,
    );

    // Session 1: link → verify, save #1 is still pending.
    await linkToVerify();

    // Close (resets + bumps the save generation), then reopen fresh.
    rerender(
      <DomainManager open={false} onClose={() => {}} chatId="chat_1" deploymentId="dep_1" />,
    );
    rerender(
      <DomainManager open onClose={() => {}} chatId="chat_1" deploymentId="dep_1" />,
    );

    // Session 2: a new link whose save succeeds.
    await linkToVerify();

    // Now the stale save #1 resolves with a failure — the guard must drop it.
    await act(async () => {
      resolveStaleSave?.(new Response(JSON.stringify({}), { status: 500 }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByText(/kunde inte sparas på publiceringen/i)).toBeNull();
  });

  it("surfaces DNS setup failure warning when link succeeds but auto-DNS fails", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return json({ results: [AVAILABLE_RESULT] }, 200);
      }
      if (url.includes("/api/domains/link")) {
        return json(
          {
            linked: true,
            success: false,
            domain: AVAILABLE_RESULT.domain,
            verified: false,
            dnsSetup: { success: false, method: "loopia", error: "ZONE_ERROR" },
            dnsInstructions: {
              message: "Peka din domän manuellt:",
              records: [
                { type: "CNAME", host: "www", value: "cname.vercel-dns.com", ttl: 3600 },
              ],
            },
          },
          200,
        );
      }
      if (url.includes("/api/domains/verify")) {
        return json({ verified: false, verification: [] }, 200);
      }
      return json({}, 200);
    });

    render(
      <DomainManager open onClose={() => {}} chatId="chat_1" deploymentId="dep_1" />,
    );

    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), {
      target: { value: "mittforetag.se" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Välj" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Välj" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Koppla mittforetag\.se/i }),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Koppla mittforetag\.se/i }));

    await waitFor(() => {
      expect(screen.getByText(/automatisk DNS-konfiguration misslyckades/i)).toBeTruthy();
    });
    expect(screen.getByText(/Väntar på DNS-propagering/i)).toBeTruthy();
  });

  it("shows linkError and stays on connect step when link fails", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/check")) {
        return json({ results: [AVAILABLE_RESULT] }, 200);
      }
      if (url.includes("/api/domains/link")) {
        return json({ error: "Kunde inte koppla domän just nu" }, 400);
      }
      return json({}, 200);
    });

    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);

    fireEvent.change(screen.getByPlaceholderText(/mittforetag\.se/i), {
      target: { value: "mittforetag.se" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Sök/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Välj" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Välj" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Koppla mittforetag\.se/i }),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Koppla mittforetag\.se/i }));

    await waitFor(() => {
      expect(screen.getByText(/Kunde inte koppla domän just nu/i)).toBeTruthy();
    });
    // Still on connect step: the link button is present, verify status is not.
    expect(screen.queryByText(/Väntar på DNS-propagering/i)).toBeNull();
  });

  it("links an already-owned domain without availability or purchase", async () => {
    mockFetch((url) => {
      if (url.includes("/api/domains/link")) {
        return json({
          success: true,
          linked: true,
          domain: "exempel.se",
          verified: false,
          dnsSetup: null,
          dnsInstructions: {
            message: "Peka din domän",
            records: [{ type: "A", host: "exempel.se", value: "192.0.2.10", ttl: 3600 }],
          },
        });
      }
      if (url.includes("/api/domains/verify")) {
        return json({ verified: false }, 200);
      }
      return json({ error: "unexpected" }, 500);
    });

    render(<DomainManager open onClose={() => {}} chatId="chat_1" />);
    fireEvent.click(screen.getByRole("button", { name: /Jag har redan en domän/i }));
    fireEvent.change(screen.getByPlaceholderText("exempel.se"), {
      target: { value: "exempel.se" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Koppla exempel\.se/i }));

    await waitFor(() => {
      expect(screen.getByText(/Väntar på DNS-propagering/i)).toBeTruthy();
    });
    expect(screen.getByText("192.0.2.10")).toBeTruthy();
    const urls = vi.mocked(globalThis.fetch).mock.calls.map(([input]) =>
      typeof input === "string" ? input : input.toString(),
    );
    expect(urls.some((url) => url.includes("/api/domains/check"))).toBe(false);
    expect(urls.some((url) => url.includes("/api/domains/purchase"))).toBe(false);
  });
});
