export const PAYLOAD_DB_FAILURE_NAMES = [
  "cannot connect to Postgres",
  "payloadInitError",
  "Payload database configuration",
] as const;

/** Substrings seen in Next / Payload error surfaces when Postgres is unreachable. */
export const PAYLOAD_DB_FAILURE_MARKERS = [
  ...PAYLOAD_DB_FAILURE_NAMES,
  "ECONNREFUSED",
  "ENETUNREACH",
] as const;

export function textMatchesPayloadDbFailure(text: string): boolean {
  return PAYLOAD_DB_FAILURE_MARKERS.some((m) => text.includes(m));
}
