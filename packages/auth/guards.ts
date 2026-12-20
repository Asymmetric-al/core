export function isText(value: unknown): value is string {
  return typeof value === "string";
}

export function isNumeric(value: unknown): value is number {
  return typeof value === "number";
}

export function isTruthValue(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function isObjectValue(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText);
}
