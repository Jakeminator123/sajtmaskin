import { act, renderHook, waitFor } from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore, type AuthUser } from "@/lib/auth/auth-store";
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

// Harnessen startar på Hög, så att ett förval som sätts syns som en ändring.
describe("useNewBuildDefaultTier (H19 D3, Mellan som förval 2026-12-10)", () => {
  it("förväljer Mellan även när saldot räcker till Högs startkrav", () => {
    const { result } = renderHook(() => useHarness({ chatId: null, user: paidOnly(60) }));
    expect(result.current.selectedModelTier).toBe("max");
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("sänker till Låg när saldot inte räcker till Mellan", () => {
    const { result } = renderHook(() => useHarness({ chatId: null, user: paidOnly(11) }));
    expect(result.current.selectedModelTier).toBe("pro");
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("förväljer Mellan när den kostnadsfria genereringen finns kvar", () => {
    const { result } = renderHook(() =>
      useHarness({ chatId: null, user: { diamonds: 0, freeGenerationAvailable: true } }),
    );
    expect(result.current.selectedModelTier).toBe("max");
  });

  it("förväljer Mellan för kampanjbygget och för en gäst", () => {
    const campaign = renderHook(() =>
      useHarness({ chatId: null, buildMethod: "kostnadsfri", user: paidOnly(0) }),
    );
    expect(campaign.result.current.selectedModelTier).toBe("max");
    const guest = renderHook(() => useHarness({ chatId: null, user: null }));
    expect(guest.result.current.selectedModelTier).toBe("max");
    expect(guest.result.current.isNewBuildTierReady).toBe(true);
  });

  it("räknar en mall som fast drag följt av en ändring", () => {
    // 17 räcker till ett nytt bygge på Mellan (12), men efter mallen (10) finns
    // 7 kvar: för lite för en ändring på Mellan (8), nog för Låg (6).
    const template = renderHook(() =>
      useHarness({ chatId: null, templateId: "tmpl_1", user: paidOnly(17) }),
    );
    expect(template.result.current.selectedModelTier).toBe("pro");
    const freeform = renderHook(() => useHarness({ chatId: null, user: paidOnly(17) }));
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
    expect(result.current.selectedModelTier).toBe("max");
    act(() => result.current.setCustomerModelTier("ultra"));
    expect(result.current.selectedModelTier).toBe("ultra");

    rerender({ chatId: null, user: paidOnly(20) });
    expect(result.current.selectedModelTier).toBe("ultra");
    expect(result.current.isNewBuildTierReady).toBe(true);
  });

  it("rör inte en befintlig chatts nivå, inte heller en sparad Hög", () => {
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
    act(() => result.current.setCustomerModelTier("premium"));
    rerender({ chatId: "chat_1", user: paidOnly(20) });
    expect(result.current.selectedModelTier).toBe("premium");

    // «Ny chatt» återställer nivån till konstanten (Mellan) innan chatten släpps.
    act(() => result.current.setSelectedModelTier("max"));
    rerender({ chatId: null, user: paidOnly(11) });
    await waitFor(() => expect(result.current.selectedModelTier).toBe("pro"));
  });

  it("räknar förvalet på ett nyhämtat konto efter ett bygge, inte på storens gamla saldo", async () => {
    // Nytt konto: 11 credits och gratisbygget kvar. Första bygget går gratis på
    // Mellan, men storen säger fortfarande att gratisbygget finns kvar.
    const stale: Account = { diamonds: 11, freeGenerationAvailable: true };
    const fresh = paidOnly(11);
    const { result, rerender } = renderHook(useStoreHarness, {
      initialProps: { chatId: null as string | null, stale, fresh },
    });
    expect(result.current.selectedModelTier).toBe("max");
    rerender({ chatId: "chat_1", stale, fresh });

    // «Ny»: utan nyhämtat konto blev förvalet Mellan och starten stoppades (12 > 11).
    rerender({ chatId: null, stale, fresh });
    expect(result.current.isNewBuildTierReady).toBe(false);
    await waitFor(() => expect(result.current.selectedModelTier).toBe("pro"));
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
        user: paidOnly(11),
        isAuthInitialized: true,
        refreshAccount,
        selectedModelTier,
        setSelectedModelTier,
      });
      return { selectedModelTier, setSelectedModelTier, ...hook };
    });
    expect(result.current.selectedModelTier).toBe("pro");
    act(() => result.current.setCustomerModelTier("premium"));

    // resetToNewChat skriver konstanten (Mellan) och ber hooken om ett nytt förval.
    act(() => {
      result.current.setSelectedModelTier("max");
      result.current.resetNewBuildTier();
    });
    await waitFor(() => expect(result.current.selectedModelTier).toBe("pro"));
    expect(result.current.isNewBuildTierReady).toBe(true);
    expect(refreshAccount).toHaveBeenCalledTimes(1);
  });
});

/**
 * Byggaren med den riktiga auth-storen: kontot och hämtningen kommer därifrån,
 * som i `useBuilderPageController`. Hämtningen vid «Ny» får aldrig logga ut
 * kunden på ett tillfälligt fel (mobil med svajigt nät).
 */
describe("useNewBuildDefaultTier med auth-storen (H19, svajigt nät)", () => {
  const signedIn: AuthUser = {
    id: "user_1",
    email: null,
    name: null,
    image: null,
    diamonds: 11,
    freeGenerationAvailable: false,
    provider: "email",
    github_username: null,
    github_connected: false,
  };

  function useAuthStoreHarness() {
    const user = useAuthStore((state) => state.user);
    const isInitialized = useAuthStore((state) => state.isInitialized);
    const refreshAccount = useAuthStore((state) => state.refreshAccount);
    const [selectedModelTier, setSelectedModelTier] = useState<ModelTier>("premium");
    const hook = useNewBuildDefaultTier({
      chatId: null,
      templateId: null,
      buildMethod: null,
      user,
      isAuthInitialized: isInitialized,
      refreshAccount,
      selectedModelTier,
      setSelectedModelTier,
    });
    return { user, selectedModelTier, setSelectedModelTier, ...hook };
  }

  /** «Ny» i byggaren: konstanten (Mellan) skrivs och hooken hämtar kontot igen. */
  async function pressNew(result: { current: ReturnType<typeof useAuthStoreHarness> }) {
    act(() => {
      result.current.setSelectedModelTier("max");
      result.current.resetNewBuildTier();
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/auth/me"));
    await waitFor(() => expect(result.current.isNewBuildTierReady).toBe(true));
  }

  beforeEach(() => {
    useAuthStore.setState({ user: signedIn, guest: null, isLoading: false, isInitialized: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ user: null, guest: null, isLoading: true, isInitialized: false });
  });

  it("behåller kunden inloggad och räknar förvalet på senast kända kontot vid 5xx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ success: false, error: "Kunde inte hämta användarinformation." }, { status: 500 }),
      ),
    );
    const { result } = renderHook(useAuthStoreHarness);
    expect(result.current.selectedModelTier).toBe("pro");

    await pressNew(result);

    expect(useAuthStore.getState().user).toEqual(signedIn);
    expect(result.current.user).toEqual(signedIn);
    // 11 credits räcker till Låg (10) men inte till Mellan (12).
    expect(result.current.selectedModelTier).toBe("pro");
  });

  it("behåller kunden inloggad och räknar förvalet på senast kända kontot vid nätverksfel", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const { result } = renderHook(useAuthStoreHarness);
    expect(result.current.selectedModelTier).toBe("pro");

    await pressNew(result);

    expect(useAuthStore.getState().user).toEqual(signedIn);
    expect(result.current.selectedModelTier).toBe("pro");
  });

  it.each([
    {
      name: "401",
      response: () => Response.json({ success: false }, { status: 401 }),
    },
    {
      name: "authenticated: false",
      response: () =>
        Response.json({ success: true, authenticated: false, user: null, guest: null }),
    },
  ])("loggar ut kunden vid ett uttryckligt besked ($name)", async ({ response }) => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const { result } = renderHook(useAuthStoreHarness);
    expect(result.current.selectedModelTier).toBe("pro");

    await pressNew(result);

    expect(useAuthStore.getState().user).toBeNull();
    // Inget känt konto: förvalet blir Mellan och grinden visar vad som krävs.
    expect(result.current.selectedModelTier).toBe("max");
  });
});
