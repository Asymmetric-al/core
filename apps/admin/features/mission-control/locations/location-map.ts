type Place = { lat: number; lng: number };

type Point = { x: number; y: number };

export function locationBounds(
  places: readonly Place[],
): [number, number, number, number] | null {
  const longitudes = places.map((place) => place.lng).sort((a, b) => a - b);
  const first = longitudes.at(0);
  const last = longitudes.at(-1);

  if (first === undefined || last === undefined) {
    return null;
  }

  let west = first;
  let east = last;
  let largestGap = first + 360 - last;
  let previous = first;

  for (const longitude of longitudes) {
    const gap = longitude - previous;

    if (gap > largestGap) {
      largestGap = gap;
      west = longitude;
      east = previous + 360;
    }

    previous = longitude;
  }

  let south = 90;
  let north = -90;

  for (const place of places) {
    south = Math.min(place.lat, south);
    north = Math.max(place.lat, north);
  }

  return [west, south, east, north];
}

const TARGET_SIZE = 44;

export function groupPins<T extends Place>(
  places: readonly T[],
  center: number,
  project: (coordinates: [number, number]) => Point,
): T[][] {
  const groups: { anchor: Point; places: T[] }[] = [];

  for (const place of places) {
    const longitude = place.lng + 360 * Math.round((center - place.lng) / 360);
    const point = project([longitude, place.lat]);

    const target = groups.find(
      ({ anchor }) =>
        Math.abs(anchor.x - point.x) < TARGET_SIZE &&
        Math.abs(anchor.y - point.y) < TARGET_SIZE,
    );

    if (target) {
      target.places.push(place);
    } else {
      groups.push({ anchor: point, places: [place] });
    }
  }

  return groups.map((group) => group.places);
}
