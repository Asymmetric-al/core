import { toApiHttpError } from "../shared/http-errors";
import { readAllAfterId } from "../shared/read-all-pages";

import type { RequestSessionClient } from "../shared/request-session-client";

export async function readOwnPledges(
  sessionClient: Pick<RequestSessionClient, "rpc">,
  donorIds: string[],
  failure: string,
) {
  return await readAllAfterId(async (afterId, pageSize) => {
    const { data, error } = await sessionClient.rpc(
      "missionary_own_pledge_rows",
      {
        p_donor_ids: donorIds,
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

function subMilliseconds(value: string) {
  return Number((/\.\d{3}(\d{1,3})/.exec(value)?.[1] ?? "").padEnd(3, "0"));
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

  return (
    Date.parse(b.created_at) - Date.parse(a.created_at) ||
    subMilliseconds(b.created_at) - subMilliseconds(a.created_at)
  );
}
