import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildAlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import {
  clearAlinaBuildGuide,
  setAlinaBuildVoiceLine,
  showAlinaBuildGuide,
  useAlinaBuildGuideStore,
} from "@/lib/kostnadsfri/alina-build-guide-store";
import { alinaBuildQuestionLine } from "@/lib/kostnadsfri/alina-build-voice";
import type { OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import { SajtagentAvatar, type SajtagentAvatarCube } from "./SajtagentAvatar";

type StageProps = {
  reply: { id: string; text: string; summary: boolean } | null;
  userTurn?: string;
  interrupted?: boolean;
  maxHeight?: string;
  skipWelcome?: boolean;
  speech?: "on" | "finish" | "off";
  onBusyChange?: (busy: boolean) => void;
  onUnavailable?: () => void;
};

const state = vi.hoisted(() => ({
  configEnabled: true,
  agent: {
    available: true,
    isStreaming: false,
    messages: [] as OpenClawMessage[],
  },
  stage: null as StageProps | null,
  mounts: 0,
  unmounts: 0,
  forget: vi.fn(),
}));
vi.mock("./SajtagentProvider", () => ({ useSajtagent: () => state.agent }));
vi.mock("@/lib/avatar/use-alina-config", () => ({
  useAlinaAvatarEnabled: () => state.configEnabled,
  forgetAlinaAvatarConfig: state.forget,
}));
vi.mock("@/components/avatar/alina-stage", () => ({
  AlinaStage: (props: StageProps) => {
    state.stage = props;
    useEffect(() => {
      state.mounts++;
      return () => {
        state.unmounts++;
      };
    }, []);
    return <iframe title="Alina i studion" />;
  },
}));

const message = (
  id: string,
  role: OpenClawMessage["role"],
  content: string,
  extra: Partial<OpenClawMessage> = {},
): OpenClawMessage => ({ id, role, content, timestamp: 1, kind: "chat", delivery: "complete", ...extra });

beforeEach(() => {
  state.forget.mockClear();
  state.configEnabled = true;
  state.agent = {
    available: true,
    isStreaming: false,
    messages: [message("u-old", "user", "Hej"), message("old", "assistant", "Hej på dig.")],
  };
  state.stage = null;
  state.mounts = 0;
  state.unmounts = 0;
});

describe("SajtagentAvatar — Alina vid komposern (inline)", () => {
  it("visar ingen knapp och ingen scen när /api/alina/config inte svarar enabled", () => {
    state.configEnabled = false;
    const { container } = render(<SajtagentAvatar />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
  });

  it("visar ingen knapp när sajtagenten saknas i den här buildern", () => {
    state.agent.available = false;
    const { container } = render(<SajtagentAvatar />);
    expect(container.firstChild).toBeNull();
  });

  it("startar scenen först efter klick och tar bort den med «Endast text»", () => {
    render(<SajtagentAvatar />);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    expect(screen.getByTitle("Alina i studion")).toBeTruthy();
    expect(state.mounts).toBe(1);
    // Sidopanelen är som förut: kundens klick ger scenens egen hälsning.
    expect(state.stage?.skipWelcome).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Dölj Alina" }));
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(state.unmounts).toBe(1);
  });

  it("ger scenen bara det synliga, färdiga svaret och kundens senaste tur", () => {
    const { rerender } = render(<SajtagentAvatar />);
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    // Svaret som fanns vid start skickas med; `AlinaStage` läser aldrig upp det.
    expect(state.stage?.reply?.id).toBe("old");

    const text =
      'Jag föreslår en tydligare rubrik.\n<openclaw-action>{"type":"start_build","prompt":"Byt rubrik"}</openclaw-action>';
    state.agent.isStreaming = true;
    state.agent.messages = [
      ...state.agent.messages,
      message("u-new", "user", "Kan du se glad ut?"),
      message("new", "assistant", text, { delivery: "streaming" }),
    ];
    rerender(<SajtagentAvatar />);
    expect(state.stage?.reply).toBeNull();
    expect(state.stage?.userTurn).toBe("u-new");

    state.agent.isStreaming = false;
    state.agent.messages = [...state.agent.messages.slice(0, -1), message("new", "assistant", text)];
    rerender(<SajtagentAvatar />);
    expect(state.stage?.reply).toEqual({
      id: "new",
      text: "Jag föreslår en tydligare rubrik.",
      summary: false,
    });
  });

  it("läser inte upp avbrutna, interna eller hämtade svar", () => {
    const { rerender } = render(<SajtagentAvatar />);
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    for (const extra of [
      { delivery: "interrupted" },
      { kind: "internal" },
      { hydrated: true },
    ] as Partial<OpenClawMessage>[]) {
      state.agent.messages = [message("u", "user", "Fråga"), message("a", "assistant", "Svar.", extra)];
      rerender(<SajtagentAvatar />);
      expect(state.stage?.reply).toBeNull();
    }
    expect(state.stage?.interrupted).toBe(false);
    state.agent.messages = [message("u", "user", "Fråga"), message("a", "assistant", "Sv", { delivery: "interrupted" })];
    rerender(<SajtagentAvatar />);
    expect(state.stage?.interrupted).toBe(true);
  });

  it("är en kompakt remsa som går att förstora", () => {
    render(<SajtagentAvatar />);
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    expect(state.stage?.maxHeight).toBe("9rem");
    fireEvent.click(screen.getByRole("button", { name: "Förstora Alina" }));
    expect(state.stage?.maxHeight).toBe("16rem");
    fireEvent.click(screen.getByRole("button", { name: "Förminska Alina" }));
    expect(state.stage?.maxHeight).toBe("9rem");
  });
});

describe("SajtagentAvatar — byggkubens Alina-sida (variant stage)", () => {
  it("startar först efter klick, fyller ytan och stängs med «Endast text»", () => {
    render(<SajtagentAvatar variant="stage" />);
    expect(screen.getByText("Prata med Alina")).toBeTruthy();
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    expect(screen.getByTitle("Alina i studion")).toBeTruthy();
    expect(state.stage?.maxHeight).toBe("100cqh");
    fireEvent.click(screen.getByRole("button", { name: "Endast text" }));
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(screen.getByText("Prata med Alina")).toBeTruthy();
  });

  it("pekar på chattsidan, eller på textrutan nedanför när komposern står under scenen", () => {
    const { unmount } = render(<SajtagentAvatar variant="stage" />);
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    expect(screen.getByText(/textrutan på chattsidan/)).toBeTruthy();
    unmount();

    render(<SajtagentAvatar variant="stage" composerBelow />);
    expect(screen.getByText(/textrutan nedanför/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    expect(screen.getByText("Skriv eller använd mikrofonen i textrutan nedanför.")).toBeTruthy();
    expect(screen.queryByText(/chattsidan/)).toBeNull();
  });

  it.each(["stage", "inline"] as const)(
    "går tillbaka till text när scenen inte kan tala, och frågar om konfigurationen nästa gång (H30, %s)",
    (variant) => {
      render(<SajtagentAvatar variant={variant} />);
      fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
      act(() => state.stage!.onUnavailable!());
      expect(screen.queryByTitle("Alina i studion")).toBeNull();
      expect(screen.queryByRole("button", { name: /Alina/ })).toBeNull();
      if (variant === "stage")
        expect(screen.getByRole("status").textContent).toContain("Hon svarar som vanligt i text");
      expect(state.forget).toHaveBeenCalledOnce();
    },
  );

  it("säger att hon svarar i text när talservern saknas", () => {
    state.configEnabled = false;
    render(<SajtagentAvatar variant="stage" />);
    expect(screen.getByRole("status").textContent).toContain("Hon svarar som vanligt i text");
    expect(screen.queryByRole("button", { name: "Visa Alina" })).toBeNull();
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
  });
});

describe("SajtagentAvatar — kuben äger scenen (ägarbeslut 2026-12-09)", () => {
  const cube = (extra: Partial<SajtagentAvatarCube> = {}): SajtagentAvatarCube => ({
    shown: true,
    onShownChange: vi.fn(),
    host: true,
    busy: false,
    onBusyChange: vi.fn(),
    voice: false,
    onVoiceChange: vi.fn(),
    speech: "off",
    seen: true,
    stopped: false,
    onUnavailable: vi.fn(),
    ...extra,
  });

  it("visar scenen överst på Chatt utan klick, utan egen hälsning och med hela ytans höjd", () => {
    render(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(screen.getByTitle("Alina i studion")).toBeTruthy();
    // `greet=0`: scenens välkomsthälsning är ett betalt taljobb och startar aldrig av att hon syns.
    expect(state.stage?.skipWelcome).toBe(true);
    expect(state.stage?.maxHeight).toBe("100cqh");
    // Ingen knapp i scenen: kuben äger knappen som fäller ned henne.
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("läser aldrig upp svaret som fanns när hon syntes, bara nästa färdiga svar", () => {
    const { rerender } = render(<SajtagentAvatar variant="top" cube={cube()} />);
    // `AlinaStage` minns svaret vid start och läser aldrig upp det (alina-stage.test.tsx).
    expect(state.stage?.reply?.id).toBe("old");
    state.agent.messages = [...state.agent.messages, message("u-new", "user", "Vad kostar det?"), message("new", "assistant", "Inget extra.")];
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.reply?.id).toBe("new");
  });

  it.each([
    ["nedfälld", { shown: false }],
    ["står på en annan sida", { host: false }],
    ["har gått tillbaka till text", { stopped: true }],
  ] as const)("startar ingen scen när kunden har den %s", (_label, extra) => {
    const { container } = render(<SajtagentAvatar variant="top" cube={cube(extra)} />);
    expect(container.firstChild).toBeNull();
    expect(state.mounts).toBe(0);
  });

  it("startar ingen scen och visar ingenting för den som inte har avataren", () => {
    state.configEnabled = false;
    const { container } = render(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(container.firstChild).toBeNull();
    expect(state.mounts).toBe(0);
  });

  it("säger till kuben när scenen inte kan tala, så att båda sidorna går till text", () => {
    const control = cube();
    render(<SajtagentAvatar variant="top" cube={control} />);
    act(() => state.stage!.onUnavailable!());
    expect(control.onUnavailable).toHaveBeenCalledOnce();
    expect(state.forget).toHaveBeenCalledOnce();
  });

  it("Alina-sidan följer kundens val: igång utan klick, «Endast text» fäller ned, «Visa Alina» fäller upp", () => {
    const control = cube();
    const { rerender } = render(<SajtagentAvatar variant="stage" cube={control} />);
    expect(screen.getByTitle("Alina i studion")).toBeTruthy();
    expect(state.stage?.skipWelcome).toBe(true);
    expect(screen.queryByText("Prata med Alina")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Endast text" }));
    expect(control.onShownChange).toHaveBeenCalledWith(false);

    const folded = cube({ shown: false });
    rerender(<SajtagentAvatar variant="stage" cube={folded} />);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    expect(folded.onShownChange).toHaveBeenCalledWith(true);
  });

  it("Alina-sidan kör ingen scen medan kubens scen står på Chatt", () => {
    render(<SajtagentAvatar variant="stage" cube={cube({ host: false })} />);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(screen.queryByRole("button", { name: "Visa Alina" })).toBeNull();
    expect(state.mounts).toBe(0);
  });

  it("ger scenen kubens röstläge: utan kundens val blir inget svar tal", () => {
    render(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.speech).toBe("off");
    const { unmount } = render(<SajtagentAvatar variant="stage" cube={cube({ speech: "on", voice: true })} />);
    expect(state.stage?.speech).toBe("on");
    unmount();
  });

  it("Alina-sidan har röstreglaget under scenen, av från början", () => {
    const control = cube();
    const { rerender } = render(<SajtagentAvatar variant="stage" cube={control} />);
    const voice = screen.getByRole("button", { name: "Slå på Alinas röst" });
    expect(voice.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(voice);
    expect(control.onVoiceChange).toHaveBeenCalledWith(true);
    const on = cube({ voice: true, speech: "on" });
    rerender(<SajtagentAvatar variant="stage" cube={on} />);
    const off = screen.getByRole("button", { name: "Stäng av rösten" });
    expect(off.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(off);
    expect(on.onVoiceChange).toHaveBeenCalledWith(false);
  });

  it("vid komposern (utan kub) gäller dagens läge: kundens klick är valet och svaren läses upp", () => {
    render(<SajtagentAvatar />);
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    expect(state.stage?.speech).toBe("on");
    expect(screen.queryByTestId("alina-voice-toggle")).toBeNull();
  });

  it("ger kuben scenens tal-läge, på båda sidorna (Bugbot #2080)", () => {
    for (const variant of ["top", "stage"] as const) {
      const control = cube();
      const { unmount } = render(<SajtagentAvatar variant={variant} cube={control} />);
      act(() => state.stage!.onBusyChange!(true));
      expect(control.onBusyChange).toHaveBeenCalledWith(true);
      unmount();
    }
  });

  it("sidan som väntar på scenen säger att Alina pratar klart, utan att starta en egen", () => {
    for (const variant of ["top", "stage"] as const) {
      const { unmount } = render(<SajtagentAvatar variant={variant} cube={cube({ host: false, busy: true })} />);
      expect(screen.getByRole("status").textContent).toBe("Alina pratar klart …");
      expect(screen.queryByTitle("Alina i studion")).toBeNull();
      unmount();
    }
    expect(state.mounts).toBe(0);
    // Nedfälld finns inget att vänta på.
    const { container } = render(<SajtagentAvatar variant="top" cube={cube({ host: false, busy: true, shown: false })} />);
    expect(container.firstChild).toBeNull();
  });

  it("Alina-sidan svarar i text när kubens scen redan har gått tillbaka till text", () => {
    render(<SajtagentAvatar variant="stage" cube={cube({ stopped: true })} />);
    expect(screen.getByRole("status").textContent).toContain("Hon svarar som vanligt i text");
    expect(state.mounts).toBe(0);
  });
});

describe("SajtagentAvatar — byggguidens frågor genom kubens scen (J2)", () => {
  const guide = buildAlinaBuildGuide({ site: { template: "bygg" }, answers: [{ questionId: "action", choiceId: "offert" }] });
  const cube = (extra: Partial<SajtagentAvatarCube> = {}): SajtagentAvatarCube => ({
    shown: true,
    onShownChange: vi.fn(),
    host: true,
    busy: false,
    onBusyChange: vi.fn(),
    voice: true,
    onVoiceChange: vi.fn(),
    speech: "on",
    seen: true,
    stopped: false,
    onUnavailable: vi.fn(),
    ...extra,
  });
  const say = (step: number) => act(() => setAlinaBuildVoiceLine("chat_1", alinaBuildQuestionLine(guide, step)));

  beforeEach(() => {
    useAlinaBuildGuideStore.setState({ current: null, voiceLine: null, scenes: 0 });
    act(() => showAlinaBuildGuide({ chatId: "chat_1", baseVersionId: "version_1", guide }));
  });

  it("säger inte frågan som stod i kortet när scenen startade, men nästa fråga", () => {
    say(0);
    const { rerender } = render(<SajtagentAvatar variant="top" cube={cube()} />);
    // Kundens historik står kvar på scenen; `AlinaStage` läser aldrig upp det som fanns vid start.
    expect(state.stage?.reply?.id).toBe("old");
    say(1);
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.reply).toEqual({ id: "alina-build-guide-1", text: guide.questions[0].prompt, summary: false });
    expect(state.stage?.userTurn).toBe("alina-build-guide-1");
    expect(state.stage?.speech).toBe("on");
  });

  it("följer kubens röstläge: med rösten av eller dold scen blir frågan inget tal", () => {
    const { rerender } = render(<SajtagentAvatar variant="top" cube={cube({ voice: false, speech: "off" })} />);
    say(1);
    rerender(<SajtagentAvatar variant="top" cube={cube({ voice: false, speech: "off" })} />);
    expect(state.stage?.reply?.text).toBe(guide.questions[0].prompt);
    expect(state.stage?.speech).toBe("off");
  });

  it("tar aldrig tillbaka ett gammalt svar när kortet försvinner, och kundens nya tur går före kortet", () => {
    const { rerender } = render(<SajtagentAvatar variant="top" cube={cube()} />);
    say(1);
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    act(() => clearAlinaBuildGuide("chat_1"));
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    // Inte tillbaka till «old»: det skulle läsas upp en gång till.
    expect(state.stage?.reply?.id).toBe("alina-build-guide-1");

    state.agent.messages = [...state.agent.messages, message("u-new", "user", "Vad kostar det?")];
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.userTurn).toBe("u-new");
    expect(state.stage?.reply).toBeNull();
    state.agent.messages = [...state.agent.messages, message("new", "assistant", "Inget extra.")];
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.reply?.id).toBe("new");
  });

  it("räknar bara byggkubens scen som Alina på skärmen, och komposerns remsa säger inga frågor", () => {
    const { unmount } = render(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(useAlinaBuildGuideStore.getState().scenes).toBe(1);
    unmount();
    expect(useAlinaBuildGuideStore.getState().scenes).toBe(0);

    const { rerender } = render(<SajtagentAvatar />);
    fireEvent.click(screen.getByRole("button", { name: "Visa Alina" }));
    expect(useAlinaBuildGuideStore.getState().scenes).toBe(0);
    say(1);
    rerender(<SajtagentAvatar />);
    expect(state.stage?.reply?.id).toBe("old");
  });

  it("räknar en monterad scen som inte syns (bortvriden sida, dold kub, hopfälld) som ingen Alina på skärmen, röst eller inte", () => {
    const { rerender, unmount } = render(<SajtagentAvatar variant="top" cube={cube({ seen: false, speech: "finish" })} />);
    expect(useAlinaBuildGuideStore.getState().scenes).toBe(0);
    rerender(<SajtagentAvatar variant="top" cube={cube({ seen: true, voice: false, speech: "off" })} />);
    expect(useAlinaBuildGuideStore.getState().scenes).toBe(1);
    rerender(<SajtagentAvatar variant="stage" cube={cube({ seen: false, speech: "off" })} />);
    expect(useAlinaBuildGuideStore.getState().scenes).toBe(0);
    // Raden följer ändå scenen, och talet följer `speech` som förut.
    say(1);
    rerender(<SajtagentAvatar variant="stage" cube={cube({ seen: false, speech: "off" })} />);
    expect(state.stage?.reply?.text).toBe(guide.questions[0].prompt);
    expect(state.stage?.speech).toBe("off");
    unmount();
    expect(useAlinaBuildGuideStore.getState().scenes).toBe(0);
  });

  it("säger inte samma fråga en gång till när kortet fälls ihop och upp: varje rad är ett betalt taljobb", () => {
    const { rerender } = render(<SajtagentAvatar variant="top" cube={cube()} />);
    say(1);
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.reply?.id).toBe("alina-build-guide-1");
    act(() => setAlinaBuildVoiceLine("chat_1", null));
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    say(1);
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.reply?.id).toBe("alina-build-guide-1");
    // En annan fråga är ny.
    say(2);
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.reply).toEqual({ id: "alina-build-guide-2", text: guide.questions[1].prompt, summary: false });
  });

  it("säger ingen fråga från en guide som inte visas", () => {
    const { rerender } = render(<SajtagentAvatar variant="top" cube={cube()} />);
    act(() => setAlinaBuildVoiceLine("chat_2", alinaBuildQuestionLine(guide, 1)));
    rerender(<SajtagentAvatar variant="top" cube={cube()} />);
    expect(state.stage?.reply?.id).toBe("old");
  });
});
