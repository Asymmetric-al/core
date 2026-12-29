import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";

import type { ReviewPerson } from "../../../../packages/api/src/identity/tenant-guard";
import { recordIdOf } from "../issue-2561/people";

export const LEAVE_OUT = "leave_out_held_import_row";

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
