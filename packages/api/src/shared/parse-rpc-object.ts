import { isObjectValue } from "./json-coerce";

import type { Json } from "@asym/database/types";

export function parseRpcObject(value: Json | undefined) {
  const first = Array.isArray(value) ? value[0] : value;

  return isObjectValue(first) ? first : null;
}
