export function requireValue<T>(value: T | undefined | null, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label}.`);
  }

  return value;
}
