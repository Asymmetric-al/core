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
const GRID_THRESHOLD = 256;
const HASH_ROW_STRIDE = 65_536;
const NEIGHBOR_OFFSETS = [-1, 0, 1];

type PinGroup<T> = { anchor: Point; order: number; places: T[] };

type PinGrid<T> = Map<number, PinGroup<T>[]>;

function cellHash(x: number, y: number) {
  return y * HASH_ROW_STRIDE + x;
}

function indexGroup<T>(grid: PinGrid<T>, group: PinGroup<T>) {
  const hash = cellHash(
    Math.floor(group.anchor.x / TARGET_SIZE),
    Math.floor(group.anchor.y / TARGET_SIZE),
  );

  const bucket = grid.get(hash);

  if (bucket) {
    bucket.push(group);
  } else {
    grid.set(hash, [group]);
  }
}

function firstNearbyGroup<T>(
  grid: PinGrid<T>,
  point: Point,
  matches: (group: PinGroup<T>) => boolean,
) {
  const x = Math.floor(point.x / TARGET_SIZE);
  const y = Math.floor(point.y / TARGET_SIZE);

  let first: PinGroup<T> | undefined;

  for (const dx of NEIGHBOR_OFFSETS) {
    for (const dy of NEIGHBOR_OFFSETS) {
      const match = grid.get(cellHash(x + dx, y + dy))?.find(matches);

      if (match && (!first || match.order < first.order)) {
        first = match;
      }
    }
  }

  return first;
}

export function groupPins<T extends Place>(
  places: readonly T[],
  center: number,
  project: (coordinates: [number, number]) => Point,
): T[][] {
  const groups: PinGroup<T>[] = [];

  let grid: PinGrid<T> | undefined;

  for (const place of places) {
    const longitude = place.lng + 360 * Math.round((center - place.lng) / 360);
    const point = project([longitude, place.lat]);

    const matches = ({ anchor }: PinGroup<T>) =>
      Math.abs(anchor.x - point.x) < TARGET_SIZE &&
      Math.abs(anchor.y - point.y) < TARGET_SIZE;

    const target = grid
      ? firstNearbyGroup(grid, point, matches)
      : groups.find(matches);

    if (target) {
      target.places.push(place);
      continue;
    }

    const group = { anchor: point, order: groups.length, places: [place] };

    groups.push(group);

    if (grid) {
      indexGroup(grid, group);
    } else if (groups.length === GRID_THRESHOLD) {
      grid = new Map();

      for (const previous of groups) {
        indexGroup(grid, previous);
      }
    }
  }

  return groups.map((group) => group.places);
}
