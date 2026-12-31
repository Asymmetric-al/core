import type { Client } from "pg";

import { readRows } from "../issue-2681/postgres-result";
import { settle } from "../issue-1041/accounting-release-harness";
import { filesFrom } from "./books-files";
import { disputeKit, STEPS_MIGRATION } from "./dispute-steps-harness";
import { LOCKS_MIGRATION } from "./missionary-gifts-harness";
import { sqlOf } from "./posted-gifts-harness";

export const JANUARY = Date.UTC(2026, 0, 1) / 1000;
export const FEBRUARY = Date.UTC(2026, 1, 1) / 1000;
export const MARCH = Date.UTC(2026, 2, 1) / 1000;

export function upgradeKit(db: Client) {
  const kit = disputeKit(db);
  const since = filesFrom(STEPS_MIGRATION);
  const sinceEntryTimes = [LOCKS_MIGRATION, ...since];

  async function migrate(files: readonly string[]) {
    for (const file of files) {
      await settle(db);
      await db.query(sqlOf(file));
      await db.query("reset search_path");
    }

    await settle(db);
  }

  async function history(tenant: string) {
    return readRows(
      (
        await db.query(
          `select to_jsonb(s) as facts from private.gift_dispute_steps s
        where tenant_id=$1 order by gift_dispute_id,step`,
          [tenant],
        )
      ).rows,
    );
  }

  async function facts(tenant: string) {
    return readRows(
      (
        await db.query(
          `select s.step,s.kind,s.event_id as event, extract(epoch from s.happened_at)::int as at,
                s.line_shares as shares
           from private.gift_dispute_steps s
          where s.tenant_id=$1 order by s.step`,
          [tenant],
        )
      ).rows,
    );
  }

  async function committed<T>(act: () => Promise<T>) {
    await db.query("BEGIN");

    try {
      const result = await act();
      await db.query("COMMIT");

      return result;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }

  return { ...kit, since, sinceEntryTimes, migrate, history, facts, committed };
}
