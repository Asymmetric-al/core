import { toApiHttpError } from "../shared/http-errors";
import { readAllAfterId } from "../shared/read-all-pages";

import type { RequestSessionClient } from "../shared/request-session-client";

export async function readOwnPledges(
  sessionClient: Pick<RequestSessionClient, "rpc">,
  filter: { donorIds: string[] } | { activeOnly: true },
  failure: string,
) {
  const chosen =
    "donorIds" in filter
      ? { p_donor_ids: filter.donorIds }
      : { p_active_only: filter.activeOnly };

  return await readAllAfterId(async (afterId, pageSize) => {
    const { data, error } = await sessionClient.rpc(
      "missionary_own_pledge_rows",
      {
        ...chosen,
        ...(afterId === null ? undefined : { p_after_id: afterId }),
        p_limit: pageSize,
      },
    );

    if (error) {
      throw toApiHttpError(error, failure);
    }

    return { data, error: null };
  });
}

export function byNewestPledge(
  a: { created_at: string | null },
  b: { created_at: string | null },
): number {
  if (a.created_at === b.created_at) {
    return 0;
  }

  if (a.created_at === null) {
    return -1;
  }

  if (b.created_at === null) {
    return 1;
  }

  return Date.parse(b.created_at) - Date.parse(a.created_at);
}
