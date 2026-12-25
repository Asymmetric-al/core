import { hashKey } from "@tanstack/react-query";
import { useState } from "react";

import type { QueryKey } from "@tanstack/react-query";

export function useShownListKey(
  queryKey: QueryKey,
  isPlaceholderData: boolean,
): string {
  const requestedKey = hashKey(queryKey);
  const [shownKey, setShownKey] = useState(requestedKey);

  if (isPlaceholderData || shownKey === requestedKey) {
    return shownKey;
  }

  setShownKey(requestedKey);

  return requestedKey;
}
