import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LibrarySketch, SketchOp } from "@/lib/alina-library/sketch/model";
import { applySketchOps } from "@/lib/alina-library/sketch/operations";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import type { CachedItemLoader } from "./library-api";
import { PartOverlay, type PartOverlayProps } from "./PartOverlay";
import type { ApplyResult } from "./use-library-lab";
import { ItemLoaderContext } from "./use-item-source";

const loader: CachedItemLoader = {
  load: () => new Promise(() => {}),
  peek: () => undefined,
};

function overlay(sketch: LibrarySketch, apply: PartOverlayProps["apply"]) {
  return (
    <ItemLoaderContext.Provider value={loader}>
      <PartOverlay
        subject={{ kind: "part", partId: "p1" }}
        sketch={sketch}
        locked={false}
        activeRoute="/"
        apply={apply}
        opError={null}
        onJump={() => {}}
        onClose={() => {}}
        onAdded={() => {}}
      />
    </ItemLoaderContext.Provider>
  );
}

describe("PartOverlay", () => {
  it("saves against the part as it was when the overlay opened, so what Alina changed meanwhile is not written back", () => {
    // A section without a library item, so the overlay draws no preview frame.
    const opened = buildSketch([
      { op: "add_part", kind: "section", title: "Hero", effects: [{ id: "marquee", origin: "added" }] },
    ]);
    const apply = vi.fn<PartOverlayProps["apply"]>(
      (): ApplyResult => ({ ok: true, sketch: opened, addedId: null }),
    );
    const view = render(overlay(opened, apply));
    expect((screen.getByLabelText("Namn") as HTMLInputElement).value).toBe("Hero");

    // While the overlay stands open, Alina renames the part and switches its effect off.
    const later = applySketchOps(
      opened,
      [
        { op: "update_part", id: "p1", title: "Välkommen" },
        { op: "set_effect", partId: "p1", effect: "marquee", enabled: false },
      ],
      "alina",
    );
    expect(later.failed).toBeNull();
    view.rerender(overlay(later.sketch, apply));

    fireEvent.change(screen.getByLabelText("Anteckning"), { target: { value: "Lugn ton" } });
    fireEvent.click(screen.getByRole("button", { name: "Spara ändringar" }));

    expect(apply).toHaveBeenCalledTimes(1);
    const [ops, target] = apply.mock.calls[0] as [SketchOp[], string];
    expect(target).toBe("overlay");
    // Only the note: the old title and the effect switch are not sent back over Alina's changes.
    expect(ops).toEqual([{ op: "update_part", id: "p1", note: "Lugn ton" }]);
  });
});
