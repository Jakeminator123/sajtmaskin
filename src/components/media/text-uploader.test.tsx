import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TextUploader } from "./text-uploader";

describe("TextUploader", () => {
  it("skickar förhandsvisad filtext först efter ett uttryckligt byggval", async () => {
    const onContentReady = vi.fn();
    const { container } = render(<TextUploader isOpen onClose={vi.fn()} onContentReady={onContentReady} />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input!, { target: { files: [new File(["Vi öppnar klockan 9."], "oppettider.txt", {
      type: "text/plain",
    })] } });

    const build = await screen.findByRole("button", { name: "Bygg med filtexten" });
    expect(onContentReady).not.toHaveBeenCalled();
    fireEvent.click(build);
    expect(onContentReady).toHaveBeenCalledExactlyOnceWith("Vi öppnar klockan 9.", "oppettider.txt");
  });
});
