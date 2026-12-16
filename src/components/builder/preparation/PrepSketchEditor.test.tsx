import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { emptyPreparationBasis } from "@/lib/builder/preparation/use-preparation";
import { suggestSectionBlocks } from "@/lib/builder/preparation/sketch-sections";
import { PrepSketchEditor } from "./PrepSketchEditor";

it("edits a real local block, keeps the effect through undo/redo and never calls admin", async () => {
  const update = vi.fn();
  const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network"));
  function Project() {
    const [sketch, setSketch] = useState(() => suggestSectionBlocks(buildSketch([
      { op: "add_part", kind: "section", title: "Kontor i Vasastan" },
      { op: "add_part", kind: "section", title: "Rum", note: "Rum 18 · 10 kvm; Rum 8 · 25 kvm. Inga priser." },
      { op: "add_part", kind: "section", title: "Bildgalleri" },
    ])));
    const sourcePhotos = [{ id: 1, sourceKey: "a".repeat(64), url: "https://example.org/1.jpg", hero: true as const }];
    return <PrepSketchEditor basis={{ ...emptyPreparationBasis(), sketch, sourcePhotos }} sketch={sketch} locked={false}
      onChange={(value) => { setSketch(value); update(value); }} />;
  }
  try {
    const { container } = render(<Project />);
    expect(screen.getByText("25 kvm")).toBeTruthy();
    expect(screen.getByText(/Inga priser/).closest("details")).toBeTruthy();
    expect(container.querySelector('[data-sajtmaskin-registry-section="@sajtmaskin/saas-hero"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Redigera Kontor i Vasastan" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("img", { name: "Vald huvudbild" }).style.backgroundImage).toContain("1.jpg");
    fireEvent.change(dialog.getByLabelText("Namn"), { target: { value: "Lediga kontor" } });
    fireEvent.change(dialog.getByLabelText("Lägg till effekt"), { target: { value: "scroll-reveal" } });
    fireEvent.click(dialog.getByRole("button", { name: "Spara ändringar" }));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].parts[0]).toMatchObject({ title: "Lediga kontor",
      effects: [{ id: "scroll-reveal", enabled: true }] });
    fireEvent.click(screen.getByRole("button", { name: "Sidor, sektioner och effekter" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Ångra:/ }));
    expect(update.mock.calls[1][0].parts[0].title).toBe("Kontor i Vasastan");
    fireEvent.click(screen.getByRole("button", { name: /^Gör om:/ }));
    expect(update.mock.calls[2][0]).toEqual(update.mock.calls[0][0]);
    expect(request.mock.calls.some(([url]) => String(url).includes("/admin/"))).toBe(false);
  } finally {
    request.mockRestore();
  }
});
