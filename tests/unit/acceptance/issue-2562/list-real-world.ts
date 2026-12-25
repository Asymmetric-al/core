import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { addMember, realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { CONFIRMED, NAMES } from "./list-world";
import type { ListWorld } from "./list-world";

const IMPORTS = "public.imports_migration_imports";
const DIGEST = "a".repeat(64);

export const FILE_NAME = "Familie Reyes.csv";

export async function listRealWorld(
  db: Client,
): Promise<ListWorld & { readonly world: RealWorld }> {
  const world = await realWorld(db);
  const { user } = world.staffOf(world.A);
  const other = world.staffOf(world.B).user;
  const colleague = (await addMember(db, world.A)).user;
  const unnamed = (await addMember(db, world.A)).user;

  await db.query(
    `alter table ${IMPORTS} drop constraint if exists imports_migration_imports_kind_check`,
  );

  await db.query(`alter table ${IMPORTS} disable trigger user`);

  for (const [person, name] of [
    [user, NAMES.staff],
    [colleague, NAMES.colleague],
    [other, "Cy Okoro"],
    [unnamed, null],
  ]) {
    await db.query(
      `update public.profiles
          set display_name = $2, full_name = null, first_name = null, last_name = null
        where user_id = $1`,
      [person, name],
    );
  }

  const starters = { staff: user, colleague, unnamed };

  return {
    world,
    starter: (by) => starters[by],
    seed: async (...imports) => {
      for (const {
        id = randomUUID(),
        tenant = "A",
        kind = "people_import",
        status = "draft",
        name = "People import, 4 Nov 2026, 10:42",
        at = "2026-11-04T03:42:00Z",
        by = "staff",
        rows = 0,
        added = 0,
        notAdded = 0,
        environment,
      } of imports) {
        const hasFile = status !== "draft";
        const hasPlan = rows > 0;
        const confirmed = CONFIRMED.has(status);
        const starter = tenant === "B" ? other : starters[by];

        const row = {
          tenant_id: world[tenant],
          id,
          kind,
          name,
          status,
          created_by: starter,
          created_at: at,
          written_count: added,
          not_written_count: notAdded,
          retention_class: confirmed ? "run_evidence" : "import_draft",
          ...(hasFile && {
            file_id: randomUUID(),
            file_name: FILE_NAME,
            file_type: "csv",
            file_bytes: 10,
          }),
          ...(hasPlan && {
            mapping_version: 1,
            plan_revision: 1,
            row_count: rows,
            new_count: rows,
            needs_fixing_count: 0,
          }),
          ...(confirmed && {
            confirmed_by: starter,
            confirmed_at: at,
            acting_profile_id: randomUUID(),
            acting_needs: JSON.stringify(["imports.run"]),
            file_sha256: DIGEST,
            plan_sha256: DIGEST,
            schema_version: 1,
            profile_id: "staff-import",
            profile_version: "1",
            mapped_fields: "[]",
          }),
          ...(confirmed && status !== "importing" && { finished_at: at }),
        };

        const columns = Object.keys(row);

        await db.query(
          `insert into ${IMPORTS} (environment, ${columns.join(", ")})
           select case when $1 = (e.now = 'preview') then 'production' else 'preview' end,
                  ${columns.map((_column, index) => `$${index + 2}`).join(", ")}
             from (select private.imports_environment() as now) as e`,
          [environment === "other", ...Object.values(row)],
        );
      }
    },
  };
}
