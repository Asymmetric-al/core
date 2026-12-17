// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Map as MapView,
  MapControls,
} from "../../../../../../packages/ui/components/primitives/map";

const mapMocks = vi.hoisted(() => {
  function MapConstructor() {
    return {
      loaded: () => true,
      on: vi.fn(),
      off: vi.fn(),
      remove: vi.fn(),
      getStyle: () => ({ name: "positron" }),
      setStyle: vi.fn(),
      flyTo: vi.fn(),
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
    };
  }

  const Map = vi.fn(MapConstructor);

  return {
    Map,
    Marker: vi.fn(),
    Popup: vi.fn(),
    getWorkerUrl: vi.fn(() => "worker.js"),
    setWorkerUrl: vi.fn(),
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: jsdom has no WebGL renderer or map worker. Supply map readiness and control methods so accessible names, icons and loading state can be checked without fetching tiles.
vi.mock("maplibre-gl", () => ({
  GPUInitializationError: class extends Error {},
  Map: mapMocks.Map,
  Marker: mapMocks.Marker,
  Popup: mapMocks.Popup,
  getWorkerUrl: mapMocks.getWorkerUrl,
  setWorkerUrl: mapMocks.setWorkerUrl,
}));

afterEach(cleanup);

describe("MapControls labels", () => {
  it("names each control in sentence case and hides its decorative icon", async () => {
    render(
      <MapView>
        <MapControls />
      </MapView>,
    );

    for (const name of [
      "Zoom in",
      "Zoom out",
      "Find my location",
      "Toggle full screen",
    ]) {
      const button = await screen.findByRole("button", { name, exact: true });
      // The accessible name comes from aria-label, not only a hover title.
      expect(button.getAttribute("aria-label")).toBe(name);
      expect(button.getAttribute("title")).toBe(name);
      const icon = button.querySelector("svg");
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
    }
  });
});

function renderControls() {
  render(
    <MapView>
      <MapControls />
    </MapView>,
  );

  const result = mapMocks.Map.mock.results.at(-1);

  if (result?.type !== "return") {
    throw new Error("The map was not constructed.");
  }

  return result.value;
}

describe("Map status", () => {
  it("shows the loader before the map loads, and no loader once it has", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");

    const beforeLoad = renderToStaticMarkup(
      <MapView>
        <MapControls />
      </MapView>,
    );

    expect(beforeLoad).toContain("Loading Map");
    expect(beforeLoad).not.toContain("Zoom in");
    expect(beforeLoad).not.toContain("Unable to initialize the map");

    renderControls();

    await screen.findByRole("button", { name: "Zoom in" });
    expect(screen.queryByText("Loading Map")).toBeNull();
  });
});

describe("MapControls actions", () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, "geolocation");
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
  });

  it("zooms the map in and out", async () => {
    const instance = renderControls();

    fireEvent.click(await screen.findByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));

    expect(instance.zoomIn).toHaveBeenCalledOnce();
    expect(instance.zoomOut).toHaveBeenCalledOnce();
  });

  it("flies to the reported position when the browser offers geolocation", async () => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (
          report: (position: {
            coords: { longitude: number; latitude: number };
          }) => void,
        ) => {
          report({ coords: { longitude: 36.8, latitude: -1.3 } });
        },
      },
    });

    const instance = renderControls();

    fireEvent.click(
      await screen.findByRole("button", { name: "Find my location" }),
    );

    expect(instance.flyTo).toHaveBeenCalledWith({
      center: [36.8, -1.3],
      zoom: 14,
    });
  });

  it("does nothing, and throws nothing, when the browser offers no geolocation", async () => {
    const errors: string[] = [];

    const collect = (event: ErrorEvent) => {
      event.preventDefault();
      errors.push(event.message);
    };

    window.addEventListener("error", collect);

    const instance = renderControls();

    fireEvent.click(
      await screen.findByRole("button", { name: "Find my location" }),
    );
    window.removeEventListener("error", collect);

    expect(errors).toStrictEqual([]);
    expect(instance.flyTo).not.toHaveBeenCalled();
  });

  it("asks for full screen on the map container, and leaves it when already there", async () => {
    const container = document.createElement("div");
    const requestFullscreen = vi.fn(() => Promise.resolve());
    const exitFullscreen = vi.fn(() => Promise.resolve());

    Object.defineProperty(container, "requestFullscreen", {
      configurable: true,
      value: requestFullscreen,
    });
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: exitFullscreen,
    });

    const instance = renderControls();

    Object.defineProperty(instance, "getContainer", {
      configurable: true,
      value: () => container,
    });

    const toggle = await screen.findByRole("button", {
      name: "Toggle full screen",
    });

    fireEvent.click(toggle);

    expect(requestFullscreen).toHaveBeenCalledOnce();
    expect(exitFullscreen).not.toHaveBeenCalled();

    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: container,
    });
    fireEvent.click(toggle);

    expect(exitFullscreen).toHaveBeenCalledOnce();
    expect(requestFullscreen).toHaveBeenCalledOnce();
  });
});
