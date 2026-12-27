import {
  isBoolean,
  isNonZeroNumber,
  isNumber,
  isString,
} from "../../../lib/value-guards";

export {
  isBoolean,
  isFiniteNumber,
  isNonZeroNumber as hasNonZeroNumber,
  isNumber,
  isString,
} from "../../../lib/value-guards";

function rethrowUnhandled(cause: unknown): void {
  queueMicrotask(() => {
    throw cause;
  });
}

export function runDetached<T>(task: PromiseLike<T> | T): void {
  Promise.resolve(task).catch(rethrowUnhandled);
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
    return isNonZeroNumber(cause) ? String(cause) : undefined;
  }

  if (isBoolean(cause)) {
    return cause ? "true" : undefined;
  }

  return undefined;
}
