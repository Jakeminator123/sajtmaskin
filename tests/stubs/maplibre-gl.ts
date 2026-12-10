import { vi } from "vitest";

export const mapTest = {
  construct: vi.fn(),
  setLngLat: vi.fn(),
  setDOMContent: vi.fn(),
  remove: vi.fn(),
  handlers: new globalThis.Map<string, (event?: unknown) => void>(),
};

export const getVersion = () => "6";
export const setWorkerUrl = vi.fn();

export class Map {
  constructor(options: unknown) {
    mapTest.construct(options);
  }

  addControl(_control: NavigationControl, _position: string) {}

  on(name: string, handler: (event?: unknown) => void) {
    mapTest.handlers.set(name, handler);
  }

  remove() {
    mapTest.remove();
  }
}

export class NavigationControl {
  constructor(_options: { showCompass: boolean }) {}
}

export class Marker {
  setLngLat(coords: [number, number]) {
    mapTest.setLngLat(coords);
    return this;
  }

  setPopup(_popup: Popup) {
    return this;
  }

  addTo(_map: Map) {}
}

export class Popup {
  constructor(_options: { offset: number; closeButton: boolean }) {}

  setDOMContent(content: HTMLElement) {
    mapTest.setDOMContent(content.textContent);
    return this;
  }
}
