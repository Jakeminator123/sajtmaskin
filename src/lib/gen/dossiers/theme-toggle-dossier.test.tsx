import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "../../../../data/dossiers/soft/theme-toggle/components/theme-provider";
import { ThemeToggle } from "../../../../data/dossiers/soft/theme-toggle/components/theme-toggle";

function stubSystemTheme(prefersDark: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: prefersDark && query.includes("dark"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null,
    })),
  );
  window.matchMedia = globalThis.matchMedia;
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.className = "";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ThemeToggle — ljust och mörkt tema (theme-toggle)", () => {
  it("följer systemets mörka läge som standard och erbjuder byte till ljust", async () => {
    stubSystemTheme(true);
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );
    await act(async () => {});

    const button = screen.getByRole("button", { name: "Byt till ljust tema" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("växlar till mörkt och sparar valet i localStorage", async () => {
    stubSystemTheme(false);
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );
    await act(async () => {});

    fireEvent.click(screen.getByRole("button", { name: "Byt till mörkt tema" }));

    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(screen.getByRole("button", { name: "Byt till ljust tema" })).toBeTruthy();
  });
});
