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

  it("keeps the map when a single tile fails before load", async () => {
    render(<MapDisplay markers={[legacyMarker]} />);
    await waitFor(() => expect(map.handlers.has("load")).toBe(true));

    act(() => {
      map.handlers.get("data")?.({ dataType: "source", tile: { state: "loaded" } });
      map.handlers.get("error")?.({ error: new Error("503"), tile: { state: "errored" } });
      map.handlers.get("data")?.({ dataType: "source", tile: { state: "loaded" } });
    });
    expect(screen.queryByText("Kartan kunde inte laddas just nu.")).toBeNull();
    act(() => map.handlers.get("load")?.());

    expect(screen.queryByText("Kartan kunde inte laddas just nu.")).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(map.remove).not.toHaveBeenCalled();
  });

  it("shows the addresses when every tile failed by the time the map loads", async () => {
    render(<MapDisplay markers={[legacyMarker]} />);
    await waitFor(() => expect(map.handlers.has("load")).toBe(true));

    act(() => {
      map.handlers.get("error")?.({ error: new Error("blocked"), tile: { state: "errored" } });
      map.handlers.get("error")?.({ error: new Error("blocked"), tile: { state: "errored" } });
    });
    expect(screen.queryByText("Kartan kunde inte laddas just nu.")).toBeNull();
    act(() => map.handlers.get("load")?.());

    expect(screen.getByText("Kartan kunde inte laddas just nu.")).toBeTruthy();
    expect(map.remove).toHaveBeenCalledTimes(1);
  });

  it("gives MapLibre Swedish texts for the scroll hint and controls", async () => {
    render(<MapDisplay markers={[legacyMarker]} />);
    await waitFor(() => expect(map.construct).toHaveBeenCalled());

    const { locale } = map.construct.mock.calls[0][0] as { locale?: Record<string, string> };
    expect(locale?.["CooperativeGesturesHandler.WindowsHelpText"]).toBe("Håll Ctrl och scrolla för att zooma kartan");
    expect(locale?.["CooperativeGesturesHandler.MacHelpText"]).toBe("Håll ⌘ och scrolla för att zooma kartan");
    expect(locale?.["CooperativeGesturesHandler.MobileHelpText"]).toBe("Använd två fingrar för att flytta kartan");
    expect(locale?.["NavigationControl.ZoomIn"]).toBe("Zooma in");
    expect(locale?.["NavigationControl.ZoomOut"]).toBe("Zooma ut");
  });
});
