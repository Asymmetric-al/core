import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import { T } from "../issue-2555/sweep-world";
import { withoutTriggers } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { claimRequest } from "../issue-620/harness";
import { by } from "./stored-effects";

export const IMPORTS = T("imports");
export const EFFECTS = T("import_effects");
export const EARLIER = T("reversal_prior_values");
export const OUTCOMES = T("row_outcomes");
export const REVIEWS = T("held_reviews");
export const REVERSALS = T("import_reversals");
export const ITEMS = T("reversal_items");
export const RESULTS = T("reversal_outcomes");
export const STEPS = T("reversal_steps");
export const TURNS = T("job_turns");
export const REVERSAL_TABLES = [REVERSALS, ITEMS, RESULTS, STEPS, TURNS];

const CHOOSE_AS_FOR_A_LARGE_TABLE =
  "set local enable_seqscan = off; set local jit = off";

export const withReads = async <Answer>(
  db: Client,
  table: string,
  task: () => Promise<Answer>,
): Promise<readonly [Answer, number]> => {
  const readSoFar = async () => {
    const { rows } = await db.query(
      `select (seq_tup_read + idx_tup_fetch)::int as n
         from pg_stat_xact_user_tables where relid = $1::regclass`,
      [table],
    );

    return z.object({ n: z.number() }).parse(rows[0]).n;
  };

  await db.query(CHOOSE_AS_FOR_A_LARGE_TABLE);
  const before = await readSoFar();
  const answer = await task();

  return [answer, (await readSoFar()) - before];
};

export const personAt = (index: number) =>
  `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;

const chained = (write: string | undefined): JsonObject =>
  write === undefined ? {} : { write_id: write };

export const wrote = (
  person: string,
  field: string,
  {
    write = randomUUID(),
    after,
    state = after === undefined ? "absent" : "value",
  }: {
    readonly write?: string;
    readonly after?: string;
    readonly state?: string;
  } = {},
) =>
  by(
    {
      kind: state === "value" ? "field_replaced" : "field_filled",
      part: "fill_in",
      field_key: field,
      write_id: write,
      before: {
        state,
        ...(state === "value" ? { type: "text", value: "Secret words" } : null),
        ...chained(after),
      },
    },
    person,
  );

export const tagged = (person: string, write: string, after?: string) =>
  by(
    {
      kind: "tags_changed",
      part: "fill_in",
      field_key: "tag",
      write_id: write,
      before: {
        state: after === undefined ? "absent" : "value",
        ...(after === undefined ? null : { type: "tag_set", value: "[]" }),
        ...chained(after),
      },
    },
    person,
  );

export interface SeedRow {
  readonly row: number;
  readonly effects: readonly JsonObject[];
  readonly said?: number | null;
  readonly place?: "import" | "held_review";
}

export async function addEffects(
  db: Client,
  importId: string,
  rows: readonly SeedRow[],
) {
  const given = JSON.stringify(
    rows.map(({ place = "import", ...seed }) => ({ ...seed, place })),
  );

  const list = `${IMPORTS} i
     cross join jsonb_array_elements($2::jsonb) with ordinality as r (item, place)
     cross join lateral jsonb_array_elements(r.item -> 'effects') with ordinality as n (effect, ordinal)`;

  await db.query(
    `insert into ${EFFECTS} (tenant_id, environment, import_id, row_number, ordinal, kind, part, stays, record_id,
       field_key, item_id, parent_id, write_id, written_in, written_by, retention_class)
     select i.tenant_id, i.environment, i.id, (r.item ->> 'row')::int, n.ordinal, e.kind, e.part,
            e.kind in ('restriction_added', 'evidence_kept'), e.record_id, e.field_key, e.item_id, e.parent_id,
            e.write_id, r.item ->> 'place', gen_random_uuid(), 'run_evidence'
       from ${list}
      cross join lateral jsonb_to_record(n.effect) as e (kind text, part text, record_id uuid, field_key text,
              item_id uuid, parent_id uuid, write_id uuid)
      where i.id = $1 order by r.place, n.ordinal`,
    [importId, given],
  );
  await db.query(
    `insert into ${EARLIER} (tenant_id, environment, import_id, row_number, ordinal, before_state, value_type,
       before_value, before_write_id, retention_class)
     select i.tenant_id, i.environment, i.id, (r.item ->> 'row')::int, n.ordinal, b.state, b.type, b.value,
            b.write_id, 'reversal_prior_values'
       from ${list}
      cross join lateral jsonb_to_record(n.effect -> 'before') as b (state text, type text, value text, write_id uuid)
      where i.id = $1 and n.effect ? 'before'`,
    [importId, given],
  );
}

interface ReviewedRow {
  readonly row: number;
  readonly said: number | null;
}

const storeReviews = async (
  db: Client,
  importId: string,
  rows: readonly ReviewedRow[],
) => {
  await db.query(
    `insert into ${REVIEWS} (tenant_id, environment, import_id, plan_revision, row_number, operation_id,
         import_revision, decision, outcome, actor_id, retention_class, matched_record_id, changed, captured_effects)
       select i.tenant_id, i.environment, i.id, 1, r.row, gen_random_uuid(), 1, 'bring_in', 'filled_in',
              gen_random_uuid(), 'run_evidence', gen_random_uuid(), true, r.said
         from ${IMPORTS} i cross join jsonb_to_recordset($2::jsonb) as r (row integer, said integer)
        where i.id = $1`,
    [importId, JSON.stringify(rows)],
  );
};

export async function addReviews(
  db: Client,
  importId: string,
  rows: readonly ReviewedRow[],
) {
  await withoutTriggers(db, [REVIEWS], async () => {
    await storeReviews(db, importId, rows);
  });
}

export async function seedEffects(
  db: Client,
  importId: string,
  rows: readonly SeedRow[],
) {
  await withoutTriggers(db, [OUTCOMES, EFFECTS, EARLIER, REVIEWS], async () => {
    for (const table of [EARLIER, EFFECTS, OUTCOMES, REVIEWS]) {
      await db.query(`delete from ${table} where import_id = $1`, [importId]);
    }

    const given = JSON.stringify(
      rows.map(({ said, place = "import", ...seed }) => ({
        ...seed,
        place,
        said: said === undefined ? seed.effects.length : said,
      })),
    );

    const list = `${IMPORTS} i cross join jsonb_to_recordset($2::jsonb)
         as r (row integer, said integer, place text, effects jsonb)`;

    await db.query(
      `insert into ${OUTCOMES} (tenant_id, environment, import_id, row_number, outcome, added_record_id,
                                  captured_effects, retention_class)
         select i.tenant_id, i.environment, i.id, r.row, 'added', gen_random_uuid(), r.said, 'run_evidence'
           from ${list} where i.id = $1 and r.place = 'import'`,
      [importId, given],
    );
    await storeReviews(
      db,
      importId,
      rows.flatMap(({ row, effects, said = effects.length, place }) =>
        place === "held_review" ? [{ row, said }] : [],
      ),
    );
    await addEffects(db, importId, rows);
  });
}

export const changeImport = async (
  db: Client,
  importId: string,
  changes: string,
) => {
  await withoutTriggers(db, [IMPORTS], async () => {
    await db.query(`update ${IMPORTS} set ${changes} where id = $1`, [
      importId,
    ]);
  });
};

export const recordOf = async (
  db: Client,
  table: string,
  where: string,
  values: readonly unknown[],
) => {
  const { rows } = await db.query(
    `select to_jsonb(t) as row from ${table} t where ${where}`,
    [...values],
  );

  return z
    .array(z.object({ row: z.record(z.string(), z.json()) }))
    .parse(rows)
    .map(({ row }) => row);
};

const unitSchema = z.looseObject({
  row_number: z.number(),
  ordinal: z.number(),
  target: z.string(),
  kind: z.string(),
  record_id: z.guid(),
  covered: z.number(),
  code: z.string().optional(),
});

export type Unit = z.infer<typeof unitSchema>;

const PASSES = new Map([
  ["field", "last_write"],
  ["tags", "last_write"],
  ["person", "untouched"],
  ["household", "untouched"],
]);

export const passing = ({
  row_number: row,
  ordinal,
  target,
  code,
}: Unit): JsonObject => ({
  row_number: row,
  ordinal,
  code: code ?? PASSES.get(target) ?? "unused",
});

export type Judge = (unit: Unit) => JsonObject | Promise<JsonObject>;

const pageSchema = z.object({
  data: z.looseObject({
    refusal: z.string().nullable(),
    has_next: z.boolean(),
    units: z.array(unitSchema),
  }),
});

const recordedSchema = z.object({
  data: z.object({
    outcome: z.literal("recorded"),
    state: z.string(),
    processed: z.number(),
    has_next: z.boolean(),
    request_id: z.guid().nullable(),
  }),
});

const preparingSchema = z.object({
  data: z.object({
    outcome: z.literal("preparing"),
    reversal_id: z.guid(),
    version: z.literal(1),
    request_id: z.guid(),
  }),
});

export interface Person {
  readonly user: string;
  readonly assignment?: string;
}

export const asPerson = ({ user, assignment = "" }: Person) => ({
  p_membership_id: assignment,
  p_actor_user_id: user,
});

export type Held = Awaited<ReturnType<typeof claimRequest>>;

export function preparing(world: RealWorld, importId: string) {
  const { rpc } = world.work;
  const staff = world.staffOf(world.A);

  const ask = async ({
    person = staff,
    operation = randomUUID(),
    id = importId,
    revision,
  }: {
    readonly person?: Person;
    readonly operation?: string | null;
    readonly id?: string;
    readonly revision: number | null;
  }) =>
    await rpc("prepare_import_reversal", {
      ...asPerson(person),
      p_operation_id: operation,
      p_import_id: id,
      p_expected_revision: revision,
    });

  const claim = async (request: string, size = 1000) =>
    await claimRequest(world, world.A, request, size);

  const fence = ({ request, token }: Held) => ({
    p_expected_tenant_id: world.A,
    p_dispatch_request_id: request,
    p_fencing_token: token,
  });

  const page = async (held: Held) =>
    await rpc("read_reversal_page", fence(held));

  const unitsOf = async (held: Held) => pageSchema.parse(await page(held)).data;

  const record = async (held: Held, decisions: Json) =>
    await rpc("record_reversal_page", {
      ...fence(held),
      p_decisions: decisions,
    });

  const job = async (request: string, tenant = world.A) =>
    await rpc("read_reversal_job", {
      p_expected_tenant_id: tenant,
      p_dispatch_request_id: request,
    });

  const interrupt = async (held: Held, code: string | null) =>
    await rpc("interrupt_reversal", { ...fence(held), p_code: code });

  const giveUp = async (request: string, token: number | null = null) =>
    await rpc("give_up_reversal", {
      p_expected_tenant_id: world.A,
      p_dispatch_request_id: request,
      p_held_token: token,
    });

  const started = async (revision: number) =>
    preparingSchema.parse(await ask({ revision })).data;

  const step = async (
    request: string,
    size: number,
    judge: Judge = passing,
  ) => {
    const held = await claim(request, size);
    const { units, has_next: more } = await unitsOf(held);

    const decisions = await Promise.all(
      units.map(async (unit) => await judge(unit)),
    );

    const { data } = recordedSchema.parse(await record(held, decisions));

    return { held, units, more, ...data };
  };

  const publish = async (
    revision: number,
    { size = 1000, judge = passing }: { size?: number; judge?: Judge } = {},
  ) => {
    const { reversal_id: reversalId, request_id: first } =
      await started(revision);

    const pages: Awaited<ReturnType<typeof step>>[] = [];
    let request: string | null = first;

    while (request !== null) {
      const done: Awaited<ReturnType<typeof step>> = await step(
        request,
        size,
        judge,
      );

      pages.push(done);
      request = done.request_id;
    }

    return { reversalId, pages, units: pages.flatMap(({ units }) => units) };
  };

  const summary = async (
    ids: readonly string[] = [importId],
    person: Person = staff,
  ) =>
    await rpc("read_import_reversals", {
      ...asPerson(person),
      p_import_ids: [...ids],
    });

  const items = async (
    reversalId: string,
    version: number,
    more: JsonObject = {},
    person: Person = staff,
  ) =>
    await rpc("read_reversal_items", {
      ...asPerson(person),
      p_import_id: importId,
      p_reversal_id: reversalId,
      p_version: version,
      p_bucket: null,
      p_family: null,
      p_reason: null,
      p_after_page_key: null,
      p_limit: 1000,
      ...more,
    });

  return {
    ask,
    claim,
    page,
    unitsOf,
    record,
    job,
    interrupt,
    giveUp,
    started,
    step,
    publish,
    summary,
    items,
  };
}

export type Preparing = ReturnType<typeof preparing>;
