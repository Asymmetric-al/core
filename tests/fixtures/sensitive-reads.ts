import type { Client } from "pg";

export async function deleteSensitiveReads(
  db: Pick<Client, "query">,
  userIds: readonly string[],
) {
  await db.query(
    "alter table private.sensitive_read_audit disable trigger sensitive_read_audit_no_mutate",
  );
  await db.query(
    "delete from private.sensitive_read_audit where actor_user_id = any($1::uuid[])",
    [userIds],
  );
  await db.query(
    "alter table private.sensitive_read_audit enable always trigger sensitive_read_audit_no_mutate",
  );
}

export async function removeSensitiveReads(
  db: Pick<Client, "query">,
  userIds: readonly string[],
) {
  await db.query("begin");

  try {
    await deleteSensitiveReads(db, userIds);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");

    throw error;
  }
}
