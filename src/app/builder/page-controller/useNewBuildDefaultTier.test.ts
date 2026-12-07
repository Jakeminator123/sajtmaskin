import { act, renderHook, waitFor } from "@testing-library/react";
import { useCallback, useState } from "react";
import { describe, expect, it, vi } from "vitest";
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

const keepAccount = () => Promise.resolve();

function useHarness({ chatId, templateId = null, buildMethod = null, user, isAuthInitialized = true }: Props) {
  const [selectedModelTier, setSelectedModelTier] = useState<ModelTier>("premium");
  const result = useNewBuildDefaultTier({
    chatId,
    templateId,
    buildMethod,
    user,
    isAuthInitialized,
    refreshAccount: keepAccount,
    selectedModelTier,
    setSelectedModelTier,
  });
  return { selectedModelTier, setSelectedModelTier, ...result };
}

/**
 * Modell av auth-storen i byggaren: kontot hämtas när byggaren monteras
 * (`stale`) och ändras sedan bara när någon hämtar det igen (`fresh`).
 */
function useStoreHarness({ chatId, stale, fresh }: { chatId: string | null; stale: Account; fresh: Account }) {
  const [user, setUser] = useState<Account>(stale);
  const [selectedModelTier, setSelectedModelTier] = useState<ModelTier>("premium");
  const refreshAccount = useCallback(async () => setUser(fresh), [fresh]);
  const result = useNewBuildDefaultTier({
    chatId,
    templateId: null,
    buildMethod: null,
    user,
    isAuthInitialized: true,
    refreshAccount,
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

  it("glömmer kundens val och sätter förvalet igen när byggaren går till ett nytt bygge", async () => {
    const { result, rerender } = renderHook((props: Props) => useHarness(props), {
      initialProps: { chatId: null, user: paidOnly(20) } as Props,
    });
    act(() => result.current.setCustomerModelTier("pro"));
    rerender({ chatId: "chat_1", user: paidOnly(20) });
    expect(result.current.selectedModelTier).toBe("pro");

    // «Ny chatt» återställer nivån till konstanten innan chatten släpps.
    act(() => result.current.setSelectedModelTier("premium"));
    rerender({ chatId: null, user: paidOnly(20) });
    await waitFor(() => expect(result.current.selectedModelTier).toBe("max"));
  });

  it("räknar förvalet på ett nyhämtat konto efter ett bygge, inte på storens gamla saldo", async () => {
    // Nytt konto: 49 credits och gratisbygget kvar. Första bygget går gratis på
    // Hög, men storen säger fortfarande att gratisbygget finns kvar.
    const stale: Account = { diamonds: 49, freeGenerationAvailable: true };
    const fresh = paidOnly(49);
    const { result, rerender } = renderHook(useStoreHarness, {
      initialProps: { chatId: null as string | null, stale, fresh },
    });
    expect(result.current.selectedModelTier).toBe("premium");
    rerender({ chatId: "chat_1", stale, fresh });

    // «Ny»: utan nyhämtat konto blev förvalet Hög och starten stoppades (60 > 49).
    rerender({ chatId: null, stale, fresh });
    expect(result.current.isNewBuildTierReady).toBe(false);
    await waitFor(() => expect(result.current.selectedModelTier).toBe("max"));
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("hämtar kontot igen och sätter förvalet när kunden trycker «Ny» i en tom byggare", async () => {
    const refreshAccount = vi.fn(() => Promise.resolve());
    const { result } = renderHook(() => {
      const [selectedModelTier, setSelectedModelTier] = useState<ModelTier>("premium");
      const hook = useNewBuildDefaultTier({
        chatId: null,
        templateId: null,
        buildMethod: null,
        user: paidOnly(49),
        isAuthInitialized: true,
        refreshAccount,
        selectedModelTier,
        setSelectedModelTier,
      });
      return { selectedModelTier, setSelectedModelTier, ...hook };
    });
    expect(result.current.selectedModelTier).toBe("max");
    act(() => result.current.setCustomerModelTier("pro"));

    // resetToNewChat skriver konstanten (Hög) och ber hooken om ett nytt förval.
    act(() => {
      result.current.setSelectedModelTier("premium");
      result.current.resetNewBuildTier();
    });
    await waitFor(() => expect(result.current.selectedModelTier).toBe("max"));
    expect(result.current.isNewBuildTierReady).toBe(true);
    expect(refreshAccount).toHaveBeenCalledTimes(1);
  });
});
