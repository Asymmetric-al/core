import { describe, expect, it } from "vitest";
import {
  locationBounds,
  groupPins,
} from "../../../../../../apps/admin/features/mission-control/locations/location-map";

describe("Location overview", () => {
  it("keeps the short path across the date line", () => {
    expect(
      locationBounds([
        { lng: -179, lat: -23 },
        { lng: 178, lat: 11 },
        { lng: 179, lat: 8 },
      ]),
    ).toEqual([178, -23, 181, 11]);
  });

  it("covers an ordinary international spread in either input order", () => {
    const points = [
      { lng: -78, lat: 0 },
      { lng: 99, lat: 19 },
      { lng: 36, lat: -1 },
    ];

    expect(locationBounds(points)).toEqual([-78, -1, 99, 19]);
    expect(locationBounds(points.toReversed())).toEqual([-78, -1, 99, 19]);
    expect(locationBounds([])).toBeNull();
    expect(locationBounds([points[0], points[0]])).toEqual([-78, 0, -78, 0]);
  });

  it("groups targets that overlap at this zoom and separates them when zoomed in", () => {
    const places = [
      { id: "a", lng: 10, lat: 5 },
      { id: "b", lng: 10, lat: 5 },
      { id: "c", lng: 11, lat: 6 },
      { id: "d", lng: 20, lat: 6 },
    ];

    const at = (scale: number) =>
      groupPins(places, 0, ([x, y]) => ({ x: x * scale, y: y * scale })).map(
        (group) => group.map((point) => point.id),
      );

    expect(at(10)).toEqual([["a", "b", "c"], ["d"]]);
    expect(at(44)).toEqual([["a", "b"], ["c"], ["d"]]);
  });

  it("uses the visible copy of each location as the map crosses 180 degrees", () => {
    const places = [
      { lng: 179, lat: 5 },
      { lng: -179, lat: 5 },
    ];

    expect(groupPins(places, 180, ([x, y]) => ({ x: x * 10, y }))).toEqual([
      places,
    ]);
  });
});
