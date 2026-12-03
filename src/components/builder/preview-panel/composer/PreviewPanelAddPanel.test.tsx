import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewPanelAddPanel } from "./PreviewPanelAddPanel";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";
import type { ComponentCategory } from "@/lib/shadcn/registry-service";

// Mocka registry-fetcharna (används av "Bläddra"-fliken). Övriga rena
// funktioner/konstanter behålls äkta.
const { getBlocksByCategory, getComponentsByCategory } = vi.hoisted(() => ({
  getBlocksByCategory: vi.fn(),
  getComponentsByCategory: vi.fn(),
}));

vi.mock("@/lib/shadcn/registry-service", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/shadcn/registry-service")>();
  return { ...actual, getBlocksByCategory, getComponentsByCategory };
});

const BLOCK_CATEGORIES: ComponentCategory[] = [
  {
    id: "authentication",
    label: "Authentication",
    labelSv: "Inloggning",
    icon: "🔐",
    items: [
      {
        name: "login-01",
        title: "Login 01",
        description: "Enkelt inloggningsformulär",
        category: "authentication",
        type: "block",
        lightImageUrl: "https://ui.example/login-01-light.png",
      },
    ],
  },
];

const originalFetch = global.fetch;

describe("PreviewPanelAddPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getBlocksByCategory.mockResolvedValue(BLOCK_CATEGORIES);
    getComponentsByCategory.mockResolvedValue([]);
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("öppnar Föreslå som standard utan att hämta något", () => {
    global.fetch = vi.fn() as unknown as typeof fetch;

    render(<PreviewPanelAddPanel />);

    expect(screen.getByText("Lägg till i sajten")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Föreslå/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("tab", { name: /Beskriv|Block/ })).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(getBlocksByCategory).not.toHaveBeenCalled();
  });

  it("switches to the Bläddra gallery and fetches registry data", async () => {
    render(<PreviewPanelAddPanel />);

    fireEvent.click(screen.getByRole("tab", { name: /Bläddra/ }));

    expect(screen.getByRole("button", { name: /Öppna galleri/i })).toBeTruthy();
    expect(screen.queryByText("Login 01")).toBeNull();
    expect(getBlocksByCategory).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Öppna galleri/i }));
    await waitFor(() => screen.getByText("Login 01"));
    expect(getBlocksByCategory).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("stänger Bläddra-overlayn med Escape utan sidoeffekter", async () => {
    render(<PreviewPanelAddPanel />);
    fireEvent.click(screen.getByRole("tab", { name: /Bläddra/ }));
    fireEvent.click(screen.getByRole("button", { name: /Öppna galleri/i }));
    await waitFor(() => screen.getByRole("dialog"));

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByText("Login 01")).toBeNull();
    expect(screen.getByRole("button", { name: /Öppna galleri/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Bläddra/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("Lägg till stänger overlayn innan placeringsläget startar", async () => {
    const onInsertShadcnItem = vi.fn().mockResolvedValue({
      status: "started",
      via: "stream",
    } satisfies SendMessageOutcome);
    const onPickPlacement = vi.fn().mockImplementation(async () => {
      expect(screen.queryByRole("dialog")).toBeNull();
      return {
        placement: "after-hero",
        placementLabel: "Efter Hero",
        anchorSectionLabel: "Hero",
      };
    });

    render(
      <PreviewPanelAddPanel
        onInsertShadcnItem={onInsertShadcnItem}
        onPickPlacement={onPickPlacement}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Bläddra/ }));
    fireEvent.click(screen.getByRole("button", { name: /Öppna galleri/i }));
    await waitFor(() => screen.getByText("Login 01"));
    fireEvent.click(screen.getByText("Login 01"));
    fireEvent.click(screen.getByRole("button", { name: /Lägg till i sajten/i }));

    await waitFor(() => expect(onPickPlacement).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onInsertShadcnItem).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "login-01",
          registry: "@shadcn",
          origin: "browse",
          placement: "after-hero",
          placementLabel: "Efter Hero",
          anchorSectionLabel: "Hero",
        }),
      ),
    );
  });
});
