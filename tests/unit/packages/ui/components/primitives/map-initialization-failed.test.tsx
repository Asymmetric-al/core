// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Map as MapView,
  MapControls,
  MapLegend,
  MapStyleToggle,
} from "../../../../../../packages/ui/components/primitives/map";

const mapMocks = vi.hoisted(() => {
  class GPUInitializationError extends Error {
    constructor(message = "Failed to initialize WebGL") {
      super(message);
      this.name = "GPUInitializationError";
    }
  }

  function MapConstructor() {
    throw new GPUInitializationError(
      "Failed to initialize WebGL: check that WebGL2 is supported",
    );
  }

  const Map = vi.fn(MapConstructor);

  return {
    GPUInitializationError,
    Map,
    Marker: vi.fn(),
    Popup: vi.fn(),
    getWorkerUrl: vi.fn(() => ""),
    setWorkerUrl: vi.fn(),
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The fallback must receive MapLibre's GPU initialization exception from the constructor before a worker or tile request can start in jsdom.
vi.mock("maplibre-gl", () => ({
  GPUInitializationError: mapMocks.GPUInitializationError,
  Map: mapMocks.Map,
  Marker: mapMocks.Marker,
  Popup: mapMocks.Popup,
  getWorkerUrl: mapMocks.getWorkerUrl,
  setWorkerUrl: mapMocks.setWorkerUrl,
}));

beforeEach(() => {
  mapMocks.Map.mockClear();
  mapMocks.setWorkerUrl.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderFailedMap() {
  return render(
    <MapView>
      <p>map children</p>
      <MapControls />
      <MapStyleToggle />
      <MapLegend title="Legend">
        <span>Global Workers</span>
      </MapLegend>
    </MapView>,
  );
}

describe("Map GPU initialization failure", () => {
  it("surfaces constructor GPUInitializationError instead of a loaded empty map", async () => {
    renderFailedMap();

    expect(mapMocks.Map).toHaveBeenCalledWith(expect.any(Object));
    expect(mapMocks.Map.mock.results[0]?.type).toBe("throw");
    expect(mapMocks.Map.mock.results[0]?.value).toBeInstanceOf(
      mapMocks.GPUInitializationError,
    );

    const fallback = await screen.findByRole("alert");
    expect(fallback.textContent).toMatch(/unable to initialize the map/i);
    expect(fallback.textContent).toMatch(/webgl2/i);

    await waitFor(() => {
      expect(screen.queryByText("Loading Map")).toBeNull();
    });
    expect(screen.queryByText("map children")).toBeNull();
  });

  it("does not mount inert map-only controls when the map is absent", async () => {
    renderFailedMap();

    await screen.findByRole("alert");

    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Zoom out" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Find my location" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Toggle full screen" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Toggle map theme" }),
    ).toBeNull();
    expect(screen.queryByText("Legend")).toBeNull();
    expect(screen.queryByText("Global Workers")).toBeNull();
  });
});
