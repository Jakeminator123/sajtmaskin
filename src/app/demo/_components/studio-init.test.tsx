import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialVersion } from "../_lib/mock-data";
import { deliveryDraftKey } from "../_lib/studio-order";
import { saveSketch } from "../_lib/studio-storage";
import { StudioInit } from "./studio-init";

const controls = vi.hoisted(() => ({ replace: vi.fn(), streaming: false, live: false, release: "candidate", verification: "pending" }));
const router = { replace: controls.replace };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams({ project: "bank", source: "guided-init", chatId: "chat" }),
}));
vi.mock("@/app/builder/useBuilderPageController", () => ({
  useBuilderPageController: () => ({
    chatId: "chat", activeVersionId: "first", previewLifecycle: controls.live ? "live" : "building",
    isAnyStreaming: controls.streaming, currentPreviewUrl: "/preview/first",
    effectiveVersionsList: [{ id: "row-first", versionId: "first", releaseState: controls.release, verificationState: controls.verification }],
  }),
}));
beforeEach(() => {
  sessionStorage.clear();
  controls.replace.mockClear();
  Object.assign(controls, { streaming: false, live: false, release: "candidate", verification: "pending" });
});
describe("kundens skiss under första init", () => {
  it("behåller rätt skiss även med en previewadress tills versionen är promoverad, godkänd och live", () => {
    saveSketch(deliveryDraftKey("bank"), createInitialVersion("En sajt som heter Bankkollen", "auto"), "site");
    const view = render(<StudioInit project="bank" />);
    expect(screen.getByRole("heading", { name: "Bankkollen" })).toBeTruthy();
    expect(controls.replace).not.toHaveBeenCalled();
    Object.assign(controls, { live: true, release: "promoted", verification: "failed" });
    view.rerender(<StudioInit project="bank" />);
    expect(screen.getByText("Bygget behöver din hjälp")).toBeTruthy();
    expect(controls.replace).not.toHaveBeenCalled();
    Object.assign(controls, { verification: "passed", streaming: true });
    view.rerender(<StudioInit project="bank" />);
    expect(controls.replace).not.toHaveBeenCalled();
    controls.streaming = false;
    view.rerender(<StudioInit project="bank" />);
    expect(controls.replace).toHaveBeenCalledWith("/builder?project=bank&source=guided-init&chatId=chat");
  });
  it("visar bara det öppnade projektets lokala skiss", () => {
    saveSketch(deliveryDraftKey("annan"), createInitialVersion("En sajt som heter Annat", "auto"), "site");
    render(<StudioInit project="bank" />);
    expect(screen.queryByRole("heading", { name: "Annat" })).toBeNull();
  });
});
