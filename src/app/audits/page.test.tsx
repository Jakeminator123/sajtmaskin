import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { getSavedAudits } = vi.hoisted(() => ({ getSavedAudits: vi.fn() }));

vi.mock("@/lib/auth/auth-store", () => ({
  useAuth: () => ({ isAuthenticated: true, isInitialized: true }),
}));
vi.mock("@/lib/audits-client", () => ({
  getSavedAudits,
  getSavedAudit: vi.fn(),
  deleteSavedAudit: vi.fn(),
}));
vi.mock("@/components/layout/navbar", () => ({ Navbar: () => null }));
vi.mock("@/components/layout/shader-background", () => ({ ShaderBackground: () => null }));
vi.mock("@/components/auth/auth-modal", () => ({ AuthModal: () => null }));
vi.mock("@/components/modals/audit-modal", () => ({ AuditModal: () => null }));

import AuditsPage from "./page";

describe("Mina analyser (F-27)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    getSavedAudits.mockReset();
  });

  it("säger «analyser», aldrig «audits», när listan inte kan hämtas", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getSavedAudits.mockRejectedValue(new Error("Kunde inte hämta audits."));
    render(<AuditsPage />);

    expect(
      await screen.findByText("Kunde inte hämta dina analyser. Försök igen om en stund."),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/audit/i);
  });

  it("säger «analyser» när listan är tom", async () => {
    getSavedAudits.mockResolvedValue([]);
    render(<AuditsPage />);

    expect(await screen.findByText("Inga sparade analyser än")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/audit/i);
  });
});
