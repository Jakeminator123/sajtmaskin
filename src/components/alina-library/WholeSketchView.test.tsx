import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BASE_OPS, buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import type { CachedItemLoader } from "./library-api";
import { ItemLoaderContext } from "./use-item-source";
import { WholeSketchView } from "./WholeSketchView";

// The dialog keeps its content on screen whatever `open` says, like a dialog
// that is still playing its closing animation when it is opened again.
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));

// Every frame is in view at once.
vi.mock("react-intersection-observer", () => ({
  useInView: () => ({ ref: () => {}, inView: true }),
}));

const WAITING = "Väntar på sin tur …";

// Sources never arrive: a frame that got its turn shows a skeleton, one that did not says it waits.
const loader: CachedItemLoader = {
  load: () => new Promise(() => {}),
  peek: () => undefined,
};

// Start page: Hero (p1, a library item) holding Logotyper (p2, a library item), and Meny (p3, none).
const sketch = buildSketch(BASE_OPS);

function view(open: boolean) {
  return (
    <ItemLoaderContext.Provider value={loader}>
      <WholeSketchView open={open} onOpenChange={() => {}} sketch={sketch} route="/" onRoute={() => {}} />
    </ItemLoaderContext.Provider>
  );
}

describe("WholeSketchView", () => {
  it("gives every frame a new turn when «Visa hela skissen» is opened again before the dialog has closed", () => {
    const screenView = render(view(true));
    expect(screen.queryByText(WAITING)).toBeNull();

    // Closing empties the line; the frames still on screen now wait.
    screenView.rerender(view(false));
    expect(screen.getAllByText(WAITING)).toHaveLength(2);

    // Opened again: each opening gets its own frames, so they ask for their turn anew instead of waiting for ever.
    screenView.rerender(view(true));
    expect(screen.queryByText(WAITING)).toBeNull();
  });
});
