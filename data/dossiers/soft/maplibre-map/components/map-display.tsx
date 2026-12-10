"use client";

import { useEffect, useRef, useState } from "react";
import "maplibre-gl/dist/maplibre-gl.css";

export interface MapLocation {
  name?: string;
  address?: string;
  description?: string;
  /** MapLibre uses longitude first, then latitude. */
  lng?: number;
  lat?: number;
}

export interface MapMarker extends MapLocation {
  name: string;
  lng: number;
  lat: number;
}

export interface MapDisplayProps {
  /** Map center as [lng, lat]. Defaults to the first location with coordinates. */
  center?: [number, number];
  /** Initial zoom level. 12-15 suits a city/neighborhood view. */
  zoom?: number;
  /** Customer locations. Entries without coordinates are rendered as text. */
  markers?: MapLocation[];
  /** Accessible label + fallback heading, e.g. "Hitta till butiken". */
  title?: string;
  className?: string;
}

const INITIAL_LOAD_TIMEOUT_MS = 12_000;
const DEFAULT_MARKERS: MapLocation[] = [];

/** Swedish texts for MapLibre's own controls and the scroll hint. */
const SWEDISH_LOCALE: Record<string, string> = {
  "AttributionControl.ToggleAttribution": "Visa eller dölj källor",
  "AttributionControl.MapFeedback": "Lämna synpunkter på kartan",
  "Map.Title": "Karta",
  "Marker.Title": "Kartmarkör",
  "NavigationControl.ResetBearing": "Dra för att vrida kartan, klicka för att återställa norr",
  "NavigationControl.ZoomIn": "Zooma in",
  "NavigationControl.ZoomOut": "Zooma ut",
  "Popup.Close": "Stäng",
  "CooperativeGesturesHandler.WindowsHelpText": "Håll Ctrl och scrolla för att zooma kartan",
  "CooperativeGesturesHandler.MacHelpText": "Håll ⌘ och scrolla för att zooma kartan",
  "CooperativeGesturesHandler.MobileHelpText": "Använd två fingrar för att flytta kartan",
};

/** MapLibre tags the errors and data events that belong to one tile with `tile`. */
function tileOf(event: unknown): { state?: unknown } | null {
  if (!event || typeof event !== "object" || !("tile" in event)) return null;
  const { tile } = event as { tile?: unknown };
  return tile && typeof tile === "object" ? (tile as { state?: unknown }) : null;
}

function hasCoordinates(location: MapLocation): location is MapLocation & { lng: number; lat: number } {
  const { lng, lat } = location;
  return typeof lng === "number" && Number.isFinite(lng) && Math.abs(lng) <= 180
    && typeof lat === "number" && Number.isFinite(lat) && Math.abs(lat) <= 90;
}

/**
 * Interactive map on MapLibre GL + OpenFreeMap vector tiles. No API key and
 * no account required, so the map is fully functional in preview and stays
 * free in production. The map library loads lazily inside useEffect (SSR-safe
 * by construction) and the component degrades to a readable location list if
 * tiles or WebGL are unavailable.
 */
export function MapDisplay({
  center,
  zoom = 13,
  markers = DEFAULT_MARKERS,
  title = "Karta",
  className,
}: MapDisplayProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  // Remount with a new key to replace the mount-time locations and map view.
  const [initial] = useState(() => {
    const pins = markers.filter(hasCoordinates);
    const firstPin = pins[0];
    const firstPinCenter: [number, number] | undefined = firstPin
      ? [firstPin.lng, firstPin.lat]
      : undefined;
    return { center: center ?? firstPinCenter, zoom, pins, markers };
  });
  const mapCenter = initial.center;

  useEffect(() => {
    if (!mapCenter) return;
    let cancelled = false;
    let initialLoadSettled = false;
    let tilesLoaded = 0;
    let tilesFailed = 0;
    let map: import("maplibre-gl").Map | null = null;
    const showAddressFallback = () => {
      if (cancelled || initialLoadSettled) return;
      initialLoadSettled = true;
      window.clearTimeout(initialLoadTimeout);
      map?.remove();
      map = null;
      setStatus("error");
    };
    const initialLoadTimeout = window.setTimeout(showAddressFallback, INITIAL_LOAD_TIMEOUT_MS);

    (async () => {
      try {
        // Namespace import on purpose: maplibre-gl v6 removed the default
        // export from its ESM build, so `.default` is undefined at runtime
        // (and a TS2339 at typecheck). The classes are named exports.
        const maplibregl = await import("maplibre-gl");
        const el = containerRef.current;
        if (cancelled || initialLoadSettled || !el) return;
        // MapLibre v6's ESM worker is not emitted correctly by either Next.js
        // bundler. The exact installed npm version is immutable on jsDelivr,
        // and its sibling shared module resolves beside it there. This needs
        // `worker-src blob:` when the generated site sets a strict CSP.
        maplibregl.setWorkerUrl(
          `https://cdn.jsdelivr.net/npm/maplibre-gl@${maplibregl.getVersion()}/dist/maplibre-gl-worker.mjs`,
        );

        const mapInstance = new maplibregl.Map({
          container: el,
          // OpenFreeMap: key-free, account-free vector tiles.
          style: "https://tiles.openfreemap.org/styles/liberty",
          center: mapCenter,
          zoom: initial.zoom,
          // Require ctrl/cmd + scroll (two fingers on touch) so an embedded
          // map never hijacks page scrolling.
          cooperativeGestures: true,
          attributionControl: { compact: true },
          locale: SWEDISH_LOCALE,
        });
        map = mapInstance;
        mapInstance.addControl(
          new maplibregl.NavigationControl({ showCompass: false }),
          "top-right",
        );

        for (const marker of initial.pins) {
          const pin = new maplibregl.Marker().setLngLat([marker.lng, marker.lat]);
          const content = document.createElement("div");
          if (marker.name) {
            const heading = document.createElement("strong");
            heading.textContent = marker.name;
            content.append(heading);
          }
          for (const line of [marker.address, marker.description]) {
            if (!line) continue;
            const detail = document.createElement("div");
            detail.textContent = line;
            content.append(detail);
          }
          if (content.hasChildNodes()) {
            pin.setPopup(new maplibregl.Popup({ offset: 24, closeButton: false }).setDOMContent(content));
          }
          pin.addTo(mapInstance);
        }

        mapInstance.on("data", (event: unknown) => {
          if (tileOf(event)?.state === "loaded") tilesLoaded += 1;
        });
        mapInstance.on("load", () => {
          if (cancelled || initialLoadSettled) return;
          // A failed tile counts as done for `load`; if not one tile loaded, the map is empty.
          if (tilesFailed > 0 && tilesLoaded === 0) {
            showAddressFallback();
            return;
          }
          initialLoadSettled = true;
          window.clearTimeout(initialLoadTimeout);
          setStatus("ready");
        });
        // One failed tile leaves a gap, not a broken map: wait for `load`. Errors
        // without a tile (style, worker, WebGL) show the address list at once. A
        // map that already rendered stays usable on later errors.
        mapInstance.on("error", (event: unknown) => {
          if (tileOf(event)) {
            tilesFailed += 1;
            return;
          }
          showAddressFallback();
        });
      } catch {
        showAddressFallback();
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(initialLoadTimeout);
      map?.remove();
    };
  }, [initial, mapCenter]);

  const showMap = Boolean(mapCenter) && status !== "error";
  const list = initial.markers.filter((location) =>
    (!showMap || !hasCoordinates(location)) && (location.name || location.address || location.description));
  if (!showMap && !list.length && status !== "error") return null;

  return (
    <div
      role="region"
      aria-label={title}
      className={["relative overflow-hidden rounded-lg border border-border", className ?? ""]
        .join(" ")
        .trim()}
    >
      {showMap && (
        <div className="relative">
          {status === "loading" && (
            <div aria-hidden="true" className="absolute inset-0 z-10 animate-pulse bg-muted" />
          )}
          <div ref={containerRef} className="h-[360px] w-full md:h-[420px]" />
        </div>
      )}
      {(list.length > 0 || status === "error") && (
        <div className="bg-muted/40 p-4 text-sm">
          <p className="font-medium text-foreground">{title}</p>
          {list.length > 0 && (
            <ul className="mt-2 space-y-1 text-muted-foreground">
              {list.map((location, index) => (
                <li key={index}>
                  {location.name && <span className="text-foreground">{location.name}</span>}
                  {location.address && <div>{location.address}</div>}
                  {location.description && <div>{location.description}</div>}
                </li>
              ))}
            </ul>
          )}
          {status === "error" && <p className="mt-2 text-xs">Kartan kunde inte laddas just nu.</p>}
        </div>
      )}
    </div>
  );
}
