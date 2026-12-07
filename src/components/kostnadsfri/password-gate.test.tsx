import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KOSTNADSFRI_INFORMATION_PATH } from "@/lib/kostnadsfri/analytics-paths";
import { PasswordGate } from "./password-gate";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: ReactNode;
    href: string;
    [key: string]: unknown;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("./intro-video", () => ({
  IntroVideo: () => null,
}));

afterEach(cleanup);

describe("PasswordGate", () => {
  it("links the offer copy to the invite-only information page", () => {
    render(
      <PasswordGate slug="acme-ab" companyName="Acme AB" onSuccess={() => {}} />,
    );

    expect(
      screen.getByRole("link", { name: "Läs mer om erbjudandet" }).getAttribute("href"),
    ).toBe(KOSTNADSFRI_INFORMATION_PATH);
    expect(screen.getByText(/Vill du veta mer får du gärna läsa mer om erbjudandet/)).toBeTruthy();
  });

  it("visar koden i klartext och behåller en egen kod med mellanslag", () => {
    render(<PasswordGate slug="acme-ab" companyName="Acme AB" onSuccess={() => {}} />);
    const field = screen.getByLabelText("Koden från mejlet") as HTMLInputElement;
    expect(field.type).toBe("text");
    expect(field.getAttribute("autocomplete")).toBe("one-time-code");
    fireEvent.change(field, { target: { value: "Sommar 2026" } });
    expect(field.value).toBe("Sommar 2026");
  });

  // Återinträde (ägarbeslut 2026-12-07): the code leads back to the site built on
  // the invitation's unsaved campaign account only if the gate passes the path on.
  it("lämnar verifieringens väg tillbaka till byggaren vidare", async () => {
    const reentryPath = "/builder?project=project_built&chatId=chat_built";
    const companyData = { companyName: "Acme AB" };
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ success: true, companyData, account: "campaign", reentryPath }), { status: 200 })));
    const onSuccess = vi.fn();
    try {
      render(<PasswordGate slug="acme-ab" companyName="Acme AB" onSuccess={onSuccess} />);
      fireEvent.change(screen.getByLabelText("Koden från mejlet"), { target: { value: "kR7mXp2q" } });
      fireEvent.click(screen.getByRole("button", { name: "Kom igång" }));
      await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
      expect(onSuccess).toHaveBeenCalledWith(companyData, "campaign", null, null, reentryPath);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
