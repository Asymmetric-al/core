import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { addMember, realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { NAMES, STARTED } from "./list-world";
import type { ListWorld } from "./list-world";

const IMPORTS = "public.imports_migration_imports";
const DIGEST = "a".repeat(64);

export const FILE_NAME = "Familie Reyes.csv";

export async function linkRecord(
  db: Client,
  tenant: string,
  user: string,
  level: string,
) {
  const party = randomUUID();

  await db.query(
    `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source)
     values ($1, $2, 'Own record', 'Friend', $3, 'manual')`,
    [party, tenant, level],
  );

  await db.query(
    `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
     values ($1, $2, $3, 'account_claim')`,
    [tenant, user, party],
  );
}

export async function listRealWorld(
  db: Client,
): Promise<ListWorld & { readonly world: RealWorld }> {
  const world = await realWorld(db);
  const { user } = world.staffOf(world.A);
  const other = world.staffOf(world.B).user;
  const colleague = (await addMember(db, world.A)).user;
  const unnamed = (await addMember(db, world.A)).user;
  const restricted = (await addMember(db, world.A)).user;
  const highRisk = (await addMember(db, world.A)).user;

  await db.query(
    `alter table ${IMPORTS} drop constraint if exists imports_migration_imports_kind_check`,
  );

  await db.query(`alter table ${IMPORTS} disable trigger user`);

  for (const [person, name] of [
    [user, NAMES.staff],
    [colleague, NAMES.colleague],
    [other, "Cy Okoro"],
    [unnamed, null],
    [restricted, NAMES.restricted],
    [highRisk, NAMES.highRisk],
  ]) {
    await db.query(
      `update public.profiles
          set display_name = $2, full_name = null, first_name = null, last_name = null
        where user_id = $1`,
      [person, name],
    );
  }

  for (const [person, level] of [
    [colleague, "sensitive"],
    [restricted, "restricted"],
    [highRisk, "high_risk"],
  ] as const) {
    await linkRecord(db, world.A, person, level);
  }

  const starters = { staff: user, colleague, unnamed, restricted, highRisk };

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
        filledIn = 0,
        notFilledIn = 0,
        noChange = 0,
        kept = 0,
        leftOut = 0,
        held = 0,
        environment,
      } of imports) {
        const hasFile = status !== "draft";
        const hasPlan = rows > 0;
        const started = STARTED.has(status);

        const confirmed =
          started || status === "waiting_to_start" || status === "stopped";

        const starter = tenant === "B" ? other : starters[by];
        const updates = filledIn + notFilledIn;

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
          filled_in_count: filledIn,
          not_filled_in_count: notFilledIn,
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
            new_count: rows - updates - noChange - kept - leftOut - held,
            needs_fixing_count: 0,
            needs_decision_count: 0,
            fill_in_count: updates,
            ...(updates > 0 && { update_count: updates }),
            no_change_count: noChange,
            kept_count: kept,
            left_out_count: leftOut,
            held_count: held,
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
          ...(started && { started_at: at }),
          ...(status === "stopped" && {
            importing_stopped: "cancelled_by_person",
          }),
          ...(status === "stopping" && {
            importing_stopped: "stopped_by_person",
          }),
          ...(status === "failed" && { importing_stopped: "repeated_failure" }),
          ...(confirmed &&
            status !== "importing" &&
            status !== "stopping" &&
            status !== "waiting_to_start" && { finished_at: at }),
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
