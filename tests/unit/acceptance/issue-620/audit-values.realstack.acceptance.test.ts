import { randomUUID } from "node:crypto";

import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { AUDIT, AUDIT_VALUES, valueOf } from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL;
const first = randomUUID();
const second = randomUUID();
const record = randomUUID();
const other = randomUUID();
const event = randomUUID();
const actor = randomUUID();

const timestamp: unknown = expect.stringMatching(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
);

describe.skipIf(!ADMIN_URL)("#620 CRM audit values", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1, 'First', $2), ($3, 'Second', $4)",
      [first, `audit-${first}`, second, `audit-${second}`],
    );
    await db.query("select tenant_guard.enter($1)", [first]);
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  const history = (tenant: string, type: string, id: string) =>
    valueOf(
      db,
      "select jsonb_agg(to_jsonb(e)) as value from private.crm_audit_history($1, $2, $3) e",
      [tenant, type, id],
    );

  const erase = () =>
    valueOf(
      db,
      "select private.erase_crm_audit_values($1, 'note', $2)::int as value",
      [first, record],
    );

  const refused = async (sql: string, code: string, args: string[] = []) => {
    await db.query("savepoint attempt");
    await expect(db.query(sql, args), sql).rejects.toMatchObject({ code });
    await db.query("rollback to savepoint attempt");
  };

  const write = async (
    tenant: string,
    type: string,
    id: string,
    eventId: string,
    text: string,
  ) => {
    await db.query(
      `insert into ${AUDIT}
         (tenant_id, id, resource_type, resource_id, actor_profile_id, actor_kind, source_surface, operation, changed_fields)
       values ($1, $2, $3, $4, $5, 'human', 'crm_record', 'record.edit', '{body}')`,
      [tenant, eventId, type, id, actor],
    );
    await db.query(
      `insert into private.crm_audit_values (tenant_id, event_id, reason, before_snapshot, after_snapshot)
       values ($1, $2, $3, $4, $5)`,
      [
        tenant,
        eventId,
        `reason-${text}`,
        { body: `before-${text}` },
        { body: text },
      ],
    );
  };

  it("clears only the entered tenant's exact record and keeps attributable history", async () => {
    await write(first, "note", record, event, "one");
    await write(first, "party", record, randomUUID(), "another kind");
    await write(first, "note", other, randomUUID(), "another record");
    await write(second, "note", record, event, "another tenant");
    await db.query("set constraints all immediate");

    const fact = {
      tenant_id: first,
      id: event,
      resource_type: "note",
      resource_id: record,
      actor_profile_id: actor,
      actor_kind: "human",
      operation: "record.edit",
      source_surface: "crm_record",
      created_at: timestamp,
      changed_fields: ["body"],
      left_out: [],
    };

    await expect(
      valueOf(
        db,
        `select to_jsonb(e) as value from ${AUDIT} e where tenant_id=$1 and id=$2`,
        [first, event],
      ),
    ).resolves.toEqual(fact);
    await expect(history(first, "note", record)).resolves.toEqual([
      {
        ...fact,
        reason: "reason-one",
        before_snapshot: { body: "before-one" },
        after_snapshot: { body: "one" },
        erased_at: null,
      },
    ]);

    await expect(erase()).resolves.toBe(1);
    await expect(erase()).resolves.toBe(0);
    await expect(history(first, "note", record)).resolves.toEqual([
      {
        ...fact,
        reason: null,
        before_snapshot: null,
        after_snapshot: null,
        erased_at: timestamp,
      },
    ]);
    await expect(history(first, "party", record)).resolves.toMatchObject([
      { after_snapshot: { body: "another kind" } },
    ]);
    await expect(history(first, "note", other)).resolves.toMatchObject([
      { after_snapshot: { body: "another record" } },
    ]);
    await expect(
      valueOf(
        db,
        "select after_snapshot as value from private.crm_audit_values where tenant_id=$1 and event_id=$2",
        [second, event],
      ),
    ).resolves.toEqual({ body: "another tenant" });
  });

  it("clears every event for one record while preserving each omission", async () => {
    await write(first, "party", record, event, "latest");
    await db.query(
      `insert into ${AUDIT} (tenant_id, id, actor_kind, operation, resource_type, resource_id, source_surface, changed_fields, left_out)
       values ($1, $2, 'system', 'person.create', 'party', $3, 'api', '{first_name}', '{email}')`,
      [first, other, record],
    );
    await db.query(
      `insert into ${AUDIT_VALUES} (tenant_id, event_id, after_snapshot) values ($1, $2, $3)`,
      [first, other, { first_name: "Original" }],
    );
    await expect(
      valueOf(
        db,
        "select private.erase_crm_audit_values($1, 'party', $2)::int as value",
        [first, record],
      ),
    ).resolves.toBe(2);
    await expect(history(first, "party", record)).resolves.toMatchObject([
      {
        id: other,
        changed_fields: ["first_name"],
        left_out: ["email"],
        after_snapshot: null,
        erased_at: timestamp,
      },
      {
        id: event,
        changed_fields: ["body"],
        left_out: [],
        after_snapshot: null,
        erased_at: timestamp,
      },
    ]);
  });

  it("rejects an unentered or different organization even for the internal reader and eraser", async () => {
    expect.assertions(4);
    await write(second, "note", record, event, "unrelated");

    for (const tenant of [second, first]) {
      if (tenant === first) {
        await db.query("select set_config('app.current_tenant_id', '', true)");
      }

      for (const name of ["crm_audit_history", "erase_crm_audit_values"]) {
        await refused(
          `select * from private.${name}($1, 'note', $2)`,
          "42501",
          [tenant, record],
        );
      }
    }
  });

  it("gives the guard only tenant-scoped insert and exposes no read or erasure entry", async () => {
    await expect(
      valueOf(
        db,
        `select count(*)::int as value
         from unnest(array['anon','authenticated','service_role','tenant_guard']) r
        where has_function_privilege(r, 'private.crm_audit_history(uuid,text,uuid)', 'execute')
           or has_function_privilege(r, 'private.erase_crm_audit_values(uuid,text,uuid)', 'execute')
           or has_table_privilege(r, '${AUDIT_VALUES}', 'select,update,delete,truncate')
           or (r <> 'tenant_guard' and has_table_privilege(r, '${AUDIT_VALUES}', 'insert'))`,
      ),
    ).resolves.toBe(0);
    await db.query("set local role tenant_guard");
    await write(first, "note", record, event, "permitted");
    await refused(
      `insert into ${AUDIT_VALUES} (tenant_id, event_id, after_snapshot) values ($1, $2, '{}')`,
      "42501",
      [second, event],
    );
  });

  it("keeps values, input context and omitted fields out of the permanent field list", async () => {
    expect.assertions(6);

    for (const [changed, omitted] of [
      ["ana@example.org", "{}"],
      ["Ana", "{}"],
      ["phone_country", "{}"],
      ["typed_email", "{}"],
      ["first_name", "{ana@example.org}"],
      ["email", "{email}"],
    ] as const) {
      await refused(
        `insert into ${AUDIT} (tenant_id, actor_kind, operation, resource_type, resource_id, source_surface, changed_fields, left_out)
         values ($1, 'system', 'person.create', 'party', $2, 'api', array[$3::text], $4)`,
        "23514",
        [first, record, changed, omitted],
      );
    }
  });

  it("requires one values row in the same tenant for every event", async () => {
    expect.assertions(3);
    await db.query(
      `insert into ${AUDIT} (tenant_id, id, actor_kind, operation, resource_type, resource_id, source_surface, changed_fields)
       values ($1, $2, 'system', 'record.edit', 'note', $3, 'api', '{body}')`,
      [first, event, record],
    );
    await refused("set constraints all immediate", "23503");

    const insert = `insert into ${AUDIT_VALUES} (tenant_id, event_id, after_snapshot) values ($1, $2, '{}')`;

    await refused(insert, "23503", [second, event]);
    await db.query(insert, [first, event]);
    await refused(insert, "23505", [first, event]);
    await db.query("set constraints all immediate");
  });

  it("refuses edits, partial clearance, deletion and restoration", async () => {
    await write(first, "note", record, event, "preserved");
    await db.query("set constraints all immediate");

    for (const change of [
      "reason = 'changed'",
      "before_snapshot = null",
      "after_snapshot = '{}'",
      "erased_at = now(), before_snapshot = null, after_snapshot = null",
      "erased_at = now(), reason = null, before_snapshot = null, after_snapshot = null, event_id = gen_random_uuid()",
    ]) {
      await refused(
        `update ${AUDIT_VALUES} set ${change} where tenant_id = $1`,
        "23514",
        [first],
      );
    }

    await refused(`delete from ${AUDIT_VALUES} where tenant_id = $1`, "23514", [
      first,
    ]);
    await refused(`truncate ${AUDIT_VALUES} cascade`, "23514");
    await expect(erase()).resolves.toBe(1);
    await refused(
      `update ${AUDIT_VALUES} set after_snapshot = '{}', erased_at = null where tenant_id = $1`,
      "23514",
      [first],
    );
    await refused(
      `update ${AUDIT_VALUES} set erased_at = now() where tenant_id = $1`,
      "23514",
      [first],
    );
    await refused(`delete from ${AUDIT_VALUES} where tenant_id = $1`, "23514", [
      first,
    ]);
  });
});
