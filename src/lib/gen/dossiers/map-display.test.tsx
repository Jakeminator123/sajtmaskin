import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MapDisplay, type MapMarker } from "../../../../data/dossiers/soft/maplibre-map/components/map-display";
import { mapTest as map } from "../../../../tests/stubs/maplibre-gl";

const legacyMarker: MapMarker = {
  name: "Kajbordet",
  lng: 18.0732,
  lat: 59.3365,
  description: "Kungsgatan 1, Stockholm",
};
const unpinnedAddress = { address: "Hamnvägen 4, Umeå" };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  map.handlers.clear();
});

describe("MapDisplay customer locations", () => {
  it("renders no default location or map", async () => {
    const { container } = render(<MapDisplay />);
    await act(async () => {});

    expect(container.childElementCount).toBe(0);
    expect(map.construct).not.toHaveBeenCalled();
  });

  it("shows a real address without requiring coordinates or constructing a map", async () => {
    render(<MapDisplay markers={[unpinnedAddress, { address: "Markvägen 2, Umeå", lng: 20 }]} />);
    await act(async () => {});

    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      unpinnedAddress.address,
      "Markvägen 2, Umeå",
    ]);
    expect(map.construct).not.toHaveBeenCalled();
    expect(screen.queryByText("Kartan kunde inte laddas just nu.")).toBeNull();
  });

  it("uses the legacy pin and keeps unpinned addresses visible while the map loads", async () => {
    render(<MapDisplay markers={[unpinnedAddress, legacyMarker]} />);
    await waitFor(() => expect(map.handlers.has("load")).toBe(true));
    act(() => map.handlers.get("load")?.());

    expect(map.construct).toHaveBeenCalledWith(expect.objectContaining({ center: [18.0732, 59.3365] }));
    expect(map.setLngLat.mock.calls).toEqual([[[18.0732, 59.3365]]]);
    expect(map.setDOMContent).toHaveBeenCalledWith("KajbordetKungsgatan 1, Stockholm");
    expect(screen.getByRole("listitem").textContent).toBe(unpinnedAddress.address);
  });

  it("shows the supplied locations and addresses if the map fails to load", async () => {
    const otherPin = { address: "Storgatan 2, Umeå", lng: 20.265, lat: 63.826 };
    render(<MapDisplay markers={[legacyMarker, unpinnedAddress, otherPin]} />);
    await waitFor(() => expect(map.handlers.has("error")).toBe(true));
    act(() => map.handlers.get("error")?.());

    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      legacyMarker.name + legacyMarker.description,
      unpinnedAddress.address,
      otherPin.address,
    ]);
    expect(screen.getByText("Kartan kunde inte laddas just nu.")).toBeTruthy();
    expect(map.remove).toHaveBeenCalledTimes(1);
  });
});
