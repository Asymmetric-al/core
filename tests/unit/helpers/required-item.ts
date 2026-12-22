export function requiredItem<T>(items: readonly T[], index: number): T {
  const item = items[index];

  if (item === undefined) {
    throw new Error(
      `Expected item ${index} in a list of length ${items.length}`,
    );
  }

  return item;
}
