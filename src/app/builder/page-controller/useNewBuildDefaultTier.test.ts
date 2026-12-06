import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import { useNewBuildDefaultTier } from "./useNewBuildDefaultTier";

type Account = { diamonds: number; freeGenerationAvailable?: boolean; isAdmin?: boolean } | null;
type Props = {
  chatId: string | null;
  templateId?: string | null;
  buildMethod?: string | null;
  user: Account;
  isAuthInitialized?: boolean;
};

function useHarness({ chatId, templateId = null, buildMethod = null, user, isAuthInitialized = true }: Props) {
  const [selectedModelTier, setSelectedModelTier] = useState<ModelTier>("premium");
  const result = useNewBuildDefaultTier({
    chatId,
    templateId,
    buildMethod,
    user,
    isAuthInitialized,
    selectedModelTier,
    setSelectedModelTier,
  });
  return { selectedModelTier, setSelectedModelTier, ...result };
}

const paidOnly = (diamonds: number): Account => ({ diamonds, freeGenerationAvailable: false });

describe("useNewBuildDefaultTier (H19 D3)", () => {
  it("förväljer Hög när saldot räcker till Högs startkrav", () => {
    const { result } = renderHook(() => useHarness({ chatId: null, user: paidOnly(60) }));
    expect(result.current.selectedModelTier).toBe("premium");
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("förväljer den högsta nivå saldot räcker till", () => {
    const { result } = renderHook(() => useHarness({ chatId: null, user: paidOnly(20) }));
    expect(result.current.selectedModelTier).toBe("max");
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("förväljer Hög när den kostnadsfria genereringen finns kvar", () => {
    const { result } = renderHook(() =>
      useHarness({ chatId: null, user: { diamonds: 0, freeGenerationAvailable: true } }),
    );
    expect(result.current.selectedModelTier).toBe("premium");
  });

  it("förväljer Hög för kampanjbygget och för en gäst", () => {
    const campaign = renderHook(() =>
      useHarness({ chatId: null, buildMethod: "kostnadsfri", user: paidOnly(0) }),
    );
    expect(campaign.result.current.selectedModelTier).toBe("premium");
    const guest = renderHook(() => useHarness({ chatId: null, user: null }));
    expect(guest.result.current.selectedModelTier).toBe("premium");
    expect(guest.result.current.isNewBuildTierReady).toBe(true);
  });

  it("räknar en mall som fast drag följt av en ändring", () => {
    // 45 räcker inte till ett nytt bygge på Hög (60) men väl till mallen (10)
    // och en ändring på Hög (30).
    const template = renderHook(() =>
      useHarness({ chatId: null, templateId: "tmpl_1", user: paidOnly(45) }),
    );
    expect(template.result.current.selectedModelTier).toBe("premium");
    const freeform = renderHook(() => useHarness({ chatId: null, user: paidOnly(45) }));
    expect(freeform.result.current.selectedModelTier).toBe("max");
  });

  it("använder ett sparat konto direkt men är inte redo förrän kontot är hämtat", () => {
    const { result, rerender } = renderHook((props: Props) => useHarness(props), {
      initialProps: { chatId: null, user: paidOnly(20), isAuthInitialized: false },
    });
    expect(result.current.selectedModelTier).toBe("max");
    expect(result.current.isNewBuildTierReady).toBe(false);

    rerender({ chatId: null, user: paidOnly(20), isAuthInitialized: true });
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("väntar på kontot innan något förval sätts", () => {
    const { result } = renderHook(() =>
      useHarness({ chatId: null, user: null, isAuthInitialized: false }),
    );
    expect(result.current.selectedModelTier).toBe("premium");
    expect(result.current.isNewBuildTierReady).toBe(false);
  });

  it("ändrar aldrig kundens eget val, inte ens när saldot ändras", () => {
    const { result, rerender } = renderHook((props: Props) => useHarness(props), {
      initialProps: { chatId: null, user: paidOnly(100) },
    });
    expect(result.current.selectedModelTier).toBe("premium");
    act(() => result.current.setCustomerModelTier("ultra"));
    expect(result.current.selectedModelTier).toBe("ultra");

    rerender({ chatId: null, user: paidOnly(20) });
    expect(result.current.selectedModelTier).toBe("ultra");
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("rör inte en befintlig chatts nivå", () => {
    const { result } = renderHook(() => {
      const harness = useHarness({ chatId: "chat_1", user: paidOnly(20) });
      return harness;
    });
    expect(result.current.selectedModelTier).toBe("premium");
    act(() => result.current.setSelectedModelTier("pro"));
    expect(result.current.selectedModelTier).toBe("pro");
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("glömmer kundens val och sätter förvalet igen när byggaren går till ett nytt bygge", () => {
    const { result, rerender } = renderHook((props: Props) => useHarness(props), {
      initialProps: { chatId: null, user: paidOnly(20) } as Props,
    });
    act(() => result.current.setCustomerModelTier("pro"));
    rerender({ chatId: "chat_1", user: paidOnly(20) });
    expect(result.current.selectedModelTier).toBe("pro");

    // «Ny chatt» återställer nivån till konstanten innan chatten släpps.
    act(() => result.current.setSelectedModelTier("premium"));
    rerender({ chatId: null, user: paidOnly(20) });
    expect(result.current.selectedModelTier).toBe("max");
  });
});
