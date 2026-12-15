export function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError(`Expected a value, found ${String(value)}.`);
  }

  return value;
}

export function entryAt<T>(items: readonly T[], index: number): T {
  const item = items[index];

  if (item === null || item === undefined) {
    throw new RangeError(
      `Expected an entry at index ${String(index)} of ${String(items.length)}.`,
    );
  }

  return item;
}
