import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import { by, created } from "../issue-2586/stored-effects";
import {
  EFFECTS,
  ITEMS,
  passing,
  RESULTS,
  REVERSALS,
} from "../issue-2586/stored-reversals";
import type { Judge, Preparing } from "../issue-2586/stored-reversals";

const STAND_IN = readFileSync(
  new URL("people-owner.sql", import.meta.url),
  "utf-8",
);

const SEAM = [
  "tenant_guard.lock_people_corrections(uuid, jsonb)",
  "tenant_guard.correct_people_record(uuid, jsonb)",
];

export const connectOwner = async (db: Client) => {
  const { rows } = await db.query(
    "select pg_get_functiondef(f::regprocedure) as body from unnest($1::text[]) f",
    [SEAM],
  );

  const shipped = z.array(z.object({ body: z.string() })).parse(rows);

  await db.query(STAND_IN);

  const disconnect = async () => {
    for (const { body } of shipped) {
      await db.query(body);
    }
  };

  return {
    disconnect,
    remove: async () => {
      await disconnect();
      await db.query("drop schema people_owner cascade");
    },
  };
};

const storedSchema = z.object({
  state: z.enum(["absent", "null", "empty", "value"]),
  type: z.string().optional(),
  value: z.string().optional(),
  write_id: z.guid().optional(),
});

export type Stored = z.infer<typeof storedSchema>;

export const text = (value: string): Stored => ({
  state: "value",
  type: "text",
  value,
});

export const tagSet = (...tags: readonly string[]): Stored => ({
  state: "value",
  type: "tag_set",
  value: JSON.stringify(tags),
});

const writtenSchema = z.object({ write_id: z.guid(), before: storedSchema });

const addedSchema = z.object({ id: z.guid(), write_id: z.guid() });

const lifeSchema = z.object({
  is_archived: z.boolean(),
  donor_status: z.string(),
  lifecycle: z.string(),
});

const detailSchema = z.object({
  is_wrong: z.boolean(),
  ended_on: z.string().nullable(),
});

const historySchema = z.array(
  z.object({
    what: z.string(),
    origin: z.string(),
    actor_id: z.guid().nullable(),
    confirmed_by: z.guid().nullable(),
  }),
);

interface Added {
  readonly id: string;
  readonly effects: readonly JsonObject[];
}

export function peopleOf(db: Client, tenant: string) {
  const happened = async (
    record: string,
    what: string,
    {
      detail = null,
      importId = null,
    }: {
      readonly detail?: string | null;
      readonly importId?: string | null;
    } = {},
  ) => {
    await db.query(
      "select from people_owner.records where tenant_id = $1 and id = $2 for update",
      [tenant, record],
    );
    await db.query(
      `insert into people_owner.history (tenant_id, record_id, detail_id, what, origin, import_id)
       values ($1, $2, $3, $4, case when $5::uuid is null then 'staff' else 'import' end, $5)`,
      [tenant, record, detail, what, importId],
    );
  };

  const record = async (
    kind: "person" | "household",
    importId: string | null = null,
    id: string = randomUUID(),
  ) => {
    await db.query(
      "insert into people_owner.records (tenant_id, id, kind) values ($1, $2, $3)",
      [tenant, id, kind],
    );
    await happened(id, "existed", { importId });

    return id;
  };

  const write = async (
    person: string,
    field: string,
    after: Stored,
    importId: string | null = null,
  ) => {
    const { rows } = await db.query(
      `select write_id, before from people_owner.write_field($1, $2, $3, $4, $5, $6,
         case when $7::uuid is null then 'staff' else 'import' end, $7)`,
      [
        tenant,
        person,
        field,
        after.state,
        after.type ?? null,
        after.value ?? null,
        importId,
      ],
    );

    return writtenSchema.parse(rows[0]);
  };

  const add = async (
    person: string,
    kind: string,
    {
      field = null,
      parent = null,
      importId = null,
    }: {
      readonly field?: string | null;
      readonly parent?: string | null;
      readonly importId?: string | null;
    } = {},
  ) => {
    const { rows } = await db.query(
      "select id, write_id from people_owner.add_detail($1, $2, $3, $4, $5, $6)",
      [tenant, person, kind, field, parent, importId],
    );

    const { id, write_id: writeId } = addedSchema.parse(rows[0]);

    return { id, writeId };
  };

  const archive = async (person: string) => {
    await db.query(
      `update people_owner.records set import_archived_at = now(), donor_status = 'archived'
        where tenant_id = $1 and id = $2`,
      [tenant, person],
    );
  };

  const unarchive = async (person: string, importId: string) => {
    await happened(person, "unarchived", { importId });

    const { rowCount } = await db.query(
      `update people_owner.records set import_archived_at = null, donor_status = 'active'
        where tenant_id = $1 and id = $2 and import_archived_at is not null`,
      [tenant, person],
    );

    if (rowCount !== 1) {
      throw new Error("Nobody was archived");
    }
  };

  const end = async (
    person: string,
    detail: string,
    day: string | null,
    importId: string | null = null,
  ) => {
    const writeId = randomUUID();

    await happened(person, "edit", { detail, importId });

    const { rows } = await db.query(
      `update people_owner.details d set ended_on = $3, end_write = $4
         from people_owner.details o
        where d.tenant_id = $1 and d.id = $2 and o.tenant_id = d.tenant_id and o.id = d.id
       returning $4::uuid as write_id, jsonb_strip_nulls(jsonb_build_object(
         'state', case when o.end_write is null then 'absent' when o.ended_on is null then 'null' else 'value' end,
         'type', case when o.ended_on is not null then 'date' end, 'value', o.ended_on, 'write_id', o.end_write)) as before`,
      [tenant, detail, day, writeId],
    );

    return writtenSchema.parse(rows[0]);
  };

  const field = async (person: string, key: string) => {
    const { rows } = await db.query(
      `select jsonb_strip_nulls(jsonb_build_object('state', state, 'type', value_type, 'value', value,
                'write_id', write_id)) as stored
         from people_owner.fields where tenant_id = $1 and record_id = $2 and field_key = $3`,
      [tenant, person, key],
    );

    return z.object({ stored: storedSchema }).parse(rows[0]).stored;
  };

  const detail = async (id: string) => {
    const { rows } = await db.query(
      `select entered_in_error_at is not null as is_wrong, ended_on from people_owner.details
        where tenant_id = $1 and id = $2`,
      [tenant, id],
    );

    return detailSchema.parse(rows[0]);
  };

  const life = async (id: string) => {
    const { rows } = await db.query(
      `select import_archived_at is not null as is_archived, donor_status, lifecycle from people_owner.records
        where tenant_id = $1 and id = $2`,
      [tenant, id],
    );

    return lifeSchema.parse(rows[0]);
  };

  const isHeld = async (id: string) => {
    const { rows } = await db.query(
      `select coalesce($1 = any (current_setting('people_owner.held', true)::uuid[]), false) as is_held`,
      [id],
    );

    return z.object({ is_held: z.boolean() }).parse(rows[0]).is_held;
  };

  const history = async (id: string) => {
    const { rows } = await db.query(
      `select what, origin, actor_id, confirmed_by from people_owner.history
        where tenant_id = $1 and record_id = $2 order by seq`,
      [tenant, id],
    );

    return historySchema.parse(rows);
  };

  const erase = async (id: string) => {
    await db.query(
      "update people_owner.records set erased_at = now() where tenant_id = $1 and id = $2",
      [tenant, id],
    );
  };

  const snapshot = async () => {
    const { rows } = await db.query(
      `select jsonb_build_object(
         'records', (select jsonb_agg(to_jsonb(r) order by r.id) from people_owner.records r where r.tenant_id = $1),
         'fields', (select jsonb_agg(to_jsonb(f) order by f.record_id, f.field_key) from people_owner.fields f
                     where f.tenant_id = $1 and f.state <> 'absent'),
         'details', (select jsonb_agg(to_jsonb(d) order by d.id) from people_owner.details d
                      where d.tenant_id = $1 and d.entered_in_error_at is null)) as state`,
      [tenant],
    );

    return z.object({ state: z.json() }).parse(rows[0]).state;
  };

  return {
    happened,
    record,
    write,
    add,
    archive,
    unarchive,
    end,
    field,
    detail,
    life,
    isHeld,
    history,
    erase,
    snapshot,
  };
}

export type People = ReturnType<typeof peopleOf>;

const kindOfWrite = (before: Stored, after: Stored) => {
  if (before.state !== "value") {
    return "field_filled";
  }

  return after.state === "value" ? "field_replaced" : "field_cleared";
};

export function importing(people: People, importId: string) {
  const addition = async (
    person: string,
    [kind, effect, part]: readonly [string, string, string],
    more: { readonly field?: string; readonly parent?: string } = {},
  ): Promise<Added> => {
    const { id, writeId } = await people.add(person, kind, {
      ...more,
      importId,
    });

    return {
      id,
      effects: [
        by(
          {
            kind: effect,
            part,
            write_id: writeId,
            ...(kind === "mailbox" ? null : { item_id: id }),
            ...(more.field === undefined ? null : { field_key: more.field }),
            ...(more.parent === undefined ? null : { parent_id: more.parent }),
          },
          person,
        ),
      ],
    };
  };

  const field = async (person: string, key: string, after: Stored) => {
    const written = await people.write(person, key, after, importId);

    return by(
      {
        kind: kindOfWrite(written.before, after),
        part: "fill_in",
        field_key: key,
        ...written,
      },
      person,
    );
  };

  const tags = async (person: string, ...set: readonly string[]) =>
    by(
      {
        kind: "tags_changed",
        part: "fill_in",
        field_key: "tag",
        ...(await people.write(person, "tag", tagSet(...set), importId)),
      },
      person,
    );

  const contact = async (person: string, key: string) =>
    await addition(person, ["contact", "contact_added", "fill_in"], {
      field: key,
    });

  const mainContact = async (person: string, key: string): Promise<Added> => {
    const { id, effects } = await contact(person, key);
    const isMain = { state: "value", type: "detail", value: id } as const;

    const written = await people.write(person, `main/${key}`, isMain, importId);

    return {
      id,
      effects: [
        ...effects,
        by(
          {
            kind: "contact_made_main",
            part: "fill_in",
            field_key: key,
            item_id: id,
            ...written,
          },
          person,
        ),
      ],
    };
  };

  const address = async (
    person: string,
    ...ended: readonly string[]
  ): Promise<Added> => {
    const { id, effects } = await addition(
      person,
      ["address", "address_added", "fill_in"],
      { field: "address" },
    );

    const all = [...effects];

    for (const old of ended) {
      all.push(
        by(
          {
            kind: "address_ended",
            part: "fill_in",
            field_key: "address",
            item_id: old,
            parent_id: id,
            ...(await people.end(person, old, "2026-12-01", importId)),
          },
          person,
        ),
      );
    }

    return { id, effects: all };
  };

  return {
    field,
    tags,
    contact,
    mainContact,
    address,
    list: async (person: string) =>
      await addition(person, ["list", "list_joined", "fill_in"], {
        field: "list",
        parent: randomUUID(),
      }),
    mailbox: async (person: string) =>
      await addition(person, ["mailbox", "mailbox_shared", "fill_in"], {
        field: "email",
      }),
    link: async (person: string, household: string) =>
      await addition(person, ["link", "household_linked", "household"], {
        parent: household,
      }),
    restriction: async (person: string) =>
      await addition(
        person,
        ["restriction", "restriction_added", "restriction"],
        { field: "no_mail" },
      ),
    evidence: async (person: string) =>
      await addition(person, ["evidence", "evidence_kept", "opt_in"], {
        field: "opted_in",
      }),
    person: async (id?: string): Promise<Added> => {
      const person = await people.record("person", importId, id);

      return { id: person, effects: [created(person)] };
    },
    restored: async (person: string) => {
      await people.unarchive(person, importId);

      return by({ kind: "person_unarchived", part: "person" }, person);
    },
    household: async (person: string): Promise<Added> => {
      const id = await people.record("household", importId);

      return {
        id,
        effects: [
          by(
            { kind: "household_created", part: "household", item_id: id },
            person,
          ),
        ],
      };
    },
  };
}

export type Importing = ReturnType<typeof importing>;

const pageSchema = z.object({
  interrupted: z.string().nullable(),
  last_rank: z.number(),
  last_no: z.number(),
  examined: z.number().nullable(),
  applied: z.number().nullable(),
});

const lineSchema = z.object({
  record_id: z.guid(),
  target: z.string(),
  planned: z.string(),
  code: z.string().nullable(),
});

export type Page = z.infer<typeof pageSchema>;

export function correcting(
  db: Client,
  tenant: string,
  importId: string,
  prepare: Preparing,
) {
  const judge: Judge = async (unit) => {
    if (unit.code !== undefined) {
      return passing(unit);
    }

    const { rows } = await db.query(
      `select people_owner.verdict($1, $2::jsonb || jsonb_build_object('import_id', $3::uuid), true) as code`,
      [tenant, JSON.stringify(unit), importId],
    );

    return {
      row_number: unit.row_number,
      ordinal: unit.ordinal,
      code: z.object({ code: z.string() }).parse(rows[0]).code,
    };
  };

  const prepared = async (revision: number, size = 1000) =>
    (await prepare.publish(revision, { judge, size })).reversalId;

  const confirm = async (reversalId: string) => {
    await db.query(
      `update ${REVERSALS}
          set state = 'running', version = version + 1, generation = 2, next_chunk = 1,
              confirmed_at = clock_timestamp(), last_progress_at = clock_timestamp(),
              confirmed_by = prepared_by, confirm_profile = prepare_profile, confirm_assignment = prepare_assignment,
              acting_user = prepared_by, acting_profile = prepare_profile, acting_assignment = prepare_assignment
        where reversal_id = $1`,
      [reversalId],
    );
  };

  const page = async (reversalId: string, size = 1000) => {
    await db.query("savepoint page");

    try {
      await db.query("set local role tenant_guard");

      const { rows } = await db.query(
        "select people_owner.run_page($1, $2, $3) as page",
        [tenant, reversalId, size],
      );

      await db.query("reset role");
      await db.query("select set_config('app.current_tenant_id', '', true)");
      await db.query("release savepoint page");

      return z.object({ page: pageSchema }).parse(rows[0]).page;
    } catch (error) {
      await db.query("rollback to savepoint page");
      throw error;
    }
  };

  const left = async (reversalId: string) => {
    const { rows } = await db.query(
      `select (ready - examined)::int as left from ${REVERSALS} where reversal_id = $1`,
      [reversalId],
    );

    return z.object({ left: z.number() }).parse(rows[0]).left;
  };

  const all = async (reversalId: string, size = 1000) => {
    const pages: Page[] = [];

    while ((await left(reversalId)) > 0) {
      const done = await page(reversalId, size);

      if (done.interrupted !== null) {
        throw new Error(done.interrupted);
      }

      pages.push(done);
    }

    return pages;
  };

  const lines = async (reversalId: string) => {
    const { rows } = await db.query(
      `select e.record_id, tenant_guard.reversal_target(e.kind, e.field_key, e.item_id, e.parent_id) as target,
              i.bucket || ' ' || i.reason as planned, o.code
         from ${ITEMS} i
         join ${EFFECTS} e using (tenant_id, environment, import_id, row_number, ordinal)
         left join ${RESULTS} o using (tenant_id, environment, import_id, reversal_id, item_no)
        where i.reversal_id = $1 order by i.item_no`,
      [reversalId],
    );

    return z.array(lineSchema).parse(rows);
  };

  const planned = async (reversalId: string, person: string) =>
    Object.fromEntries(
      (await lines(reversalId)).flatMap((line) =>
        line.record_id === person ? [[line.target, line.planned]] : [],
      ),
    );

  const outcomes = async (reversalId: string, person: string) =>
    Object.fromEntries(
      (await lines(reversalId)).flatMap(({ record_id: id, target, code }) =>
        id === person && code !== null ? [[target, code]] : [],
      ),
    );

  const takeBack = async (revision: number, size = 1000) => {
    const reversalId = await prepared(revision);
    await confirm(reversalId);

    return { reversalId, pages: await all(reversalId, size) };
  };

  return {
    judge,
    prepared,
    confirm,
    page,
    all,
    left,
    lines,
    planned,
    outcomes,
    takeBack,
  };
}

export type Correcting = ReturnType<typeof correcting>;

export const tell = async (
  db: Client,
  place: "lock" | number,
  answer: Json,
) => {
  await db.query(
    "insert into people_owner.told (place, answer) values ($1, $2)",
    [place.toString(), JSON.stringify(answer)],
  );
};

export const askAgain = async (db: Client) => {
  await db.query("truncate people_owner.told");
};
