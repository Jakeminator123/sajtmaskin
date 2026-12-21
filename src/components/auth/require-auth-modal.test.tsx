import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
const authModalProps = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("./auth-modal", () => ({
  AuthModal: (props: Record<string, unknown>) => {
    authModalProps(props);
    return null;
  },
}));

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

  it("takes the builder path along to the buy page as the way back", () => {
    render(
      <RequireAuthModal
        isOpen
        onClose={vi.fn()}
        reason="credits"
        returnTo="/builder?chatId=chat_1&project=p1"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Köp credits" }));

    expect(push).toHaveBeenCalledWith(
      "/buy-credits?returnTo=%2Fbuilder%3FchatId%3Dchat_1%26project%3Dp1",
    );
  });

  it("drops a way back that does not lead to the builder", () => {
    render(
      <RequireAuthModal isOpen onClose={vi.fn()} reason="credits" returnTo="//evil.example/builder" />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Köp credits" }));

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
    expect(authModalProps.mock.lastCall?.[0]).toMatchObject({ campaignProject: false });
  });

  // F-28: aria-modal utan fokusfälla lät Tab gå vidare till sidan bakom.
  it("flyttar in fokus, håller Tab i rutan och lämnar tillbaka fokus när den stängs", () => {
    const opener = document.createElement("button");
    opener.textContent = "Öppna";
    document.body.appendChild(opener);
    opener.focus();

    const view = render(<RequireAuthModal isOpen onClose={vi.fn()} reason="credits" />);
    const dialog = screen.getByRole("dialog");
    const close = screen.getByRole("button", { name: "Stäng inloggningskrav" });
    const cancel = screen.getByRole("button", { name: "Avbryt" });

    expect(document.activeElement).toBe(close);
    cancel.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cancel);

    view.rerender(<RequireAuthModal isOpen={false} onClose={vi.fn()} reason="credits" />);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  // H25: i ett kampanjprojekt gäller inbjudans egna steg, inte kontots tre
  // gratisversioner. Rutan är densamma som före H25, och registreringen efter
  // den får veta att den hör till ett kampanjprojekt.
  it("does not promise the account's three free versions on a campaign invitation", () => {
    render(<RequireAuthModal isOpen onClose={vi.fn()} reason="kostnadsfri" />);

    expect(
      screen.getByText(
        "Efter frågorna behövs ett konto. Första bygget och en ändringsrunda ingår i inbjudan.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Första bygget och en ändringsrunda ingår")).toBeTruthy();
    expect(screen.queryAllByText(/tre/i).map((node) => node.textContent)).toEqual([]);
    expect(authModalProps.mock.lastCall?.[0]).toMatchObject({ campaignProject: true });
  });
});
