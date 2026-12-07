/**
 * Spår 04 — `Lägg till block` och `Markera element` flyttade från
 * previewpanelens verktygsrad till chatpanelens Verktyg-rad. Testet låser att
 * de renderas där, att de speglar lägena de styr, och att de INTE finns kvar i
 * previewpanelen (två knappar mot ett läge är värre än ingen).
 *
 * Sedan 2026-11-11 (C2) är Verktyg-raden hopfälld bakom knappen «Verktyg»;
 * testerna fäller ut den först. Ett påslaget läge fäller ut raden själv.
 * Sedan H29 ligger allt underlag (filer, mediebiblioteket, text eller PDF,
 * webbsida, Figma) och «Skapa media» bakom plusknappen «Lägg till underlag».
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useImperativeHandle } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SajtagentContextValue } from "./sajtagent/SajtagentProvider";

const composer = vi.hoisted(() => ({
  agent: null as SajtagentContextValue | null,
  voiceRecorder: vi.fn<(props: { onRecordingChange?: (on: boolean) => void }) => React.ReactNode>(
    () => null,
  ),
  fileUploadZone: vi.fn<
    (props: { ref?: React.Ref<{ openPicker: () => void }>; hideAddButton?: boolean }) => React.ReactNode
  >(() => null),
  openPicker: vi.fn(),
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
  MAX_UPLOAD_FILES: 5,
  filesToAttachments: () => [],
  filesToPromptText: () => "",
}));

vi.mock("@/components/media/media-drawer", () => ({
  MediaDrawer: ({ isOpen }: { isOpen: boolean }) => (isOpen ? <div role="dialog" aria-label="Mediebibliotek" /> : null),
}));

vi.mock("@/components/media/video-generation-panel", () => ({
  VideoGenerationPanel: ({ intent, onClose }: { intent?: { prompt: string; insert: boolean }; onClose: () => void }) => (
    <section aria-label="Skapa media" data-prompt={intent?.prompt} data-insert={String(intent?.insert)}>
      <button type="button" onClick={onClose}>Stäng</button>
    </section>
  ),
}));

vi.mock("@/components/media/text-uploader", () => ({
  TextUploader: ({ isOpen }: { isOpen: boolean }) => (isOpen ? <div role="dialog" aria-label="Text eller PDF" /> : null),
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

/** Radix öppnar menyn på Enter (jsdom saknar pekarhändelserna). */
function openAttachMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Lägg till underlag" }), { key: "Enter" });
  return screen.getByRole("menu");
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
    // Riktiga zonen visar bara bilagorna i komposern (`hideAddButton`);
    // plusknappens meny öppnar dess filväljare genom handtaget.
    composer.fileUploadZone.mockImplementation((props) => {
      useImperativeHandle(props.ref, () => ({ openPicker: composer.openPicker }));
      return props.hideAddButton ? null : <button type="button">Lägg till media</button>;
    });
  });

  afterEach(() => {
    composer.agent = null;
    composer.voiceRecorder.mockReset();
    composer.fileUploadZone.mockReset();
    vi.clearAllMocks();
  });

  it("visar bara textfält, plus, läge, mottagare och Skicka tills Verktyg fälls ut", () => {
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
    expect(screen.getByRole("button", { name: "Lägg till underlag" })).toBeTruthy();
    // Bara ett plus i komposern: zonens egen knapp är dold.
    expect(screen.queryByRole("button", { name: "Lägg till media" })).toBeNull();
    // Utan `onComposerModeChange` äger den som renderar komposern läget.
    expect(screen.queryByRole("radiogroup", { name: "Mottagare för nästa meddelande" })).toBeNull();
    expect(screen.getByTestId("composer-route-hint")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Markera element" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skicka" })).toBeTruthy();

    for (const name of ["Plan", "Förbättra texten", "Lägg till block", "Röstinspelning"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("slider")).toBeNull();
    // Webbsidepanelen är stängd (och då dold) tills menyn öppnar den.
    expect((screen.getByLabelText("Publik URL").closest("details") as HTMLDetailsElement).open).toBe(false);
  });

  it("H29: ingen funktion försvann när knapparna slogs ihop", () => {
    composer.agent = makeAgent();
    render(
      <ChatInterface
        chatId="chat_1"
        mediaEnabled
        composerMode="auto"
        onComposerModeChange={vi.fn()}
        previewModes={buildPreviewModes()}
        selectedModelTier="pro"
        onSelectedModelTierChange={vi.fn()}
      />,
    );

    // Underlag: fem vägar bakom ett plus, och Skapa media.
    const menu = openAttachMenu();
    const titles = ["Ladda upp filer", "Från mediebiblioteket", "Text eller PDF till bygget", "Läs en webbsida", "Figma-länk", "Skapa media"];
    const items = within(menu).getAllByRole("menuitem");
    expect(items).toHaveLength(titles.length);
    items.forEach((item, index) => expect(item.textContent?.startsWith(titles[index])).toBe(true));
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Ladda upp filer/ }));
    expect(composer.openPicker).toHaveBeenCalledTimes(1);

    fireEvent.click(within(openAttachMenu()).getByRole("menuitem", { name: /^Från mediebiblioteket/ }));
    expect(screen.getByRole("dialog", { name: "Mediebibliotek" })).toBeTruthy();

    fireEvent.click(within(openAttachMenu()).getByRole("menuitem", { name: /^Text eller PDF/ }));
    expect(screen.getByRole("dialog", { name: "Text eller PDF" })).toBeTruthy();

    fireEvent.click(within(openAttachMenu()).getByRole("menuitem", { name: /^Läs en webbsida/ }));
    expect((screen.getByLabelText("Publik URL").closest("details") as HTMLDetailsElement).open).toBe(true);

    fireEvent.click(within(openAttachMenu()).getByRole("menuitem", { name: /^Figma-länk/ }));
    expect(screen.getByRole("textbox", { name: "Figma-länk" })).toBeTruthy();

    // Resten: Verktyg-raden, markera, läge och Skicka.
    openTools();
    const row = screen.getByRole("group", { name: "Fler verktyg" });
    for (const name of ["Plan", "Förbättra texten", "Lägg till block", "Röstinspelning"]) {
      expect(within(row).getByRole("button", { name })).toBeTruthy();
    }
    expect(within(row).getByRole("slider")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Markera element" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Mottagare för nästa meddelande" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skicka" })).toBeTruthy();
  });

  it("H29: Skapa media öppnar video och bild på ett ställe, en i taget", () => {
    render(<ChatInterface chatId="chat_1" projectId="proj_1" mediaEnabled />);
    fireEvent.click(within(openAttachMenu()).getByRole("menuitem", { name: /^Skapa media/ }));
    const panel = screen.getByRole("region", { name: "Skapa media" });
    // Ingen färdig beställning: kunden skriver och godkänner priset i panelen.
    expect(panel.dataset.prompt).toBe("");
    expect(panel.dataset.insert).toBe("false");

    const again = within(openAttachMenu()).getByRole("menuitem", { name: /^Skapa media/ });
    expect(again.getAttribute("aria-disabled")).toBe("true");
    expect(again.textContent).toContain("redan öppen");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    fireEvent.click(within(screen.getByRole("region", { name: "Skapa media" })).getByRole("button", { name: "Stäng" }));
    expect(screen.queryByRole("region", { name: "Skapa media" })).toBeNull();
  });

  it("H29: utan media finns webbsidan och Figma kvar i menyn", () => {
    render(<ChatInterface chatId="chat_1" previewModes={buildPreviewModes()} />);
    const menu = openAttachMenu();
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(2);
    expect(within(menu).getByRole("menuitem", { name: /^Läs en webbsida/ })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: /^Figma-länk/ })).toBeTruthy();
  });

  it("H29: Text eller PDF är avstängd med ett skäl i Fråga-läget", () => {
    render(
      <ChatInterface chatId="chat_1" mediaEnabled composerMode="agent" onComposerModeChange={vi.fn()} />,
    );
    const item = within(openAttachMenu()).getByRole("menuitem", { name: /^Text eller PDF/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Byt till Auto eller Bygg");
  });

  it("H29: kubens Verktyg-sida äger modellnivån, så komposern visar den inte", () => {
    render(
      <ChatInterface
        chatId="chat_1"
        selectedModelTier="pro"
        onSelectedModelTierChange={vi.fn()}
        modelTierElsewhere
      />,
    );
    openTools();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByRole("button", { name: "Verktyg" }).getAttribute("title")).toBe(
      "Verktyg: plan, förbättra texten, block och röst",
    );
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
    for (const name of ["Plan", "Förbättra texten", "Lägg till block", "Röstinspelning"]) {
      expect(within(row).getByRole("button", { name })).toBeTruthy();
    }
    // Underlag bor bakom plusknappen sedan H29, inte i raden.
    for (const name of ["Media", "Text/PDF"]) {
      expect(within(row).queryByRole("button", { name })).toBeNull();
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
