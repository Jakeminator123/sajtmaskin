import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetInitBuildChoices } from "@/lib/builder/init-build-choices";

// Controllable stand-in for the URL params the component reads via
// `useSearchParams` (template entries suppress the onboarding welcome).
const searchParamsMock = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParamsMock.current,
}));

import { PreviewPanelEmptyState } from "./PreviewPanelEmptyState";
import { beginF3Finalize, resetF3FinalizeActivity } from "@/lib/builder/repair-blocked";
import {
  clearFirstBuildFromWelcome,
  consumeFirstBuildFromWelcome,
  noteFirstBuildFromWelcome,
  publishWelcomeComposer,
} from "@/lib/builder/welcome-composer-bridge";

const FIX_LABEL = "Försök reparera preview";
const WELCOME_TITLE = "Vad vill du bygga?";

function renderEmptyState(
  props: Partial<React.ComponentProps<typeof PreviewPanelEmptyState>> = {},
) {
  return render(
    <PreviewPanelEmptyState
      // `undefined` → default; explicit `null` must pass through (empty start).
      chatId={props.chatId === undefined ? "chat_1" : props.chatId}
      versionId={props.versionId === undefined ? "ver_1" : props.versionId}
      externalLoading={props.externalLoading ?? false}
      awaitingInput={props.awaitingInput ?? false}
      awaitingInputOptions={props.awaitingInputOptions ?? []}
      previewPending={props.previewPending ?? false}
      onFixPreview={props.onFixPreview ?? vi.fn()}
      isGenerating={props.isGenerating ?? false}
      templateInitError={props.templateInitError ?? null}
      onRetryTemplateInit={props.onRetryTemplateInit ?? null}
      hasPrefilledPrompt={props.hasPrefilledPrompt ?? false}
      designTheme={props.designTheme}
      onDesignThemeChange={props.onDesignThemeChange}
      activeVersionStatus={props.activeVersionStatus}
      previewLifecycle={props.previewLifecycle}
      openingChat={props.openingChat}
      previewBuildError={props.previewBuildError}
      awaitingPlanApproval={props.awaitingPlanApproval}
      versionlessAborted={props.versionlessAborted}
      chatHasNoVersion={props.chatHasNoVersion}
      onRestartGeneration={props.onRestartGeneration}
    />,
  );
}

afterEach(() => {
  resetF3FinalizeActivity();
  searchParamsMock.current = new URLSearchParams();
  publishWelcomeComposer(null);
  clearFirstBuildFromWelcome();
  resetInitBuildChoices();
});

// R-1743 P2: temahooken behåller välkomstvalet bara för en chatt som skapats
// här. Välkomstytan är den som ser ett bygge starta innan någon chatt finns.
describe("PreviewPanelEmptyState — första bygget från välkomstläget", () => {
  it("markerar ett bygge som startar innan någon chatt finns", () => {
    renderEmptyState({ chatId: null, versionId: null, externalLoading: true });
    expect(consumeFirstBuildFromWelcome()).toBe(true);
  });

  it("rensar markeringen när välkomstläget visas igen (misslyckad start)", () => {
    noteFirstBuildFromWelcome();
    renderEmptyState({ chatId: null, versionId: null });
    expect(screen.getByText(WELCOME_TITLE)).toBeTruthy();
    expect(consumeFirstBuildFromWelcome()).toBe(false);
  });

  it("markerar inget för ett befintligt projekt som laddar", () => {
    renderEmptyState({ chatId: "chat_1", versionId: null, externalLoading: true });
    expect(consumeFirstBuildFromWelcome()).toBe(false);
  });
});

// MATBYGGE 2026-12-10: återbesöket via mejllänken visade i cirka 3 s
// «Ingen förhandsvisning ännu» och «Försök reparera preview» medan byggaren
// fortfarande läste in chatten och versionen.
describe("PreviewPanelEmptyState — en sparad chatt som läses in", () => {
  it("visar ett lugnt laddläge, utan felkort och utan reparation, medan chatten läses in", () => {
    const { container } = renderEmptyState({ chatId: "chat_1", versionId: null, openingChat: true });
    expect(screen.getByText("Läser in sajten")).toBeTruthy();
    expect(screen.queryByText("Ingen förhandsvisning ännu")).toBeNull();
    expect(screen.queryByRole("button", { name: FIX_LABEL })).toBeNull();
    expect(container.querySelector('[data-empty-icon="working"]')).not.toBeNull();
  });

  it("visar felkortet som förut när inläsningen är klar och förhandsvisningen saknas", () => {
    const { container } = renderEmptyState({ chatId: "chat_1", versionId: null, openingChat: false });
    expect(screen.getByText("Ingen förhandsvisning ännu")).toBeTruthy();
    expect(screen.getByRole("button", { name: FIX_LABEL })).toBeTruthy();
    expect(container.querySelector('[data-empty-icon="missing"]')).not.toBeNull();
  });

  it("låter ett verkligt fel gå före laddläget", () => {
    renderEmptyState({
      chatId: "chat_1",
      versionId: null,
      openingChat: true,
      previewBuildError: { stage: "preview-start", message: "Live-preview kunde inte starta." },
    });
    expect(screen.queryByText("Läser in sajten")).toBeNull();
    expect(screen.getByText("Live-preview kunde inte starta.")).toBeTruthy();
    expect(screen.getByRole("button", { name: FIX_LABEL })).toBeTruthy();
  });
});

describe("PreviewPanelEmptyState — reparationsgrind", () => {
  it("erbjuder reparation när inget annat pågår", () => {
    renderEmptyState();
    expect(screen.getByRole("button", { name: FIX_LABEL })).toBeTruthy();
  });

  it("döljer reparationen under en generering", () => {
    renderEmptyState({ isGenerating: true });
    expect(screen.queryByRole("button", { name: FIX_LABEL })).toBeNull();
  });

  // Deterministisk /finalize-design kör helt utan chat-stream: `isGenerating`
  // är falsk hela tiden, så grinden måste komma från den delade signalen.
  it("döljer reparationen under en deterministisk /finalize-design", () => {
    const release = beginF3Finalize();
    try {
      renderEmptyState({ isGenerating: false });
      expect(screen.queryByRole("button", { name: FIX_LABEL })).toBeNull();
    } finally {
      act(() => release());
    }
  });
});

// Bygge B2 på preview 2026-12-11: bygget avbröts utan sparad version och
// panelen erbjöd «Försök reparera preview», som inte hade något att reparera.
describe("PreviewPanelEmptyState — chatt utan sparad version", () => {
  const REBUILD_LABEL = "Bygg igen";

  it("erbjuder Bygg igen och ingen reparation när servern säger att versionen saknas", () => {
    const onRestartGeneration = vi.fn();
    renderEmptyState({ versionId: null, chatHasNoVersion: true, onRestartGeneration });
    expect(screen.getByText("Ingen förhandsvisning ännu")).toBeTruthy();
    expect(screen.getByText(
      "Ingen version har sparats, så det finns inget att visa eller reparera. Bygg igen öppnar en ny byggare där du skriver din beskrivning på nytt.",
    )).toBeTruthy();
    expect(screen.queryByRole("button", { name: FIX_LABEL })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: REBUILD_LABEL }));
    expect(onRestartGeneration).toHaveBeenCalledOnce();
  });

  it("erbjuder reparation som förut när chatten har en version", () => {
    renderEmptyState({ versionId: "ver_1", chatHasNoVersion: false, onRestartGeneration: vi.fn() });
    expect(screen.getByRole("button", { name: FIX_LABEL })).toBeTruthy();
    expect(screen.queryByRole("button", { name: REBUILD_LABEL })).toBeNull();
  });

  it("låter en vald version vinna över en inaktuell serveruppgift", () => {
    renderEmptyState({ versionId: "ver_1", chatHasNoVersion: true, onRestartGeneration: vi.fn() });
    expect(screen.getByRole("button", { name: FIX_LABEL })).toBeTruthy();
    expect(screen.queryByRole("button", { name: REBUILD_LABEL })).toBeNull();
  });

  it.each([
    ["ett bygge pågår", { externalLoading: true }],
    ["en fråga väntar på kunden", { awaitingInput: true }],
    ["planen väntar på godkännande", { awaitingPlanApproval: true }],
    ["chatten läses in", { openingChat: true }],
  ])("visar ingen knapp alls när %s", (_label, props) => {
    renderEmptyState({ versionId: null, chatHasNoVersion: true, onRestartGeneration: vi.fn(), ...props });
    expect(screen.queryByRole("button", { name: REBUILD_LABEL })).toBeNull();
    expect(screen.queryByRole("button", { name: FIX_LABEL })).toBeNull();
  });

  it("kallar den befintliga omstarten Bygg igen också efter ett avbrutet bygge", () => {
    renderEmptyState({ versionId: null, versionlessAborted: true, onRestartGeneration: vi.fn() });
    expect(screen.getByText("Genereringen avbröts")).toBeTruthy();
    expect(screen.getByRole("button", { name: REBUILD_LABEL })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Starta om generation" })).toBeNull();
    expect(screen.queryByRole("button", { name: FIX_LABEL })).toBeNull();
  });
});

// Template-spåret: mallen bestämmer redan byggvalen, så onboarding-vyn får
// inte blinka förbi medan chatten initieras (prod-observation 2026-08-01).
describe("PreviewPanelEmptyState — template-entry", () => {
  it("visar onboarding-reglagen vid tom start utan templateId", () => {
    renderEmptyState({ chatId: null, versionId: null });
    expect(screen.getByText(WELCOME_TITLE)).toBeTruthy();
  });

  it("säger vad nästa steg är när startsidans beskrivning redan är ifylld", () => {
    renderEmptyState({ chatId: null, versionId: null, hasPrefilledPrompt: true });
    expect(screen.getByText("Din beskrivning är klar")).toBeTruthy();
    expect(screen.getByText(/tryck sedan på pilen i chatten/)).toBeTruthy();
  });

  it("visar laddläge i stället för onboarding när templateId finns i URL:en trots !chatId", () => {
    searchParamsMock.current = new URLSearchParams("project=proj_1&templateId=tmpl_1");
    renderEmptyState({ chatId: null, versionId: null });
    expect(screen.queryByText(WELCOME_TITLE)).toBeNull();
    expect(screen.getByText("Läser in templaten")).toBeTruthy();
    // No chat exists yet — the repair action must not be offered.
    expect(screen.queryByRole("button", { name: FIX_LABEL })).toBeNull();
  });

  it("ignorerar templateId när chatten redan hydrerats", () => {
    searchParamsMock.current = new URLSearchParams("project=proj_1&templateId=tmpl_1");
    renderEmptyState({ chatId: "chat_1", versionId: "ver_1" });
    expect(screen.queryByText("Läser in templaten")).toBeNull();
  });

  it("visar felläge och Försök igen när template-init misslyckats", () => {
    const onRetryTemplateInit = vi.fn();
    searchParamsMock.current = new URLSearchParams("project=proj_1&templateId=tmpl_1");
    renderEmptyState({
      chatId: null,
      versionId: null,
      templateInitError: "Nätverket svarade inte.",
      onRetryTemplateInit,
    });
    expect(screen.queryByText("Läser in templaten")).toBeNull();
    expect(screen.queryByText(WELCOME_TITLE)).toBeNull();
    expect(screen.getByText("Kunde inte läsa in templaten")).toBeTruthy();
    expect(screen.getByText("Nätverket svarade inte.")).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Försök igen" });
    retry.click();
    expect(onRetryTemplateInit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: FIX_LABEL })).toBeNull();
  });
});

// V-01 (riggens baslinje 2026-11-11): "Genererar kod" visades med
// utropstecknet, som läses som ett fel under hela kodgenereringen.
describe("PreviewPanelEmptyState — ikon i arbetslägen", () => {
  function stateIcon(container: HTMLElement): SVGElement {
    const icon = container.querySelector<SVGElement>("svg[data-empty-icon]");
    expect(icon).not.toBeNull();
    return icon!;
  }

  it("visar en spinner, inte ett utropstecken, medan koden genereras", () => {
    const { container } = renderEmptyState({ versionId: null, externalLoading: true });
    expect(screen.getByText("Genererar kod")).toBeTruthy();
    const icon = stateIcon(container);
    expect(icon.dataset.emptyIcon).toBe("working");
    expect(icon.getAttribute("class")).toContain("animate-spin");
  });

  it.each([
    ["verifying", "Verifierar version"],
    ["validating", "Validerar kod"],
    ["repairing", "Reparerar version"],
  ] as const)("visar spinner för versionsstatus %s", (status, title) => {
    const { container } = renderEmptyState({ activeVersionStatus: status });
    expect(screen.getByText(title)).toBeTruthy();
    expect(stateIcon(container).dataset.emptyIcon).toBe("working");
  });

  it("visar spinner när previewn återansluter", () => {
    const { container } = renderEmptyState({ previewLifecycle: "recovering" });
    expect(stateIcon(container).dataset.emptyIcon).toBe("working");
  });

  it("behåller utropstecknet när förhandsvisningen faktiskt saknas", () => {
    const { container } = renderEmptyState();
    expect(screen.getByText("Ingen förhandsvisning ännu")).toBeTruthy();
    const icon = stateIcon(container);
    expect(icon.dataset.emptyIcon).toBe("missing");
    expect(icon.getAttribute("class")).not.toContain("animate-spin");
  });

  it("låter en väntande fråga gå före genereringen", () => {
    const { container } = renderEmptyState({ externalLoading: true, awaitingInput: true });
    expect(stateIcon(container).dataset.emptyIcon).toBe("question");
  });
});

// Komposern publicerar utkast + start via bryggan. Utan publicering ska
// välkomstläget se ut som förut: neutralt förslag och "pilen i chatten".
describe("PreviewPanelEmptyState — välkomst med chattens utkast", () => {
  const START_LABEL = /Skapa första utkastet/;
  const CAFE = "En hemsida för ett mysigt kafé i Uppsala";

  it("visar ingen startknapp när komposern inte publicerat något", () => {
    renderEmptyState({ chatId: null, versionId: null });
    expect(screen.queryByRole("button", { name: START_LABEL })).toBeNull();
    expect(screen.getByText(/för att starta/)).toBeTruthy();
    expect(screen.queryByText(/Förslag utifrån din beskrivning/)).toBeNull();
  });

  it("fäller undan byggförvalen och behåller valen när de öppnas igen", () => {
    const start = vi.fn();
    act(() => publishWelcomeComposer({ draft: CAFE, start }));
    renderEmptyState({ chatId: null, versionId: null, onDesignThemeChange: vi.fn() });
    const toggle = screen.getByRole("button", { name: "Byggförval" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("radiogroup", { name: "Färgläge" })).toBeNull();
    expect(screen.getByRole("button", { name: START_LABEL })).toBeTruthy();

    fireEvent.click(toggle);
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Färgläge" })).getByRole("radio", {
        name: "Mörkt",
      }),
    );
    fireEvent.click(toggle);
    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(screen.getByRole("radiogroup", { name: "Färgläge" })).getByRole("radio", {
        name: "Mörkt",
      }).dataset.state,
    ).toBe("on");
    fireEvent.click(screen.getByRole("button", { name: START_LABEL }));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("föreslår utseende ur utkastet utan att erbjuda en död startknapp", () => {
    act(() => publishWelcomeComposer({ draft: CAFE, start: null }));
    renderEmptyState({ chatId: null, versionId: null, onDesignThemeChange: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Byggförval" }));
    expect(screen.getByText(/Förslag utifrån din beskrivning \(mat och fika\)/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: START_LABEL })).toBeNull();
  });

  it("startar första bygget från panelen när komposern kan skicka", () => {
    const start = vi.fn();
    act(() => publishWelcomeComposer({ draft: CAFE, start }));
    renderEmptyState({ chatId: null, versionId: null, hasPrefilledPrompt: true });
    expect(screen.getByText(/anpassa byggförvalen först/)).toBeTruthy();
    expect(screen.queryByText(/tryck sedan på pilen/)).toBeNull();
    screen.getByRole("button", { name: START_LABEL }).click();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("döljer startknappen när utkastet är tomt", () => {
    act(() => publishWelcomeComposer({ draft: "   ", start: vi.fn() }));
    renderEmptyState({ chatId: null, versionId: null });
    expect(screen.queryByRole("button", { name: START_LABEL })).toBeNull();
  });

  it("följer komposern när den slutar kunna skicka", () => {
    const start = vi.fn();
    act(() => publishWelcomeComposer({ draft: CAFE, start }));
    renderEmptyState({ chatId: null, versionId: null });
    expect(screen.getByRole("button", { name: START_LABEL })).toBeTruthy();
    act(() => publishWelcomeComposer({ draft: CAFE, start: null }));
    expect(screen.queryByRole("button", { name: START_LABEL })).toBeNull();
  });
});
