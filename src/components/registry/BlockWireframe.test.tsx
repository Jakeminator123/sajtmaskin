import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BlockWireframe, WIREFRAME_KINDS, wireframeKindFor } from "./BlockWireframe";

describe("wireframeKindFor", () => {
  it.each([
    [{ name: "pricing-section" }, "pricing"],
    [{ title: "Prislista" }, "pricing"],
    [{ title: "Våra priser" }, "pricing"],
    [{ name: "faq-accordion" }, "faq"],
    [{ title: "Vanliga frågor" }, "faq"],
    [{ title: "Kundomdömen" }, "testimonials"],
    [{ name: "testimonial7" }, "testimonials"],
    [{ title: "Kontakta oss" }, "contact"],
    [{ title: "Kontaktformulär" }, "contact"],
    [{ title: "Bildgalleri" }, "gallery"],
    [{ name: "gallery4" }, "gallery"],
    [{ title: "Restaurangmeny med flikar" }, "menu"],
    [{ name: "restaurant-menu-tabs" }, "menu"],
    [{ title: "Lunchmeny" }, "menu"],
    [{ name: "navbar1" }, "navigation"],
    [{ title: "Navigering" }, "navigation"],
    [{ title: "Footer menu" }, "footer"],
    [{ title: "Sidfot" }, "footer"],
    [{ name: "hero12" }, "hero"],
    [{ name: "@sajtmaskin/saas-hero" }, "hero"],
    [{ name: "cta10" }, "cta"],
    [{ title: "Våra tjänster" }, "features"],
    [{ title: "Nyckeltal" }, "stats"],
    [{ title: "Möt teamet" }, "team"],
    [{ name: "logos3" }, "logos"],
    [{ title: "Senaste nyheterna" }, "blog"],
    [{ name: "signupForm" }, "form"],
    [{ name: "chart-bar-default", category: "charts", section: "Annat" }, "chart"],
    [{ title: "Stapeldiagram över försäljningen" }, "chart"],
    [{ title: "En graf med tre staplar" }, "chart"],
    [{ name: "dashboard-01", title: "Dashboard" }, "generic"],
    [{}, "generic"],
  ] as const)("%o → %s", (hints, kind) => {
    expect(wireframeKindFor(hints)).toBe(kind);
  });

  it("matchar på hela ord, inte inuti andra ord", () => {
    expect(wireframeKindFor({ title: "Steam och kanava" })).toBe("generic");
    expect(wireframeKindFor({ title: "Heroisk insats" })).toBe("generic");
  });

  it("låter den starkaste ledtråden vinna (section före title)", () => {
    expect(wireframeKindFor({ section: "faq", title: "Prislista" })).toBe("faq");
    expect(wireframeKindFor({ category: "Footer", name: "hero1" })).toBe("footer");
    expect(wireframeKindFor({ category: "Övrigt", name: "pricing3" })).toBe("pricing");
  });
});

describe("BlockWireframe", () => {
  it.each(WIREFRAME_KINDS)("ritar %s med svensk etikett", (kind) => {
    const { unmount } = render(<BlockWireframe kind={kind} size="card" />);
    const figure = screen.getByRole("img");
    expect(figure.getAttribute("data-wireframe-kind")).toBe(kind);
    expect(figure.getAttribute("aria-label")).toMatch(/^Schematisk förhandsvisning: /u);
    expect(figure.childElementCount).toBeGreaterThan(0);
    unmount();
  });

  it("kan vara dekorativ utan img-roll", () => {
    const { container } = render(<BlockWireframe kind="hero" decorative />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });
});
