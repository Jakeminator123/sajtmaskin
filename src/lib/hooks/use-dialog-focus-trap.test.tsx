import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";

function Modal({ isOpen, autoFocusField = false }: { isOpen: boolean; autoFocusField?: boolean }) {
  const { ref: dialogRef, onKeyDown: onDialogKeyDown } = useDialogFocusTrap<HTMLDivElement>(isOpen);
  if (!isOpen) return null;
  return (
    <div ref={dialogRef} onKeyDown={onDialogKeyDown} role="dialog" aria-modal="true">
      <button type="button">Stäng</button>
      <input aria-label="Företag" autoFocus={autoFocusField} />
      <button type="button">Nästa</button>
    </div>
  );
}

describe("useDialogFocusTrap (F-28)", () => {
  it("flyttar in fokus, cirklar Tab och lämnar tillbaka fokus", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();

    const view = render(<Modal isOpen />);
    const dialog = screen.getByRole("dialog");
    const first = screen.getByRole("button", { name: "Stäng" });
    const last = screen.getByRole("button", { name: "Nästa" });

    expect(document.activeElement).toBe(first);
    last.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    view.rerender(<Modal isOpen={false} />);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("tar inte fokus från ett fält med autoFocus i modalen", () => {
    render(<Modal isOpen autoFocusField />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Företag" }));
  });
});
