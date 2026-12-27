export function deepFreeze<Value>(value: Value): Value {
  if (value instanceof Object) {
    for (const entry of Object.values(value)) {
      deepFreeze(entry);
    }

    Object.freeze(value);
  }

  return value;
}
