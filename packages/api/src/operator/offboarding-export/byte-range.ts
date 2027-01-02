export interface SentRange {
  readonly start: number;
  readonly end: number;
}

const ONE_BYTE_RANGE = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/i;

export function requestedRange(
  headers: Headers,
  etag: string,
  size: number,
): SentRange | "unsatisfiable" | null {
  const validator = headers.get("if-range");

  if (validator !== null && validator !== etag) {
    return null;
  }

  const asked = ONE_BYTE_RANGE.exec(headers.get("range") ?? "");

  if (!asked) {
    return null;
  }

  const [, first, last, suffix] = asked;

  const start =
    first === undefined ? Math.max(0, size - Number(suffix)) : Number(first);

  const end = last ? Number(last) : size - 1;

  return start >= size || start > end
    ? "unsatisfiable"
    : { start, end: Math.min(end, size - 1) };
}
