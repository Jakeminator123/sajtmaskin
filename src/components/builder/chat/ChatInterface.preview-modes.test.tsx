/**
 * Spår 04 — `Lägg till block` och `Markera element` flyttade från
 * previewpanelens verktygsrad till chatpanelens Verktyg-rad. Testet låser att
 * de renderas där, att de speglar lägena de styr, och att de INTE finns kvar i
 * previewpanelen (två knappar mot ett läge är värre än ingen).
 *
 * Sedan 2026-11-11 (C2) är Verktyg-raden hopfälld bakom knappen «Verktyg»;
 * testerna fäller ut den först. Ett påslaget läge fäller ut raden själv.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SajtagentContextValue } from "./sajtagent/SajtagentProvider";

const composer = vi.hoisted(() => ({
  agent: null as SajtagentContextValue | null,
  voiceRecorder: vi.fn<(props: { onRecordingChange?: (on: boolean) => void }) => React.ReactNode>(
    () => null,
  ),
  fileUploadZone: vi.fn<() => React.ReactNode>(() => null),
}));

vi.mock("./sajtagent/SajtagentProvider", () => ({
  useSajtagent: () => composer.agent,
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));

vi.mock("@/components/forms/voice-recorder", () => ({
  VoiceRecorder: composer.voiceRecorder,
}));

vi.mock("@/components/media/file-upload-zone", () => ({
  FileUploadZone: composer.fileUploadZone,
  filesToAttachments: () => [],
  filesToPromptText: () => "",
}));

vi.mock("@/components/media/media-drawer", () => ({
  MediaDrawer: () => null,
}));

vi.mock("@/components/media/text-uploader", () => ({
  TextUploader: () => null,
}));

vi.mock("@/lib/hooks/useIntegrationStatus", () => ({
  useIntegrationStatus: () => ({ integrationStatus: null, integrationError: null }),
}));

vi.mock("@/components/openclaw/OpenClawPowersControl", () => ({
  OpenClawPowersControl: () => null,
}));

import { ChatInterface } from "./ChatInterface";
import { PreviewPanel } from "../preview-panel/PreviewPanel";

function buildPreviewModes(
  overrides?: Partial<NonNullable<React.ComponentProps<typeof ChatInterface>["previewModes"]>>,
) {
  return {
    composerOpen: false,
    onToggleComposer: vi.fn(),
    inspectAvailable: true,
    inspectOpen: false,
    onToggleInspect: vi.fn(),
    ...overrides,
  };
}

function makeAgent(): SajtagentContextValue {
  return {
    available: true,
    configured: true,
    messages: [],
    isStreaming: false,
    send: vi.fn(),
    stop: vi.fn(),
    clearConversation: vi.fn(),
    armedMandate: null,
    campaignScript: null,
  };
}

function openTools() {
  fireEvent.click(screen.getByRole("button", { name: "Verktyg" }));
}

describe("ChatInterface — previewlägen i Verktyg-raden", () => {
  it("visar Markera element och kan fälla ut blockverktyget", () => {
    render(<ChatInterface chatId="chat_1" previewModes={buildPreviewModes()} />);
    openTools();

    // "Avancerat"-popovern togs bort 2026-07-31: när temaväljaren flyttade
    // till Byggval-reglagen blev popovern en enda-knapps-meny (bara "Plan"),
    // så Plan renderas nu som en vanlig verktygsknapp utan popover-omslag.
    expect(screen.getByRole("button", { name: "Plan" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lägg till block" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Markera element" })).toBeTruthy();
  });

  it("bär ägarbeslutets tooltip på Lägg till block", () => {
    render(<ChatInterface chatId="chat_1" previewModes={buildPreviewModes()} />);
    openTools();

    expect(screen.getByRole("button", { name: "Lägg till block" }).getAttribute("title")).toBe(
      "Lägg till färdiga block och innehåll i previewen",
    );
  });

  it("visar stängt läge och pressed-state när composern är öppen", () => {
    render(
      <ChatInterface chatId="chat_1" previewModes={buildPreviewModes({ composerOpen: true })} />,
    );

    // Ett påslaget läge fäller ut raden, så knappen som stänger det syns.
    expect(screen.getByRole("button", { name: "Verktyg" }).getAttribute("aria-expanded")).toBe("true");
    const button = screen.getByRole("button", { name: "Stäng block" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Lägg till block" })).toBeNull();
  });

  it("anropar ägarens togglar", () => {
    const modes = buildPreviewModes();
    render(<ChatInterface chatId="chat_1" previewModes={modes} />);
    openTools();

    fireEvent.click(screen.getByRole("button", { name: "Lägg till block" }));
    fireEvent.click(screen.getByRole("button", { name: "Markera element" }));

    expect(modes.onToggleComposer).toHaveBeenCalledTimes(1);
    expect(modes.onToggleInspect).toHaveBeenCalledTimes(1);
  });

  it("döljer Markera element när inspektorn är avstängd", () => {
    render(
      <ChatInterface
        chatId="chat_1"
        previewModes={buildPreviewModes({ inspectAvailable: false })}
      />,
    );
    openTools();

    expect(screen.queryByRole("button", { name: "Markera element" })).toBeNull();
  });

  it("renderar ingen av knapparna utan preview att styra", () => {
    render(<ChatInterface chatId="chat_1" />);
    openTools();

    expect(screen.queryByRole("button", { name: "Lägg till block" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Markera element" })).toBeNull();
  });

  it("previewpanelen har inga egna knappar för lägena kvar", () => {
    render(
      <PreviewPanel
        chatId="chat_1"
        versionId="ver_1"
        previewUrl="https://preview.example/ver_1"
      />,
    );

    expect(screen.queryByRole("button", { name: /Lägg till block/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Markera element/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Kod$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Rensa$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Öppna$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Byggblock/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Bygg integrationer/i })).toBeNull();
  });
});

describe("ChatInterface — lugnare inmatning", () => {
  beforeEach(() => {
    composer.voiceRecorder.mockImplementation(({ onRecordingChange }) => (
      <button type="button" onClick={() => onRecordingChange?.(true)}>
        Röstinspelning
      </button>
    ));
    composer.fileUploadZone.mockImplementation(() => <button type="button">Lägg till media</button>);
  });

  afterEach(() => {
    composer.agent = null;
    composer.voiceRecorder.mockReset();
    composer.fileUploadZone.mockReset();
    vi.clearAllMocks();
  });

  it("visar bara textfält, bilaga, läge, mottagare och Skicka tills Verktyg fälls ut", () => {
    composer.agent = makeAgent();
    render(
      <ChatInterface
        chatId="chat_1"
        mediaEnabled
        previewModes={buildPreviewModes()}
        selectedModelTier="pro"
        onSelectedModelTierChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Skriv en uppdatering" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lägg till media" })).toBeTruthy();
    // Utan `onComposerModeChange` äger den som renderar komposern läget.
    expect(screen.queryByRole("radiogroup", { name: "Mottagare för nästa meddelande" })).toBeNull();
    expect(screen.getByTestId("composer-route-hint")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Markera element" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skicka" })).toBeTruthy();

    for (const name of ["Plan", "Förbättra texten", "Lägg till block", "Media", "Text/PDF", "Röstinspelning"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("visar lägesväljaren intill Skicka när skalet lämnar över lägesbytet", () => {
    composer.agent = makeAgent();
    const onComposerModeChange = vi.fn();
    render(<ChatInterface chatId="chat_1" composerMode="auto" onComposerModeChange={onComposerModeChange} />);
    const group = screen.getByRole("radiogroup", { name: "Mottagare för nästa meddelande" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Auto", "Fråga", "Bygg"]);
    fireEvent.click(within(group).getByRole("radio", { name: "Bygg" }));
    expect(onComposerModeChange).toHaveBeenCalledWith("build");
    // Det valda läget skickar ingenting vid ett klick till.
    fireEvent.click(within(group).getByRole("radio", { name: "Auto" }));
    expect(onComposerModeChange).toHaveBeenCalledTimes(1);
  });

  it("fäller ut och ihop alla sekundära verktyg utan att ta bort någon funktion", () => {
    render(
      <ChatInterface
        chatId="chat_1"
        mediaEnabled
        previewModes={buildPreviewModes()}
        selectedModelTier="pro"
        onSelectedModelTierChange={vi.fn()}
      />,
    );
    const toggle = screen.getByRole("button", { name: "Verktyg" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const rowId = toggle.getAttribute("aria-controls");
    expect(rowId).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const row = screen.getByRole("group", { name: "Fler verktyg" });
    expect(row.id).toBe(rowId);
    for (const name of ["Plan", "Förbättra texten", "Lägg till block", "Media", "Text/PDF", "Röstinspelning"]) {
      expect(within(row).getByRole("button", { name })).toBeTruthy();
    }

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group", { name: "Fler verktyg" })).toBeNull();
  });

  it("nås med tangentbordet: Verktyg är en vanlig knapp i tabbordningen", () => {
    render(<ChatInterface chatId="chat_1" previewModes={buildPreviewModes()} />);
    const toggle = screen.getByRole("button", { name: "Verktyg" });
    act(() => toggle.focus());
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("type")).toBe("button");
    expect(toggle.hasAttribute("tabindex")).toBe(false);
  });

  it("visar att en röstinspelning pågår när raden fälls ihop", () => {
    render(<ChatInterface chatId="chat_1" previewModes={buildPreviewModes()} />);
    fireEvent.click(screen.getByRole("button", { name: "Verktyg" }));
    fireEvent.click(screen.getByRole("button", { name: "Röstinspelning" }));
    fireEvent.click(screen.getByRole("button", { name: "Verktyg" }));
    expect(screen.getByTestId("composer-tools-active-dot")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Röstinspelning pågår/ })).toBeTruthy();
  });

  it("fäller ut raden när ett previewläge slås på, och markerar det när raden fälls ihop", () => {
    const { rerender } = render(<ChatInterface chatId="chat_1" previewModes={buildPreviewModes()} />);
    expect(screen.queryByTestId("composer-tools-active-dot")).toBeNull();

    rerender(<ChatInterface chatId="chat_1" previewModes={buildPreviewModes({ composerOpen: true })} />);
    const toggle = screen.getByRole("button", { name: "Verktyg" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "Stäng block" })).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.getByTestId("composer-tools-active-dot")).toBeTruthy();
  });
});
