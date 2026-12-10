import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { toAIElementsFormat } from "@/lib/builder/message-adapter";
import type { UiMessagePart } from "@/lib/builder/types";
import type { ToolPart } from "./tooling/types";
import { DOSSIERS_PANEL_OPEN_EVENT } from "@/lib/builder/project-env-events";
import { CAPABILITIES_NOT_ADDED_NOTE } from "@/lib/gen/stream/turn-summary";
import { GenerationSurface } from "./GenerationSurface";
import {
  hasGenerationWarnings,
  hasPendingVerification,
  hasQueuedAutoFix,
  hasRepairAwaitingAccept,
  isGenerationReviewPart,
} from "./generation-surface-state";

vi.mock("streamdown", () => ({
  Streamdown: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

const code = '```tsx file="app/page.tsx"\nconst CODE_BODY = 1;\n```';
// Admin view: reasoning, work log and raw text. The customer view has its own test.
const base = {
  content: "",
  isStreaming: true,
  isActive: true,
  items: [],
  toolParts: [],
  showInternalDetails: true,
};

function toolPart(part: UiMessagePart): ToolPart {
  return toAIElementsFormat({
    id: "assistant",
    role: "assistant",
    content: "",
    uiParts: [part],
  }).parts.find((entry): entry is ToolPart => entry.type === "tool")!;
}

describe("GenerationSurface — status medan filerna strömmar (V-13)", () => {
  it("säger inte att den väntar på första förslaget när filerna redan kommer", () => {
    render(
      <GenerationSurface
        {...base}
        showInternalDetails={false}
        content={'```tsx file="app/page.tsx"\nconst A = 1;\n```\n```tsx file="app/om/page.tsx"\nconst B'}
        activeLabel="Väntar på det första förslaget…"
      />,
    );
    expect(screen.queryByText("Väntar på det första förslaget…")).toBeNull();
    expect(screen.getByText("Skapar sidor och komponenter…")).toBeTruthy();
  });

  it("visar väntefasen så länge ingen fil har kommit", () => {
    render(
      <GenerationSurface
        {...base}
        showInternalDetails={false}
        content=""
        activeLabel="Väntar på det första förslaget…"
      />,
    );
    expect(screen.getByText("Väntar på det första förslaget…")).toBeTruthy();
  });
});

describe("GenerationSurface — kvittots tekniska detaljer", () => {
  const receipt =
    "Klart — jag har sparat en ny version av sajten. Jag ändrade startsidan.\n\n" +
    "Tekniska detaljer: Ändrade filer: page.tsx. Jag rättade ett småfel i koden automatiskt.";

  it("visar svaret men fäller ihop filnamn och rättningar i detaljerna", () => {
    render(
      <GenerationSurface
        {...base}
        showInternalDetails={false}
        content={`${code}\n\n${receipt}\n`}
        isStreaming={false}
        isActive={false}
      />,
    );
    expect(screen.getByText(/Jag ändrade startsidan\./)).toBeTruthy();
    expect(screen.queryByText(/Ändrade filer: page\.tsx/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Visa detaljer" }));
    const details = screen.getByRole("region", { name: "Tekniska detaljer" });
    expect(within(details).getByText(/Ändrade filer: page\.tsx\. Jag rättade ett småfel/)).toBeTruthy();
  });

  it("öppnar byggloggen för det visade svaret och behåller kvittot och kontrollresultatet", () => {
    const openLog = vi.fn();
    render(<GenerationSurface {...base} content={code + "\nKlart, startsidan är uppdaterad."}
      items={[{ label: "Startar typkontroll" }]} onOpenBuildLog={openLog}
      isStreaming={false} isActive={false} reviews={<span>Tester godkända</span>} />);
    fireEvent.click(screen.getByRole("button", { name: "Visa detaljer" }));
    expect(screen.queryByRole("region", { name: "Arbetslogg" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Genererade filer" })).toBeNull();
    expect(screen.getByText("Tester godkända")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Visa bygglogg" }));
    expect(openLog).toHaveBeenCalledOnce();
  });

  it("visar äldre kvitton utan prefix som förut", () => {
    render(
      <GenerationSurface
        {...base}
        showInternalDetails={false}
        content={`${code}\n\nKlart — jag har uppdaterat sajten. Ändrade page.tsx.\n`}
        isStreaming={false}
        isActive={false}
      />,
    );
    expect(screen.getByText(/Ändrade page\.tsx\./)).toBeTruthy();
  });
});

describe("GenerationSurface — briefens antaganden för kunden (H09)", () => {
  const modelInfo = (deepBriefAssumptions: string[] | null) =>
    toolPart({
      type: "tool:model-info",
      toolCallId: "model-info:assistant",
      state: "output-available",
      output: { steps: ["Körmodell: gpt"], deepBriefAssumptions },
    });

  it("visar antagandena utanför detaljerna för en vanlig kund", () => {
    render(
      <GenerationSurface
        {...base}
        showInternalDetails={false}
        content={code}
        isStreaming={false}
        isActive={false}
        turnKind="initial"
        toolParts={[modelInfo(["Vi lade till en del om vanliga snickarjobb."])]}
      />,
    );
    const card = screen.getByTestId("generation-brief-assumptions");
    expect(within(card).getByText("Så tolkade vi din korta beskrivning")).toBeTruthy();
    expect(within(card).getByText("Vi lade till en del om vanliga snickarjobb.")).toBeTruthy();
    expect(screen.getByText("Visa detaljer")).toBeTruthy();
  });

  it("visar inget kort när turen saknar antaganden", () => {
    render(
      <GenerationSurface
        {...base}
        showInternalDetails={false}
        content={code}
        isStreaming={false}
        isActive={false}
        toolParts={[modelInfo(null)]}
      />,
    );
    expect(screen.queryByTestId("generation-brief-assumptions")).toBeNull();
  });
});

describe("GenerationSurface", () => {
  it("gives customers a short Swedish summary instead of model reasoning and the work log", () => {
    render(
      <GenerationSurface
        {...base}
        showInternalDetails={false}
        content={code}
        reasoning="The model considered a warm palette."
        items={[{ label: "Körmodell: intern" }]}
        isStreaming={false}
        isActive={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Visa detaljer" }));
    expect(screen.getByText(/Sajtmaskin planerade sajtens upplägg\./)).toBeTruthy();
    expect(screen.queryByText("The model considered a warm palette.")).toBeNull();
    // Loggen visar nyckel och värde i var sin cell, så hela raden som en
    // sträng räcker inte som bevis: varken regionen, nyckeln eller värdet finns.
    expect(screen.queryByRole("region", { name: "Arbetslogg" })).toBeNull();
    expect(screen.queryByText("Körmodell")).toBeNull();
    expect(screen.queryByText("intern")).toBeNull();
    expect(screen.queryByText("Körmodell: intern")).toBeNull();
    expect(screen.queryByRole("button", { name: "Visa råtext" })).toBeNull();
    expect(screen.getByText("app/page.tsx")).toBeTruthy();
  });

  it("shows the work log as key/value tables and a timeline, in the log's own order", () => {
    render(
      <GenerationSurface
        {...base}
        showInternalDetails
        content={code}
        items={[
          { label: "Byggprofil: Låg" },
          { label: "Körmodell: gpt-6.1-sol" },
          { label: "Deep Brief (resonemang)", detail: "Hela underlaget" },
          { label: "Startar own-engine-strömmen" },
          { label: "Verifiering: misslyckades", failed: true },
          { label: "Faser: wait 2.0s, reasoning 11s, output 63s" },
        ]}
        isStreaming={false}
        isActive={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Visa detaljer" }));

    const log = screen.getByRole("region", { name: "Arbetslogg" });
    const tables = within(log).getAllByTestId("agent-log-facts");
    expect(tables).toHaveLength(2);
    // Nyckel och värde hör ihop som term och beskrivning.
    const key = within(tables[0]).getByText("Körmodell");
    expect(key.tagName).toBe("DT");
    expect(key.nextElementSibling?.tagName).toBe("DD");
    expect(key.nextElementSibling?.textContent).toBe("gpt-6.1-sol");
    expect(within(tables[1]).getByText("wait 2.0s, reasoning 11s, output 63s")).toBeTruthy();

    // Steg, underlag och fel ligger kvar i tidslinjen, aldrig i en tabell.
    const steps = within(log).getAllByTestId("agent-log-step");
    expect(steps.map((step) => step.textContent)).toEqual([
      expect.stringContaining("Deep Brief (resonemang)"),
      "Startar own-engine-strömmen",
      "Verifiering: misslyckades",
    ]);
    expect(within(steps[0]).getByRole("button", { name: "Visa underlag" })).toBeTruthy();
    expect(within(steps[2]).getByLabelText("Steget misslyckades")).toBeTruthy();
  });

  it("keeps the same card and the user's detail choice through text, files, done and postchecks", () => {
    const { rerender } = render(<GenerationSurface {...base} />);
    const surface = screen.getByTestId("generation-surface");
    expect(screen.getByText("Planerar din sajt…")).toBeTruthy();

    rerender(
      <GenerationSurface
        {...base}
        content="Jag bygger startsidan."
        reasoning="Ett ljust uttryck."
      />,
    );
    expect(screen.getByTestId("generation-surface")).toBe(surface);
    expect(screen.queryByText("Ett ljust uttryck.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Visa detaljer" }));
    expect(screen.getByText("Ett ljust uttryck.")).toBeTruthy();

    rerender(<GenerationSurface {...base} content={code} reasoning="Ett ljust uttryck." />);
    expect(screen.getByTestId("generation-surface")).toBe(surface);
    expect(
      screen.getByRole("button", { name: "Dölj detaljer" }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.getByText("1 fil i svaret")).toBeTruthy();
    expect(screen.queryByText(/CODE_BODY/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Dölj detaljer" }));
    rerender(<GenerationSurface {...base} content={code} isStreaming={false} isActive={false} />);
    rerender(
      <GenerationSurface
        {...base}
        content={code}
        isStreaming={false}
        activeLabel="Kontrollerar förhandsvisningen…"
      />,
    );
    expect(screen.getByTestId("generation-surface")).toBe(surface);
    expect(
      screen.getByRole("button", { name: "Visa detaljer" }).getAttribute("aria-expanded"),
    ).toBe("false");
    expect(surface.getAttribute("data-active")).toBe("true");
    expect(screen.queryByText("Klart")).toBeNull();

    rerender(<GenerationSurface {...base} content={code} isStreaming={false} isActive={false} />);
    expect(surface.getAttribute("data-active")).toBe("false");
    expect(
      screen.getByRole("button", { name: "Visa detaljer" }).getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("keeps review panels and reasoning in one drawer while approvals stay visible", () => {
    render(
      <GenerationSurface
        {...base}
        reasoning="Modellens överväganden."
        reviews={<div>Kontrollpanel</div>}
        actions={<button>Godkänn förslag</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Godkänn förslag" })).toBeTruthy();
    expect(screen.queryByText("Kontrollpanel")).toBeNull();
    expect(screen.queryByText("Modellens överväganden.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Visa detaljer" }));
    const surface = screen.getByTestId("generation-surface");
    expect(within(surface).getByText("Kontrollpanel")).toBeTruthy();
    expect(within(surface).getByText("Modellens överväganden.")).toBeTruthy();
  });

  it("shows a warning outside the closed drawer for an advisory gate", () => {
    const gate = toolPart({
      type: "tool-quality-gate",
      state: "output-available",
      output: {
        passed: true,
        designAdvisory: true,
        checks: [
          { check: "typecheck", passed: false, advisory: true, exitCode: 1, output: "TS2322" },
        ],
      },
    });
    render(
      <GenerationSurface
        {...base}
        content={code}
        isStreaming={false}
        isActive={false}
        toolParts={[gate]}
        reviews={<div>Typvarningen i detalj</div>}
      />,
    );
    expect(screen.getByText("Uppdatering av sajten")).toBeTruthy();
    // Antalet filer står i foten; rubrikraden säger bara vad som behöver ses över.
    expect(screen.getByText("Se kontrollresultatet i detaljerna.")).toBeTruthy();
    expect(screen.getByTestId("generation-surface").getAttribute("data-attention")).toBe("true");
    expect(screen.queryByText("Typvarningen i detalj")).toBeNull();
  });

  it("never reads a pending verify-lane as finished, even with zero warnings", () => {
    const postCheck = toolPart({
      type: "tool:post-check",
      toolCallId: "post-check:ver-1",
      state: "output-available",
      output: {
        summary: {
          files: 1,
          added: 1,
          modified: 0,
          removed: 0,
          warnings: 0,
          provisional: true,
          qualityGatePending: true,
          autoFixQueued: false,
        },
      },
    });
    const done = { ...base, content: code, isStreaming: false, isActive: false };
    const { rerender } = render(<GenerationSurface {...done} toolParts={[postCheck]} />);

    const surface = screen.getByTestId("generation-surface");
    expect(surface.getAttribute("data-verifying")).toBe("true");
    // A running check is not a failure: it must not borrow the amber wording.
    expect(surface.getAttribute("data-attention")).toBe("false");
    expect(screen.getByText("Verifieringen pågår")).toBeTruthy();
    expect(screen.queryByText("Genereringen har avslutats.")).toBeNull();
    expect(screen.queryByText("Kontroller att se över")).toBeNull();

    const verdict = toolPart({
      type: "tool:quality-gate",
      toolCallId: "quality-gate:ver-1",
      state: "output-available",
      output: {
        passed: true,
        checks: [{ check: "typecheck", passed: true, exitCode: 0, output: "" }],
      },
    });
    rerender(<GenerationSurface {...done} toolParts={[postCheck, verdict]} />);
    expect(screen.getByTestId("generation-surface").getAttribute("data-verifying")).toBe("false");
    expect(screen.getByText("Uppdatering av sajten")).toBeTruthy();
    // Klart kort: filantalet en gång (i foten), ingen upprepning i rubrikraden.
    expect(screen.getAllByText(/1 fil i svaret/)).toHaveLength(1);
    expect(screen.queryByText("Genereringen har avslutats.")).toBeNull();
    expect(screen.queryByText("Verifieringen pågår")).toBeNull();
  });

  it("keeps an available repair visible outside the closed drawer until it is handled", () => {
    const available = toolPart({
      type: "tool:quality-gate",
      toolName: "Server repair",
      toolCallId: "server-repair-available:ver-1",
      state: "output-available",
      output: { repaired: true, status: "repair_available", reason: "Byggfel lagat." },
    });
    const done = { ...base, content: code, isStreaming: false, isActive: false };
    const { rerender } = render(
      <GenerationSurface {...done} toolParts={[available]} reviews={<div>Serverreparation</div>} />,
    );

    expect(screen.getByTestId("generation-repair-notice")).toBeTruthy();
    expect(screen.getByText("Fix finns att acceptera i versionspanelen")).toBeTruthy();
    expect(screen.queryByText("Serverreparation")).toBeNull();

    const applied = toolPart({
      type: "tool:quality-gate",
      toolName: "Server repair",
      toolCallId: "server-repair:ver-1",
      state: "output-available",
      output: { repaired: true, status: "completed", newVersionId: "ver-2" },
    });
    rerender(<GenerationSurface {...done} toolParts={[available, applied]} />);
    expect(screen.queryByTestId("generation-repair-notice")).toBeNull();
  });

  it("shows the final prose once and only reveals raw code on request", () => {
    render(
      <GenerationSurface
        {...base}
        content={`Startsidan har fått en ny meny.\n${code}\n${code}`}
        isStreaming={false}
        isActive={false}
      />,
    );
    expect(screen.getAllByText("Startsidan har fått en ny meny.")).toHaveLength(1);
    expect(screen.getByText("1 fil i svaret")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Visa detaljer" }));
    expect(screen.queryByText(/CODE_BODY/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Visa råtext" }));
    expect(screen.getByText(/CODE_BODY/)).toBeTruthy();
  });

  it("uses a follow-up title for later code turns, not the original-generation label", () => {
    render(
      <GenerationSurface
        {...base}
        content={code}
        isStreaming={false}
        isActive={false}
        turnKind="followup"
      />,
    );
    expect(screen.getByText("Uppdatering av sajten")).toBeTruthy();
    expect(screen.queryByText("Första versionen")).toBeNull();
    expect(screen.getByTestId("generation-surface").getAttribute("data-turn-kind")).toBe(
      "followup",
    );
  });

  it("stops activity while a user answer is required", () => {
    render(<GenerationSurface {...base} awaitingReply />);
    expect(screen.getByText("Ditt svar behövs")).toBeTruthy();
    expect(screen.getByTestId("generation-surface").getAttribute("data-active")).toBe("false");
  });

  it("does not ask for attention just because an auto-fix was queued", () => {
    const queued = toolPart({
      type: "tool-post-check",
      state: "output-available",
      output: {
        summary: {
          files: 5,
          warnings: 0,
          provisional: true,
          qualityGatePending: false,
          autoFixQueued: true,
        },
      },
    });
    const fiveFiles = [
      '```tsx file="app/page.tsx"\nexport default function Page() { return null; }\n```',
      '```tsx file="app/layout.tsx"\nexport default function Layout() { return null; }\n```',
      '```css file="app/a.css"\nbody {}\n```',
      '```css file="app/b.css"\nbody {}\n```',
      '```css file="app/c.css"\nbody {}\n```',
    ].join("\n");
    render(
      <GenerationSurface
        {...base}
        content={fiveFiles}
        isStreaming={false}
        isActive={false}
        turnKind="initial"
        toolParts={[queued]}
      />,
    );
    const surface = screen.getByTestId("generation-surface");
    expect(surface.getAttribute("data-attention")).toBe("false");
    expect(surface.getAttribute("data-repair-queued")).toBe("true");
    expect(screen.getByText("Första versionen")).toBeTruthy();
    expect(
      screen.getByText("En automatisk reparation startade."),
    ).toBeTruthy();
    expect(screen.getByText("5 filer i svaret")).toBeTruthy();
    expect(screen.queryByText("Kontroller att se över")).toBeNull();
  });

  it("names the repaired file and still flags a leftover control finding", () => {
    const advisory = toolPart({
      type: "tool-quality-gate",
      state: "output-available",
      output: {
        passed: true,
        designAdvisory: true,
        checks: [
          { check: "typecheck", passed: false, advisory: true, exitCode: 1, output: "TS2322" },
        ],
      },
    });
    const cause = toolPart({
      type: "tool-prompt-strategy",
      state: "output-available",
      output: {
        steps: [
          "Källa: Auto-repair (server-driven)",
          "Orsak: Auto-repair efter typecheck/quality-gate",
        ],
      },
    });
    render(
      <GenerationSurface
        {...base}
        content={'```css file="app/globals.css"\n:root { color: black; }\n```'}
        isStreaming={false}
        isActive={false}
        turnKind="repair"
        toolParts={[cause, advisory]}
        reviews={<div>Kvarvarande typvarning</div>}
      />,
    );
    const surface = screen.getByTestId("generation-surface");
    expect(surface.getAttribute("data-turn-kind")).toBe("repair");
    expect(surface.getAttribute("data-attention")).toBe("true");
    expect(screen.getByText("Automatisk reparation")).toBeTruthy();
    expect(
      screen.getByText(
        "1 fil ändrad: app/globals.css. Orsak: Auto-repair efter typecheck/quality-gate. Se kontrollresultatet i detaljerna.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("1 fil ändrad")).toBeTruthy();
    expect(screen.queryByText("Kvarvarande typvarning")).toBeNull();
  });
});

describe("generation review presentation", () => {
  it("accepts both event spellings without hiding a requested approval", () => {
    for (const type of [
      "tool-quality-gate",
      "tool:quality-gate",
      "tool-post-check",
      "tool:live-review",
    ]) {
      expect(isGenerationReviewPart(toolPart({ type, state: "output-available" }))).toBe(true);
      expect(isGenerationReviewPart(toolPart({ type, state: "approval-requested" }))).toBe(false);
    }
    expect(
      isGenerationReviewPart(
        toolPart({ type: "tool:integration-suggestion", state: "input-available" }),
      ),
    ).toBe(false);
  });

  it("preserves failures and postcheck warnings without treating skipped checks as failures", () => {
    expect(
      hasGenerationWarnings([toolPart({ type: "tool:engine-preview", state: "output-error" })]),
    ).toBe(true);
    expect(
      hasGenerationWarnings([
        toolPart({
          type: "tool-post-check",
          state: "output-available",
          output: { warnings: ["Bild saknas"] },
        }),
      ]),
    ).toBe(true);
    expect(
      hasGenerationWarnings([
        toolPart({
          type: "tool-quality-gate",
          state: "output-available",
          output: { passed: false, skipped: true, checks: [] },
        }),
      ]),
    ).toBe(false);
    expect(
      hasGenerationWarnings([toolPart({ type: "tool-quality-gate", state: "input-streaming" })]),
    ).toBe(false);
  });

  it("treats a terminally provisional post-check as a warning, not as pending", () => {
    const terminal = [
      toolPart({
        type: "tool-post-check",
        state: "output-available",
        output: {
          summary: {
            files: 1,
            warnings: 0,
            provisional: true,
            qualityGatePending: false,
            autoFixQueued: false,
          },
        },
      }),
    ];
    expect(hasGenerationWarnings(terminal)).toBe(true);
    expect(hasPendingVerification(terminal)).toBe(false);
  });

  it("keeps a server-owned gate pending — the ReleaseGate has not answered yet", () => {
    const serverOwned = [
      toolPart({
        type: "tool-post-check",
        toolCallId: "post-check:ver-9",
        state: "output-available",
        output: { summary: { files: 1, warnings: 0, qualityGatePending: true } },
      }),
      toolPart({
        type: "tool-quality-gate",
        toolCallId: "quality-gate:ver-9",
        state: "output-available",
        output: { skipped: true, serverOwned: true, reason: "ReleaseGate körs av servern." },
      }),
    ];
    expect(hasPendingVerification(serverOwned)).toBe(true);
    expect(hasGenerationWarnings(serverOwned)).toBe(false);
  });

  it("treats a queued auto-fix as status, not as a leftover warning", () => {
    const queuedOnly = [
      toolPart({
        type: "tool-post-check",
        state: "output-available",
        output: {
          summary: {
            files: 5,
            warnings: 0,
            provisional: true,
            qualityGatePending: false,
            autoFixQueued: true,
          },
        },
      }),
    ];
    expect(hasQueuedAutoFix(queuedOnly)).toBe(true);
    expect(hasGenerationWarnings(queuedOnly)).toBe(false);
  });

  it("does not let the server-repair card close the pending window", () => {
    const repairDuringVerify = [
      toolPart({
        type: "tool-post-check",
        toolCallId: "post-check:ver-7",
        state: "output-available",
        output: { summary: { files: 1, warnings: 0, qualityGatePending: true } },
      }),
      toolPart({
        type: "tool-quality-gate",
        toolName: "Server repair",
        toolCallId: "server-repair-available:ver-7",
        state: "output-available",
        output: { repaired: true, status: "repair_available" },
      }),
    ];
    expect(hasPendingVerification(repairDuringVerify)).toBe(true);
    expect(hasRepairAwaitingAccept(repairDuringVerify)).toBe(true);
  });
});

// Plan 2026-12-08 §5.6, D2: the receipt's note gets one button that opens Byggblock.
describe("GenerationSurface — inga nya funktioner (D2)", () => {
  const done = { ...base, isStreaming: false, isActive: false, showInternalDetails: false };

  it.each(Object.entries(CAPABILITIES_NOT_ADDED_NOTE))("visar en «Välj block» som öppnar Byggblock (%s)", (_turn, note) => {
    const opened = vi.fn();
    window.addEventListener(DOSSIERS_PANEL_OPEN_EVENT, opened);
    render(<GenerationSurface {...done} content={`${code}\n\nKlart — jag har sparat en ny version av sajten. ${note}\n`} />);
    expect(screen.getByText(new RegExp(note.slice(0, 30)))).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Välj block" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(opened).toHaveBeenCalledOnce();
    window.removeEventListener(DOSSIERS_PANEL_OPEN_EVENT, opened);
  });

  it("visar ingen knapp utan kortet, och inte medan svaret strömmar", () => {
    const { unmount } = render(<GenerationSurface {...done} content={`${code}\n\nKlart — jag har sparat en ny version av sajten.\n`} />);
    expect(screen.queryByRole("button", { name: "Välj block" })).toBeNull();
    unmount();
    render(<GenerationSurface {...done} isStreaming content={`${code}\n\n${CAPABILITIES_NOT_ADDED_NOTE.followUp}\n`} />);
    expect(screen.queryByRole("button", { name: "Välj block" })).toBeNull();
  });
});
