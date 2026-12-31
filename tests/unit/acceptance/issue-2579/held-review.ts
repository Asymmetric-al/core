import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";

import type { DataToolsLevel } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { createHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review";
import type { ReviewPerson } from "../../../../packages/api/src/identity/tenant-guard";
import type { Stage } from "../issue-2557/harness";
import { recordIdOf } from "../issue-2561/people";

export const LEAVE_OUT = "leave_out_held_import_row";
export const LEFT_OUT_WORDS = "Left out by a reviewer";

export const leavingOut = (
  importId: string,
  { assignmentId, userId }: ReviewPerson,
  changes: JsonObject = {},
): JsonObject => ({
  p_membership_id: assignmentId,
  p_actor_user_id: userId,
  p_operation_id: randomUUID(),
  p_import_id: importId,
  p_plan_revision: 1,
  p_row_number: 3,
  p_record_id: recordIdOf("Held3x"),
  ...changes,
});

type Reviewer = Pick<Stage, "caller" | "ports">;

interface Wanted {
  readonly by?: ReturnType<Stage["caller"]>;
  readonly hidden?: boolean;
  readonly changes?: JsonObject;
}

export const giveLevel = (
  { permissions, world }: Pick<Stage, "permissions" | "world">,
  level: DataToolsLevel = "manage",
  tenantId = world.A,
) => permissions.grantLevel(world.personOf(tenantId), level, { tenantId });

export const listHeld = async (
  { caller, ports }: Reviewer,
  importId: string,
  { by = caller(), hidden = false, changes = {} }: Wanted = {},
) =>
  await createHeldReview(ports).list(
    by,
    { importId, planRevision: 1, ...changes },
    { hidden },
  );

export const leaveOutRow = async (
  { caller, ports }: Reviewer,
  importId: string,
  row: number,
  { by = caller(), hidden = false, changes = {} }: Wanted = {},
) =>
  await createHeldReview(ports).leaveOut(
    by,
    {
      operationId: randomUUID(),
      importId,
      planRevision: 1,
      row,
      choice: "leave_out",
      ...changes,
    },
    { hidden },
  );
