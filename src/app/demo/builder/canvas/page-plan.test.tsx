import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { inspectInit, type InitPlan } from "./inspect-init";
import { PagePlan, type PageSketch } from "./page-plan";

let plan: InitPlan;

beforeAll(async () => {
  plan = await inspectInit({
    prompt: "Skapa en ateljésajt med en kontaktsida.",
    scaffoldId: "landing-page",
    brief: {
      pages: [
        {
          path: "/",
          name: "Start",
          purpose: "Berätta om arbetet.",
          sections: [{ type: "hero", heading: "Välkommen", bullets: ["Ateljéns hantverk"] }],
        },
        {
          path: "/kontakt",
          name: "Kontakt",
          purpose: "Visa kontaktvägar.",
          sections: [{ type: "contact", heading: "Skriv till oss", bullets: ["Kontaktuppgifter"] }],
        },
      ],
    },
  });
});

function SketchFixture({ plan }: { plan: InitPlan }) {
  const [sketch, setSketch] = useState<PageSketch>({});
  return (
    <PagePlan
      plan={plan}
      sketch={sketch}
      onSketch={(key, changes) =>
        setSketch((current) => ({ ...current, [key]: { ...current[key], ...changes } }))
      }
    />
  );
}

describe("page plan section sketch", () => {
  it("highlights a valid drop and moves the selected media across the heading", () => {
    render(<SketchFixture plan={plan} />);
    const figure = screen.getByRole("figure", { name: "Sektionsskiss för Välkommen" });
    const section = within(figure);
    const options = within(section.getByRole("group", { name: "Föreslagna medier" }));
    const before = section.getByRole("group", { name: "Före rubrik" });
    const after = section.getByRole("group", { name: "Efter rubrik" });
    const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };

    fireEvent.dragStart(options.getByText("Video"), { dataTransfer });
    expect(dataTransfer.setData).toHaveBeenCalledWith("text/plain", "Video");
    fireEvent.dragOver(before, { dataTransfer });
    expect(before.dataset.dragTarget).toBe("true");
    fireEvent.drop(before, { dataTransfer });
    expect(before?.textContent).toContain("Video");
    expect(before.dataset.dragTarget).toBe("false");
    expect(section.getByRole("status")?.textContent).toContain("Video före rubrik");

    fireEvent.dragStart(within(before).getByText("Video"), { dataTransfer });
    fireEvent.dragOver(after, { dataTransfer });
    fireEvent.drop(after, { dataTransfer });
    expect(before?.textContent).toContain("Släpp före rubrik");
    expect(after?.textContent).toContain("Video");
    const select = within(figure.parentElement!).getByRole("combobox", {
      name: "Medieplacering",
    }) as HTMLSelectElement;
    expect(select.value).toBe("Video efter rubrik");
  });

  it("supports native placement controls and shows whether each file exists in the scaffold", () => {
    render(<SketchFixture plan={plan} />);
    const figure = screen.getByRole("figure", { name: "Sektionsskiss för Välkommen" });
    const section = within(figure);
    const select = within(figure.parentElement!).getByRole("combobox", { name: "Medieplacering" });

    fireEvent.change(select, { target: { value: "Bild efter rubrik" } });
    expect(section.getByRole("group", { name: "Efter rubrik" })?.textContent).toContain("Bild");
    expect(section.getByRole("status")?.textContent).toContain("Bild efter rubrik");
    fireEvent.change(select, { target: { value: "Ingen media" } });
    expect(section.getByRole("group", { name: "Efter rubrik" })?.textContent).toContain(
      "Släpp efter rubrik",
    );
    expect(section.getByRole("status")?.textContent).toContain("Ingen media");

    expect(screen.getByText("Sidfil i scaffolden").nextElementSibling?.textContent).toContain(
      "app/page.tsx",
    );
    expect(screen.getByText("Förslag på ny sidfil").nextElementSibling?.textContent).toContain(
      "app/kontakt/page.tsx",
    );
    expect(JSON.parse(JSON.stringify(plan)).routeFiles).toMatchObject({
      "/": { source: "scaffold", path: "app/page.tsx" },
      "/kontakt": { source: "suggested", path: "app/kontakt/page.tsx" },
    });
  });
});
