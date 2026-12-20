function rethrowUnhandled(cause: unknown): void {
  queueMicrotask(() => {
    throw cause;
  });
}

export function runDetached<T>(task: PromiseLike<T> | T): void {
  Promise.resolve(task).catch(rethrowUnhandled);
}

export function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function isObjectValue(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasClipboardWriteText(
  clipboard: unknown,
): clipboard is { writeText: (text: string) => Promise<void> } {
  return (
    isObjectValue(clipboard) &&
    "writeText" in clipboard &&
    typeof clipboard.writeText === "function"
  );
}

export function hasNonZeroNumber(
  value: number | null | undefined,
): value is number {
  return (
    value !== null && value !== undefined && value !== 0 && !Number.isNaN(value)
  );
}

export function readFormText(formData: FormData, key: string): string {
  const value = formData.get(key);

  return isString(value) ? value : "";
}

export function formatQueryErrorMessage(cause: unknown): string | undefined {
  if (cause instanceof Error) {
    return cause.message;
  }

  if (isString(cause)) {
    return cause || undefined;
  }

  if (isNumber(cause)) {
    return hasNonZeroNumber(cause) ? String(cause) : undefined;
  }

  if (isBoolean(cause)) {
    return cause ? "true" : undefined;
  }

  return undefined;
}
