import { expect, it, vi } from "vitest";
import { createKeyer } from "../../../public/video/alina/presenter-v2/SCEN/keyer.js";

it("removes weak green spill without making blonde hair, skin or navy fabric transparent", () => {
  const pixels = [
    [193, 163, 112, 255], [204, 157, 131, 255], [22, 28, 45, 255],
    [100, 108, 85, 255], [100, 150, 80, 255], [60, 158, 48, 255],
    [164, 162, 94, 255], // Yellow-green reflection on the moving fingertip.
  ];
  const data = new Uint8ClampedArray(pixels.flat());
  const context = {
    clearRect: vi.fn(), drawImage: vi.fn(), putImageData: vi.fn(),
    getImageData: () => ({ data }),
  };
  const canvas = {
    width: pixels.length, height: 1, clientWidth: pixels.length, clientHeight: 1,
    getContext: (type: string) => type === "2d" ? context : null,
  };
  vi.stubGlobal("devicePixelRatio", 1);
  try {
    createKeyer(canvas)({ videoWidth: pixels.length, videoHeight: 1 });
    expect(context.putImageData).toHaveBeenCalledOnce();
    const output = pixels.map((_, i) => Array.from(data.slice(i * 4, i * 4 + 4)));
    expect(output.slice(0, 3)).toEqual(pixels.slice(0, 3));
    const [faint, edge, screen, reflection] = output.slice(3);
    expect(faint[1]).toBeLessThanOrEqual(faint[0]);
    expect(faint[3]).toBe(255);
    expect(edge[1]).toBeLessThanOrEqual(edge[0]);
    expect(edge[3]).toBeGreaterThan(0);
    expect(edge[3]).toBeLessThan(255);
    expect(screen[3]).toBe(0);
    expect(reflection[1]).toBeLessThan(151);
    expect(reflection[3]).toBe(255);
  } finally {
    vi.unstubAllGlobals();
  }
});
