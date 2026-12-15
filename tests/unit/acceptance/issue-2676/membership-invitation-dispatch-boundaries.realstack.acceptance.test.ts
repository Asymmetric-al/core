import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("invitation dispatch database boundaries", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("allows the guard to enqueue member invitations only", async () => {
    const tenant = randomUUID();
    const subject = randomUUID();

    await db.query("begin");

    try {
      await db.query(
        "insert into public.tenants(id,name,slug) values ($1,'Dispatch scope',$2)",
        [tenant, `invite-${tenant}`],
      );
      await db.query("set local role tenant_guard");
      await db.query("select tenant_guard.enter($1)", [tenant]);

      const insert = (workflow: string) =>
        db.query(
          "insert into public.workflow_dispatch_requests(tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key) values($1,'identity',$2,'membership_invitation',$3,$4)",
          [tenant, workflow, subject, `membership/invitation/${subject}`],
        );

      await db.query("savepoint refusal");
      await expect(insert("other/work.requested")).rejects.toMatchObject({
        code: "42501",
      });
      await db.query("rollback to savepoint refusal");
      expect((await insert("membership/invitation.requested")).rowCount).toBe(
        1,
      );
    } finally {
      await db.query("rollback");
    }
  });
});
