import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("./auth-modal", () => ({ AuthModal: () => null }));

import { RequireAuthModal } from "./require-auth-modal";

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("RequireAuthModal", () => {
  // H25 D3: byggarens 402 öppnar den här vägen till köpsidan.
  it("sends a customer without credits to the buy-credits page", () => {
    const onClose = vi.fn();
    render(<RequireAuthModal isOpen onClose={onClose} reason="credits" />);

    expect(screen.getByRole("dialog", { name: "Du behöver fler credits" })).toBeTruthy();
    expect(screen.queryByText(/gratis/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Köp credits" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/buy-credits");
  });

  it("lets the customer close the buy path and keep building later", () => {
    const onClose = vi.fn();
    render(<RequireAuthModal isOpen onClose={onClose} reason="credits" />);

    fireEvent.click(screen.getByRole("button", { name: "Avbryt" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  // H25 D4: inloggningskravet lovar tre gratis versioner, ett bygge och två
  // ändringar, upp till Hög.
  it.each(["generation", "refine"] as const)("promises three free versions on %s", (reason) => {
    render(<RequireAuthModal isOpen onClose={vi.fn()} reason={reason} />);

    expect(screen.getByText(/tre första färdiga versioner gratis/)).toBeTruthy();
    expect(screen.getByText(/ett bygge och två ändringar, upp till nivån Hög/)).toBeTruthy();
    expect(screen.getByText("Tre första versionerna gratis")).toBeTruthy();
    expect(screen.queryByText(/första generering/i)).toBeNull();
  });
});
