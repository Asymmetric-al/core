import { matchQuery } from "@tanstack/react-query";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { runDetached } from "../_lib/route-guards";
import { FIELD_ACCOUNTS_QUERY_KEY } from "./field-accounts-api";

export function readOwnListAgain(queryClient: QueryClient, queryKey: QueryKey) {
  runDetached(
    queryClient.invalidateQueries({
      queryKey: FIELD_ACCOUNTS_QUERY_KEY,
      predicate: (query) => !matchQuery({ queryKey }, query),
    }),
  );

  return queryClient.invalidateQueries({ queryKey });
}
