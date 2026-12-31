import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

const PAGE_SIZE = 100;
const MAX_PAGES_PER_RUN = 10;
const DATABASE_CODE = /^(?=.*\d)(?:[0-9A-Z]{5}|PGRST\d{3})$/u;

interface DeletionAnswer {
  readonly data: number | null;
  readonly error: { readonly code: string } | null;
}

function inconclusive(reason: string, deleted: number) {
  return new Error(
    `Check-in cleanup inconclusive (${reason}, ${deleted} deletions confirmed)`,
  );
}

export async function deleteExpiredCheckIns(
  deleteExpired: () => PromiseLike<DeletionAnswer>,
): Promise<{ deleted: number; inconclusive?: "page_limit_reached" }> {
  let deleted = 0;

  for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
    let answer: DeletionAnswer;

    try {
      answer = await deleteExpired();
    } catch {
      throw inconclusive("no response", deleted);
    }

    const { data, error } = answer;

    if (error) {
      const reason = DATABASE_CODE.test(error.code)
        ? error.code
        : "database error";

      throw inconclusive(reason, deleted);
    }

    if (
      data === null ||
      !Number.isInteger(data) ||
      data < 0 ||
      data > PAGE_SIZE
    ) {
      throw inconclusive("invalid count", deleted);
    }

    deleted += data;

    if (data < PAGE_SIZE) {
      return { deleted };
    }
  }

  console.warn("[check-in-cleanup] page_limit_reached", { deleted });

  return { deleted, inconclusive: "page_limit_reached" };
}

export const checkInCleanup = inngest.createFunction(
  {
    id: "check-in-cleanup",
    triggers: [{ cron: "30 4 * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async () => {
    const client = requireWorkflowAdminClient("check_in_cleanup");

    return await deleteExpiredCheckIns(() =>
      client.rpc("delete_expired_check_in_drafts"),
    );
  },
);
