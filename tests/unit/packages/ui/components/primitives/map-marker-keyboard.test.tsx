// @vitest-environment jsdom

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";

import {
  Map as MapView,
  MapMarker,
  MarkerContent,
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
    };
  }

  const Map = vi.fn(MapConstructor);

  function MarkerConstructor(options: { element: HTMLElement }) {
    const marker = {
      setLngLat: () => marker,
      addTo: () => {
        document.body.append(options.element);

        return marker;
      },
      remove: () => options.element.remove(),
    };

    return marker;
  }

  const Marker = vi.fn(MarkerConstructor);

  return {
    Map,
    Marker,
    Popup: vi.fn(),
    getWorkerUrl: vi.fn(() => "worker.js"),
    setWorkerUrl: vi.fn(),
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Keyboard tests need MapLibre to attach the supplied marker element to the DOM without a WebGL canvas, workers or remote map tiles.
vi.mock("maplibre-gl", () => ({
  GPUInitializationError: class extends Error {},
  Map: mapMocks.Map,
  Marker: mapMocks.Marker,
  Popup: mapMocks.Popup,
  getWorkerUrl: mapMocks.getWorkerUrl,
  setWorkerUrl: mapMocks.setWorkerUrl,
}));

afterEach(cleanup);

async function markerElement() {
  return await waitFor(() => {
    const element = document.querySelector(".map-marker-container");
    expect(element).not.toBeNull();
    assert.instanceOf(element, HTMLElement);

    return element;
  });
}

describe("MapMarker keyboard support", () => {
  it("makes a labelled, clickable marker a focusable button that Enter and Space activate", async () => {
    const onClick = vi.fn<() => void>();
    render(
      <MapView>
        <MapMarker
          longitude={1}
          latitude={2}
          label="Edit Lima clinic"
          onClick={onClick}
        >
          <MarkerContent />
        </MapMarker>
      </MapView>,
    );

    const marker = await markerElement();
    expect(marker.style.cursor).toBe("pointer");
    expect(marker.getAttribute("role")).toBe("button");
    expect(marker.getAttribute("tabindex")).toBe("0");
    expect(marker.getAttribute("aria-label")).toBe("Edit Lima clinic");

    fireEvent.keyDown(marker, { key: "Enter" });
    fireEvent.keyDown(marker, { key: " " });
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("leaves a marker without a click handler out of the tab order", async () => {
    render(
      <MapView>
        <MapMarker longitude={1} latitude={2} label="Lima clinic">
          <MarkerContent />
        </MapMarker>
      </MapView>,
    );

    const marker = await markerElement();
    expect(marker.style.cursor).toBe("");
    expect(marker.getAttribute("role")).toBeNull();
    expect(marker.getAttribute("tabindex")).toBeNull();
  });
});
