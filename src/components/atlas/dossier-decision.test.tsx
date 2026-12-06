import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DossierDecision } from "./dossier-decision";

const items = [
  { id: "gallery-lightbox", label: "Bildgalleri", capability: "gallery-lightbox" },
  { id: "resend-contact-form", label: "Kontakt med Resend", capability: "contact-form" },
  { id: "supabase-auth", label: "Inloggning med Supabase", capability: "auth" },
  { id: "clerk-auth", label: "Inloggning med Clerk", capability: "auth" },
  { id: "local-site-search", label: "Sök på sajten", capability: "site-search" },
];

describe("DossierDecision", () => {
  it("visar varje begäran med det utfall F2 returnerade även när en annan leverantör valdes", () => {
    render(
      <DossierDecision
        items={items}
        dossiers={{
          available: true,
          requestedIds: items.map(({ id }) => id),
          selected: [{ id: "gallery-lightbox" }],
          deferred: ["contact-form", "auth"],
          deferredIds: ["supabase-auth"],
        }}
      />,
    );
    const rows = within(
      screen.getByRole("region", { name: "Utfall för begärda byggblock" }),
    ).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("small")?.textContent)).toEqual([
      "Valt i designsteget F2.",
      "Förmågan contact-form följer med till F3 utan fast dossier-id.",
      "F2 lämnar vidare dossier-id supabase-auth till F3.",
      "Utanför urvalet. F2 lämnar vidare Inloggning med Supabase (supabase-auth).",
      "Utanför urvalet i denna provplan.",
    ]);
  });

  it("visar tillkommande förmågor och F3-förslaget för en tom version", () => {
    const dossiers = {
      available: true,
      requestedIds: ["supabase-auth"],
      selected: [],
      deferred: ["auth", "database"],
      deferredIds: ["supabase-auth"],
      pendingForEmptyVersion: [
        {
          id: "postgres-drizzle",
          label: "Databas",
          capability: "database",
          providers: ["postgres"],
        },
      ],
    };
    render(<DossierDecision items={items} dossiers={dossiers} />);
    expect(screen.getByText(/också upp database från det samlade byggunderlaget/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: /dossierförslag för en tom version/ })).toBeTruthy();
    expect(screen.getByText("postgres-drizzle")).toBeTruthy();
  });

  it("skiljer otillgängligt urval från en begäran som fallit bort", () => {
    const dossiers = {
      available: false,
      requestedIds: ["supabase-auth"],
      selected: [],
      deferred: [],
    };
    render(<DossierDecision items={items} dossiers={dossiers} />);
    expect(screen.getByText("Urvalet är otillgängligt i denna provplan.")).toBeTruthy();
  });
});
