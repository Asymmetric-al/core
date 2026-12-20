import { normalizeHostText } from "@asym/env/operations-names";

import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  FRONT_VISITOR_HEADER,
} from "./front-stamp";

export function isOperationsAddress(
  headers: Pick<Headers, "get">,
  names: readonly string[],
): boolean {
  if (names.length === 0) {
    return false;
  }

  if (
    headers.get(FRONT_STAMP_HEADER) !== null ||
    headers.get(FRONT_ORIGIN_HEADER) !== null ||
    headers.get(FRONT_VISITOR_HEADER) !== null
  ) {
    return false;
  }

  const host = headers.get("host");

  if (host === null) {
    return false;
  }

  const normalized = normalizeHostText(host);

  if (!names.includes(normalized)) {
    return false;
  }

  const forwarded = headers.get("x-forwarded-host");

  return forwarded === null || normalizeHostText(forwarded) === normalized;
}
