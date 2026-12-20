function isPlainOrArray<T>(value: T): value is T & object {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  if (Array.isArray(value)) {
    return true;
  }

  const proto: unknown = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

export function deepFreeze<T>(value: T): T {
  if (!isPlainOrArray(value)) {
    return value;
  }

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    const child: unknown =
      descriptor?.get === undefined
        ? descriptor?.value
        : descriptor.get.call(value);

    deepFreeze(child);
  }

  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }

  return value;
}
