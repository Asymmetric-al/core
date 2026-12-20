import { z } from "zod";
import { readRows } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../scripts/lib/psql.mjs";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { Replay } from "../issue-2674/privileges-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

type Outcome = { code?: string; rows: ReturnType<typeof readRows> };

const KEYS = [
  {
    name: "contribution_operation_batch_items_donation_id_fkey",
    child: "contribution_operation_batch_items",
    cols: ["tenant_id", "donation_id"],
    parent: "donations",
    onDelete: "n",
    setNull: ["donation_id"],
  },
  {
    name: "contribution_operation_batch_items_staged_gift_id_fkey",
    child: "contribution_operation_batch_items",
    cols: ["tenant_id", "staged_gift_id"],
    parent: "staged_gifts",
    onDelete: "n",
    setNull: ["staged_gift_id"],
  },
  {
    name: "contribution_operation_batch_items_batch_id_fkey",
    child: "contribution_operation_batch_items",
    cols: ["tenant_id", "batch_id"],
    parent: "contribution_operation_batches",
    onDelete: "c",
    setNull: null,
  },
  {
    name: "contribution_operation_batch_item_operation_audit_event_id_fkey",
    child: "contribution_operation_batch_items",
    cols: ["tenant_id", "operation_audit_event_id"],
    parent: "contribution_operation_audit_events",
    onDelete: "n",
    setNull: ["operation_audit_event_id"],
  },
  {
    name: "contribution_operation_batch_items_task_id_fkey",
    child: "contribution_operation_batch_items",
    cols: ["tenant_id", "task_id"],
    parent: "mission_control_tasks",
    onDelete: "n",
    setNull: ["task_id"],
  },
  {
    name: "contribution_operation_batches_activity_audit_event_id_fkey",
    child: "contribution_operation_batches",
    cols: ["tenant_id", "activity_audit_event_id"],
    parent: "contribution_operation_audit_events",
    onDelete: "n",
    setNull: ["activity_audit_event_id"],
  },
  {
    name: "contribution_operation_audit_events_donor_id_fkey",
    child: "contribution_operation_audit_events",
    cols: ["tenant_id", "donor_id"],
    parent: "donors",
    onDelete: "n",
    setNull: ["donor_id"],
  },
  {
    name: "contribution_notification_events_email_send_log_id_fkey",
    child: "contribution_notification_events",
    cols: ["tenant_id", "email_send_log_id"],
    parent: "email_send_logs",
    onDelete: "n",
    setNull: ["email_send_log_id"],
  },
  {
    name: "follower_requests_donor_id_fkey",
    child: "follower_requests",
    cols: ["tenant_id", "donor_id"],
    parent: "donors",
    onDelete: "a",
    setNull: null,
  },
  {
    name: "support_bulk_move_operations_retry_of_fkey",
    child: "support_bulk_move_operations",
    cols: ["tenant_id", "retry_of"],
    parent: "support_bulk_move_operations",
    onDelete: "n",
    setNull: ["retry_of"],
  },
] as const;

function organization() {
  return {
    tenant: randomUUID(),
    party: randomUUID(),
    donor: randomUUID(),
    donation: randomUUID(),
    stagedDonation: randomUUID(),
    stagedGift: randomUUID(),
    batch: randomUUID(),
    auditEvent: randomUUID(),
    task: randomUUID(),
    emailLog: randomUUID(),
    operation: randomUUID(),
    retry: randomUUID(),
  };
}

type Organization = ReturnType<typeof organization>;

const own = organization();
const other = organization();

async function plant(db: Client, org: Organization, label: string) {
  await db.query(
    "insert into public.tenants (id, name, slug) values ($1, $2, $3)",
    [org.tenant, `Batch keys ${label}`, `batch-keys-${label}-${org.tenant}`],
  );
  await db.query("set local session_replication_role = replica");
  await db.query(
    "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Batch keys donor')",
    [org.party, org.tenant],
  );
  await db.query(
    "insert into public.donors (id, tenant_id, party_id) values ($1, $2, $3)",
    [org.donor, org.tenant, org.party],
  );
  await db.query(
    "insert into public.donations (id, tenant_id, intake_format, amount) values ($1, $3, 'legacy_header', 1000), ($2, $3, 'legacy_header', 1000)",
    [org.donation, org.stagedDonation, org.tenant],
  );
  await db.query(
    "insert into public.staged_gifts (id, tenant_id, donation_id, amount, intake_format) values ($1, $2, $3, 1000, 'legacy_header')",
    [org.stagedGift, org.tenant, org.stagedDonation],
  );
  await db.query(
    "insert into public.contribution_operation_batches (id, tenant_id, operation) values ($1, $2, 'resend_receipt')",
    [org.batch, org.tenant],
  );
  await db.query(
    "insert into public.contribution_operation_audit_events (id, tenant_id, operation, source_surface) values ($1, $2, 'resend_receipt', 'bulk_action')",
    [org.auditEvent, org.tenant],
  );
  await db.query(
    "insert into public.mission_control_tasks (id, tenant_id, title, source_module, issue_type) values ($1, $2, 'Batch keys task', 'contributions', 'follow_up')",
    [org.task, org.tenant],
  );
  await db.query(
    "insert into public.email_send_logs (id, tenant_id, idempotency_key, correlation_id) values ($1, $2, $3, $3)",
    [org.emailLog, org.tenant, `batch-keys-${org.emailLog}`],
  );
  await db.query(
    "insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name) values ($1, 'batch-keys', 'Batch keys', $2, $3, 'Batch keys')",
    [
      org.tenant,
      `in-${org.tenant}@example.invalid`,
      `from-${org.tenant}@example.invalid`,
    ],
  );
  await db.query(
    "insert into public.support_bulk_move_operations (id, tenant_id, destination_inbox_id, reason) values ($1, $2, 'batch-keys', 'batch keys')",
    [org.operation, org.tenant],
  );
  await db.query(
    "insert into public.support_bulk_move_operations (id, tenant_id, retry_of, destination_inbox_id, reason) values ($1, $2, $3, 'batch-keys', 'batch keys')",
    [org.retry, org.tenant, org.operation],
  );
  await db.query("set local session_replication_role = origin");
}

test.skipIf(!ADMIN_URL)(
  "upgrades a populated organization through the annual statement and batch keys without losing a gift, batch or follower request",
  async () => {
    expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
    const replay = new Replay(ADMIN_URL, true);
    const org = organization();
    const start = "20270150010000";

    const row = `
      select b.id as batch, i.donation_id as donation, g.id as staged, f.donor_id as follower
      from public.contribution_operation_batches b
      join public.contribution_operation_batch_items i on i.batch_id = b.id and i.tenant_id = b.tenant_id
      join public.staged_gifts g on g.id = i.staged_gift_id and g.donation_id = i.donation_id and g.tenant_id = b.tenant_id
      join public.follower_requests f on f.tenant_id = b.tenant_id
      where b.id = $1`;

    const expected = [
      {
        batch: org.batch,
        donation: org.stagedDonation,
        staged: org.stagedGift,
        follower: org.donor,
      },
    ];

    try {
      await replay.build(
        (file) => file.slice(0, 14) > "20270152020000",
        async (file) => {
          if (!file.startsWith(`${start}_`)) {
            return;
          }

          const db = await replay.db();
          await db.query("begin");
          await plant(db, org, "upgrade");
          await db.query(
            "insert into public.contribution_operation_batch_items (batch_id, tenant_id, donation_id, staged_gift_id) values ($1, $2, $3, $4)",
            [org.batch, org.tenant, org.stagedDonation, org.stagedGift],
          );
          await db.query(
            "insert into public.follower_requests (tenant_id, donor_id) values ($1, $2)",
            [org.tenant, org.donor],
          );
          await db.query("commit");
          await expect(replay.rows(row, [org.batch])).resolves.toEqual(
            expected,
          );
        },
      );
      await expect(replay.rows(row, [org.batch])).resolves.toEqual(expected);
      await expect(
        replay.rows(
          "select conname from pg_constraint where conname = any($1::text[]) and convalidated and cardinality(conkey) = 2",
          [KEYS.map((key) => key.name)],
        ),
      ).resolves.toHaveLength(KEYS.length);
    } finally {
      await replay.close();
    }
  },
  300_000,
);

describe.skipIf(!ADMIN_URL)(
  "tenant-scoped keys on contribution batches, their audit trail, follower requests and bulk-move retries",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    async function connectLoopback() {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);
      await db.connect();
    }

    beforeAll(async () => {
      await connectLoopback();
      await db.query("begin");
      await plant(db, own, "own");
      await plant(db, other, "other");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    async function attempt(
      role: "service_role" | "owner",
      sql: string,
      params: unknown[],
      ...then: [string, unknown[]][]
    ): Promise<Outcome> {
      await db.query("savepoint batch_keys_probe");

      let result;

      try {
        if (role === "service_role") {
          await db.query(
            `select set_config('request.jwt.claims', '{"role":"service_role"}', true)`,
          );
          await db.query("set local role service_role");
        }

        result = await db.query(sql, params);

        if (role === "service_role") {
          await db.query("reset role");
        }

        for (const [next, nextParams] of then) {
          result = await db.query(next, nextParams);
        }
      } catch (error) {
        const { code } = z.object({ code: z.string().optional() }).parse(error);

        return { code, rows: [] };
      } finally {
        await db.query("rollback to savepoint batch_keys_probe");
      }

      return { rows: readRows(result.rows) };
    }

    const insertItem = (org: Organization, refs: Record<string, string>) => {
      const columns = Object.keys(refs);

      return attempt(
        "service_role",
        `insert into public.contribution_operation_batch_items (batch_id, tenant_id${columns.map((c) => `, ${c}`).join("")})
         values ($1, $2${columns.map((_, i) => `, $${i + 3}`).join("")}) returning id`,
        [org.batch, org.tenant, ...Object.values(refs)],
      );
    };

    it("declares each converted key on (tenant_id, column) against the parent's (tenant_id, id), with its delete action kept and SET NULL naming only the column", async () => {
      const { rows } = await db.query(
        `select c.conname as name,
                c.conrelid::regclass::text as child,
                c.confrelid::regclass::text as parent,
                array(select a.attname::text from unnest(c.conkey) with ordinality k(n, o)
                        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.o) as cols,
                array(select a.attname::text from unnest(c.confkey) with ordinality k(n, o)
                        join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by k.o) as ref_cols,
                c.confdeltype as on_delete,
                case when c.confdelsetcols is null then null else
                  array(select a.attname::text from unnest(c.confdelsetcols) with ordinality k(n, o)
                          join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.o) end as set_null,
                c.convalidated as validated
           from pg_constraint c
          where c.contype = 'f' and c.connamespace = 'public'::regnamespace and c.conname = any($1)
          order by c.conname`,
        [KEYS.map((key) => key.name)],
      );

      expect(rows).toEqual(
        [...KEYS]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((key) => ({
            name: key.name,
            child: key.child,
            parent: key.parent,
            cols: [...key.cols],
            ref_cols: ["tenant_id", "id"],
            on_delete: key.onDelete,
            set_null: key.setNull ? [...key.setNull] : null,
            validated: true,
          })),
      );
    });

    it("refuses, for the route's service_role client, a batch item naming the other organization's donation (23503)", async () => {
      await expect(
        insertItem(own, { donation_id: other.donation }),
      ).resolves.toEqual({
        code: "23503",
        rows: [],
      });
    });

    it("refuses, for the route's service_role client, a batch item naming the other organization's staged gift (23503)", async () => {
      await expect(
        insertItem(own, { staged_gift_id: other.stagedGift }),
      ).resolves.toEqual({ code: "23503", rows: [] });
    });

    it("refuses a batch item naming the other organization's audit event or follow-up task (23503)", async () => {
      expect(
        (await insertItem(own, { operation_audit_event_id: other.auditEvent }))
          .code,
      ).toBe("23503");
      expect((await insertItem(own, { task_id: other.task })).code).toBe(
        "23503",
      );
    });

    it("refuses a batch item filed under the other organization's batch (23503)", async () => {
      expect(
        (
          await attempt(
            "service_role",
            "insert into public.contribution_operation_batch_items (batch_id, tenant_id) values ($1, $2)",
            [other.batch, own.tenant],
          )
        ).code,
      ).toBe("23503");
    });

    it("refuses an audit event naming the other organization's donor, which the audit trigger never checked (23503)", async () => {
      await expect(
        attempt(
          "service_role",
          "insert into public.contribution_operation_audit_events (tenant_id, operation, source_surface, donor_id) values ($1, 'donor_relink', 'contribution_hub', $2) returning id",
          [own.tenant, other.donor],
        ),
      ).resolves.toEqual({ code: "23503", rows: [] });
    });

    it("refuses a batch whose activity audit event belongs to the other organization (23503)", async () => {
      expect(
        (
          await attempt(
            "service_role",
            "insert into public.contribution_operation_batches (tenant_id, operation, activity_audit_event_id) values ($1, 'resend_receipt', $2)",
            [own.tenant, other.auditEvent],
          )
        ).code,
      ).toBe("23503");
    });

    it("refuses a notification event naming the other organization's email send log (23503)", async () => {
      expect(
        (
          await attempt(
            "service_role",
            "insert into public.contribution_notification_events (tenant_id, idempotency_key, action_type, decision, email_send_log_id) values ($1, $2, 'resend_receipt', 'sent', $3)",
            [own.tenant, `batch-keys-${randomUUID()}`, other.emailLog],
          )
        ).code,
      ).toBe("23503");
    });

    it("refuses, as the table owner (the only role granted INSERT), a follower request naming the other organization's donor (23503)", async () => {
      await expect(
        attempt(
          "owner",
          "insert into public.follower_requests (tenant_id, donor_id) values ($1, $2) returning id",
          [own.tenant, other.donor],
        ),
      ).resolves.toEqual({ code: "23503", rows: [] });
    });

    it("still accepts every one of those rows inside one organization", async () => {
      const item = await insertItem(own, {
        donation_id: own.stagedDonation,
        staged_gift_id: own.stagedGift,
        operation_audit_event_id: own.auditEvent,
        task_id: own.task,
      });

      expect(item.code).toBeUndefined();
      expect(item.rows).toHaveLength(1);

      for (const [role, sql, params] of [
        [
          "service_role",
          "insert into public.contribution_operation_audit_events (tenant_id, operation, source_surface, donor_id) values ($1, 'donor_relink', 'contribution_hub', $2) returning id",
          [own.tenant, own.donor],
        ],
        [
          "service_role",
          "insert into public.contribution_operation_batches (tenant_id, operation, activity_audit_event_id) values ($1, 'resend_receipt', $2) returning id",
          [own.tenant, own.auditEvent],
        ],
        [
          "service_role",
          "insert into public.contribution_notification_events (tenant_id, idempotency_key, action_type, decision, email_send_log_id) values ($1, $2, 'resend_receipt', 'sent', $3) returning id",
          [own.tenant, `batch-keys-${randomUUID()}`, own.emailLog],
        ],
        [
          "owner",
          "insert into public.follower_requests (tenant_id, donor_id) values ($1, $2) returning id",
          [own.tenant, own.donor],
        ],
      ] as const) {
        const outcome = await attempt(role, sql, [...params]);
        expect({ sql, code: outcome.code, rows: outcome.rows.length }).toEqual({
          sql,
          code: undefined,
          rows: 1,
        });
      }
    });

    it("nulls only donation_id, keeping tenant_id, when a donation a same-organization batch item names is deleted", async () => {
      const item = randomUUID();
      await expect(
        attempt(
          "owner",
          "insert into public.contribution_operation_batch_items (id, batch_id, tenant_id, donation_id) values ($1, $2, $3, $4)",
          [item, own.batch, own.tenant, own.donation],
          ["delete from public.donations where id = $1", [own.donation]],
          [
            "select tenant_id, donation_id from public.contribution_operation_batch_items where id = $1",
            [item],
          ],
        ),
      ).resolves.toEqual({
        rows: [{ tenant_id: own.tenant, donation_id: null }],
      });
    });

    it("nulls only the named column, keeping tenant_id, when any other SET NULL parent of these rows is deleted", async () => {
      const item = randomUUID();
      const batch = randomUUID();
      const event = randomUUID();
      const notice = randomUUID();
      await db.query("savepoint batch_keys_parents");

      try {
        await db.query(
          "insert into public.contribution_operation_batch_items (id, batch_id, tenant_id, staged_gift_id, operation_audit_event_id, task_id) values ($1, $2, $3, $4, $5, $6)",
          [
            item,
            own.batch,
            own.tenant,
            own.stagedGift,
            own.auditEvent,
            own.task,
          ],
        );
        await db.query(
          "insert into public.contribution_operation_batches (id, tenant_id, operation, activity_audit_event_id) values ($1, $2, 'resend_receipt', $3)",
          [batch, own.tenant, own.auditEvent],
        );
        await db.query(
          "insert into public.contribution_operation_audit_events (id, tenant_id, operation, source_surface, donor_id) values ($1, $2, 'donor_relink', 'contribution_hub', $3)",
          [event, own.tenant, own.donor],
        );
        await db.query(
          "insert into public.contribution_notification_events (id, tenant_id, idempotency_key, action_type, decision, email_send_log_id) values ($1, $2, $3, 'resend_receipt', 'sent', $4)",
          [notice, own.tenant, `batch-keys-${notice}`, own.emailLog],
        );
        await db.query("delete from public.staged_gifts where id = $1", [
          own.stagedGift,
        ]);
        await db.query(
          "delete from public.contribution_operation_audit_events where id = $1",
          [own.auditEvent],
        );
        await db.query(
          "delete from public.mission_control_tasks where id = $1",
          [own.task],
        );
        await db.query("delete from public.email_send_logs where id = $1", [
          own.emailLog,
        ]);
        await db.query("delete from public.donors where id = $1", [own.donor]);

        const { rows } = await db.query(
          `select
             (select row(tenant_id, staged_gift_id, operation_audit_event_id, task_id)::text from public.contribution_operation_batch_items where id = $1) as item,
             (select row(tenant_id, activity_audit_event_id)::text from public.contribution_operation_batches where id = $2) as batch,
             (select row(tenant_id, donor_id)::text from public.contribution_operation_audit_events where id = $3) as event,
             (select row(tenant_id, email_send_log_id)::text from public.contribution_notification_events where id = $4) as notice`,
          [item, batch, event, notice],
        );

        expect(rows).toEqual([
          {
            item: `(${own.tenant},,,)`,
            batch: `(${own.tenant},)`,
            event: `(${own.tenant},)`,
            notice: `(${own.tenant},)`,
          },
        ]);
      } finally {
        await db.query("rollback to savepoint batch_keys_parents");
      }
    });

    it("removes a batch's items with the batch, as before", async () => {
      const item = randomUUID();
      await expect(
        attempt(
          "owner",
          "insert into public.contribution_operation_batch_items (id, batch_id, tenant_id) values ($1, $2, $3)",
          [item, own.batch, own.tenant],
          [
            "delete from public.contribution_operation_batches where id = $1",
            [own.batch],
          ],
          [
            "select count(*)::int as items from public.contribution_operation_batch_items where id = $1",
            [item],
          ],
        ),
      ).resolves.toEqual({ rows: [{ items: 0 }] });
    });

    it("deletes a bulk-move operation that a retry points at, nulling only retry_of and keeping the retry's tenant_id", async () => {
      await expect(
        attempt(
          "owner",
          "delete from public.support_bulk_move_operations where id = $1",
          [own.operation],
          [
            "select tenant_id, retry_of from public.support_bulk_move_operations where id = $1",
            [own.retry],
          ],
        ),
      ).resolves.toEqual({ rows: [{ tenant_id: own.tenant, retry_of: null }] });
    });
  },
);
