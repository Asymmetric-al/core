import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  caller,
  eveOrg,
  inTx,
} from "../issue-2681/eve-human-commands-harness";

const save = `SELECT public.save_mission_control_automation_rule(
  $1, $2, 'Receipt follow-up', 'simple',
  '{"kind":"contribution_issue_created"}', '[]',
  '[{"kind":"create_task","issueType":"receipt_failed"}]',
  'review_first', $3, $4
) AS rule`;

const list =
  "SELECT id, enabled, activation_status FROM public.mission_control_automation_rules";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrate database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("Mission Control automation saves (ISM-24)", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it.each([
    [true, "active"],
    [true, "ready"],
    [true, null],
    [false, "active"],
  ])(
    "refuses a rule with enabled=%s and status=%s without activation evidence",
    (enabled, status) =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "Automation save");
        const admin = await caller(db, tenant, "admin");

        const result = await asCaller(db, admin, save, [
          tenant,
          null,
          enabled,
          status,
        ]);

        expect(result).toMatchObject({ ok: false, code: "22023" });
        await expect(asCaller(db, admin, list)).resolves.toMatchObject({
          ok: true,
          rows: [],
        });
      }),
  );

  it.each(["draft", "ready", "paused", "disabled"])(
    "preserves %s on edits and refuses activation by update",
    (status) =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "Inactive automation");
        const admin = await caller(db, tenant, "admin");

        const created = await asCaller(db, admin, save, [
          tenant,
          null,
          false,
          status === "draft" ? null : status,
        ]);

        expect(created.ok, created.message).toBe(true);
        const id = readRowId(created.rows[0]?.rule);

        await expect(
          asCaller(db, admin, save, [tenant, id, false, null]),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ rule: { id, enabled: false, activation_status: status } }],
        });
        await expect(
          asCaller(db, admin, save, [tenant, id, true, "active"]),
        ).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });
        await expect(asCaller(db, admin, list)).resolves.toMatchObject({
          ok: true,
          rows: [{ id, enabled: false, activation_status: status }],
        });
      }),
  );

  it.each([true, false])(
    "requires an explicit inactive status to repair a stored active rule with enabled=%s",
    (enabled) =>
      inTx(db, async () => {
        const tenant = await eveOrg(db, "Automation repair");
        const admin = await caller(db, tenant, "admin");

        const inserted = await db.query(
          `INSERT INTO public.mission_control_automation_rules
            (tenant_id, name, mode, trigger, actions, enabled, activation_status)
         VALUES ($1, 'Legacy rule', 'simple', '{"kind":"contribution_issue_created"}',
                 '[{"kind":"create_task","issueType":"receipt_failed"}]', $2, 'active')
         RETURNING id`,
          [tenant, enabled],
        );

        const id = readRowId(inserted.rows[0]);

        await expect(
          asCaller(db, admin, save, [tenant, id, false, null]),
        ).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });
        await expect(asCaller(db, admin, list)).resolves.toMatchObject({
          ok: true,
          rows: [{ id, enabled, activation_status: "active" }],
        });
        await expect(
          asCaller(db, admin, save, [tenant, id, false, "paused"]),
        ).resolves.toMatchObject({
          ok: true,
          rows: [{ rule: { id, enabled: false, activation_status: "paused" } }],
        });
        await expect(asCaller(db, admin, list)).resolves.toMatchObject({
          ok: true,
          rows: [{ id, enabled: false, activation_status: "paused" }],
        });
      }),
  );
});
