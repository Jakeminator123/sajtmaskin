// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import KostnadsfriInformationPage from "./page";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("@/components/layout/footer", () => ({ Footer: () => null }));

describe("/kostnadsfri-information", () => {
  it("pekar på /priser i stället för preliminära självkostnader", () => {
    render(<KostnadsfriInformationPage />);

    expect(screen.getByText(/Information uppdaterad 8 december 2026/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "prissidan" }).getAttribute("href")).toBe("/priser");
    expect(screen.getByText(/det finns ingen prenumeration/)).toBeTruthy();
    expect(screen.getByText(/svara på Alinas frågor eller hoppa över/)).toBeTruthy();
    expect(screen.getByText(/ingår ett första bygge och en ändring av samma hemsida/)).toBeTruthy();

    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/självkostnad/i);
    expect(text).not.toMatch(/1–2 kr/);
    expect(text).not.toMatch(/Cirka 10 kr/);
    expect(text).not.toMatch(/15–20 kr/);
    expect(text).not.toMatch(/Preliminära kostnadsuppskattningar/);
  });
});
