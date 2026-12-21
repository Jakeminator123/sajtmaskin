import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("@/lib/auth/auth-store", () => ({
  useAuth: () => ({
    user: null,
    isAuthenticated: false,
    diamonds: null,
    logout: vi.fn(),
    fetchUser: vi.fn(),
    isInitialized: true,
  }),
}));

import { Navbar } from "./navbar";

describe("Navbar — mobilmenyn (F-28)", () => {
  it("menyknappen har ett namn och säger om menyn är öppen", () => {
    render(<Navbar />);

    const toggle = screen.getByRole("button", { name: "Öppna menyn" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);

    const close = screen.getByRole("button", { name: "Stäng menyn" });
    expect(close.getAttribute("aria-expanded")).toBe("true");
    expect(close.getAttribute("aria-controls")).toBe("navbar-mobile-menu");
  });

  it("mobilmenyn har Mallar, precis som skrivbordsmenyn", () => {
    const { container } = render(<Navbar />);
    fireEvent.click(screen.getByRole("button", { name: "Öppna menyn" }));

    const menu = container.querySelector("#navbar-mobile-menu") as HTMLElement;
    expect(menu).not.toBeNull();
    expect(within(menu).getByRole("link", { name: "Mallar" }).getAttribute("href")).toBe(
      "/templates",
    );
  });
});
