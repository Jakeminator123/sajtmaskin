import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { message: vi.fn() } }));

import type { ChatRunStatus } from "@/lib/hooks/useVersions";
import { useBuilderVersionNotices } from "./useBuilderVersionNotices";

const status = (overrides: Partial<ChatRunStatus> = {}): ChatRunStatus => ({
  status: "in_progress",
  statusReason: null,
  hasVersion: false,
  updatedAt: null,
  ...overrides,
});

// Bygge B2 på preview 2026-12-11: en deployment har inga lokala körloggar, så
// körstatusen läses som in_progress även när bygget redan avbrutits.
describe("useBuilderVersionNotices — chatt utan sparad version", () => {
  it("säger att versionen saknas när servern svarat utan version, oavsett körstatus", () => {
    const { result } = renderHook(() =>
      useBuilderVersionNotices({ versions: [], chatStatus: status() }),
    );
    expect(result.current.chatHasNoVersion).toBe(true);
    expect(result.current.versionlessAborted).toBe(false);
  });

  it("säger inget innan servern svarat", () => {
    const { result } = renderHook(() => useBuilderVersionNotices({ versions: [], chatStatus: null }));
    expect(result.current.chatHasNoVersion).toBe(false);
  });

  it("säger inget när chatten har en version", () => {
    const withVersion = renderHook(() =>
      useBuilderVersionNotices({ versions: [{ id: "ver_1" }], chatStatus: status({ hasVersion: true }) }),
    );
    expect(withVersion.result.current.chatHasNoVersion).toBe(false);
    const serverSaysVersion = renderHook(() =>
      useBuilderVersionNotices({ versions: [], chatStatus: status({ hasVersion: true }) }),
    );
    expect(serverSaysVersion.result.current.chatHasNoVersion).toBe(false);
  });
});
