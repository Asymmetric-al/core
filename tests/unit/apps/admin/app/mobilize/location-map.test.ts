import { describe, expect, it } from "vitest";
import {
  locationBounds,
  groupPins,
} from "../../../../../../apps/admin/features/mission-control/locations/location-map";

function spreadPlaces(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    lng: (index % 64) - 32,
    lat: Math.floor(index / 64) + 20,
  }));
}

function scanAnchors(points: { x: number; y: number }[]) {
  const groups: { x: number; y: number; members: number[] }[] = [];

  for (const [id, { x, y }] of points.entries()) {
    const first = groups.find(
      (pin) => Math.max(Math.abs(pin.x - x), Math.abs(pin.y - y)) < 44,
    );

    if (first) {
      first.members.push(id);
    } else {
      groups.push({ x, y, members: [id] });
    }
  }

  return groups.map((group) => group.members);
}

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
    const first = { lng: -78, lat: 0 };
    const points = [first, { lng: 99, lat: 19 }, { lng: 36, lat: -1 }];

    expect(locationBounds(points)).toEqual([-78, -1, 99, 19]);
    expect(locationBounds(points.toReversed())).toEqual([-78, -1, 99, 19]);
    expect(locationBounds([])).toBeNull();
    expect(locationBounds([first, first])).toEqual([-78, 0, -78, 0]);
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

  it.each([1, 8, 64])(
    "matches a full anchor scan in order and identity across the date line at scale %i",
    (scale) => {
      const places = Array.from({ length: 2048 }, (_, index) => ({
        lng: ((index * 137) % 360) - 180,
        lat: ((index * 53) % 161) - 80,
      }));

      const ids = new Map(places.map((place, id) => [place, id]));

      const points = places.map(({ lng, lat }) => ({
        x: (lng <= 0 ? lng + 180 : lng - 180) * scale,
        y: lat * scale,
      }));

      const groups = groupPins(places, 180, ([lng, lat]) => ({
        x: (lng - 180) * scale,
        y: lat * scale,
      }));

      expect(
        groups.map((group) => group.map((place) => ids.get(place))),
      ).toEqual(scanAnchors(points));
    },
  );

  it("keeps the earliest overlapping pin across cells and separates exact 44px edges", () => {
    const place = (x: number, y: number) => ({ lng: x / 64, lat: y / 64 });
    const first = place(1, 1);
    const second = place(-60, -60);
    const between = place(-42.75, -42.75);
    const right = place(45, 1);
    const below = place(1, 45);
    const corner = place(44.75, 44.75);

    const groups = groupPins(
      [first, ...spreadPlaces(512), second, between, right, below, corner],
      0,
      ([x, y]) => ({ x: x * 64, y: y * 64 }),
    );

    expect(groups[0]).toEqual([first, between, corner]);
    expect(groups.slice(-3)).toEqual([[second], [right], [below]]);
  });

  it("keeps distant anchors searchable when their grid hashes collide", () => {
    const west = { lng: 0, lat: 0 };
    const east = { lng: 1, lat: -1 };
    const nearWest = { lng: 0, lat: 0.5 };
    const nearEast = { lng: 1, lat: -0.5 };

    const groups = groupPins(
      [west, ...spreadPlaces(512), east, nearWest, nearEast],
      0,
      ([x, y]) => ({ x: x * 44 * 65_536, y: y * 44 }),
    );

    expect(groups[0]).toEqual([west, nearWest]);
    expect(groups.at(-1)).toEqual([east, nearEast]);
  });

  it("bounds projected coordinate reads when thousands of pins are spread apart", () => {
    const places = spreadPlaces(2048);

    let reads = 0;

    const groups = groupPins(places, 0, ([lng, lat]) => ({
      get x() {
        reads += 1;

        return lng * 100;
      },
      y: lat * 100,
    }));

    expect(groups).toHaveLength(places.length);
    expect(reads).toBeLessThan(places.length * 100);
  });
});
