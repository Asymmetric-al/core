import type { z } from "zod";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export function parseLimit(value: string | null) {
  const parsed = Number.parseInt(value || "", 10);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_LIMIT;
  }

  return Math.min(parsed, MAX_LIMIT);
}

export function getNormalizedValues(
  searchParams: URLSearchParams,
  key: string,
) {
  return [
    ...new Set(
      searchParams
        .getAll(key)
        .flatMap((value) => value.split(","))
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

export function decodeBase64Url(value: string) {
  return Buffer.from(value, "base64url").toString("utf-8");
}

export function encodeBase64Url(value: string) {
  return Buffer.from(value, "utf-8").toString("base64url");
}

export function encodeListCursor(cursor: {
  id: string;
  field: string;
  direction: "asc" | "desc";
  value: string | number | null;
  scope?: string;
}) {
  return encodeBase64Url(JSON.stringify(cursor));
}

export function decodeListCursor<T>(
  value: string | null | undefined,
  schema: z.ZodType<T>,
): T | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = schema.safeParse(JSON.parse(decodeBase64Url(value)));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
