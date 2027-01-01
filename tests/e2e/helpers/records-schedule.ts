import type { AuthMailEnv } from "./auth-mail";
import { withOwner } from "./request-scope-reads";

const TABLE = "field_records_schedules";

export interface RecordsSchedule {
  readonly remove: () => Promise<void>;
}

export async function plantRecordsSchedule(
  env: AuthMailEnv | null,
  purpose: string,
): Promise<RecordsSchedule> {
  if (!env) {
    throw new Error("The records schedule needs the local stack");
  }

  await withOwner(env, async (db) => {
    await db.query(
      `insert into private.${TABLE}
         (purpose, starts_from, jurisdiction, version, period_unit, floor_length, keep_lengths,
          kept_because, use_limits, copies, sources, reviewed_by, reviewed_on, review_due_on,
          effective_from, earlier_results)
       select purpose, starts_from, 'US', 1, 'year', 7, '{7,10}', 'Browser fixture, not a law.',
              'Fixture use.', 'Fixture copies.', '{Fixture source}', 'Fixture reviewer',
              '2000-01-01', '2999-01-01', '2000-01-01T00:00:00Z', 'keep'
         from private.field_records_purposes where purpose = $1`,
      [purpose],
    );
  });

  return {
    remove: () =>
      withOwner(env, async (db) => {
        await db.query("begin");
        await db.query(
          `alter table private.${TABLE} disable trigger ${TABLE}_no_mutate`,
        );
        await db.query(`delete from private.${TABLE} where purpose = $1`, [
          purpose,
        ]);
        await db.query(
          `alter table private.${TABLE} enable always trigger ${TABLE}_no_mutate`,
        );
        await db.query("commit");
      }),
  };
}
