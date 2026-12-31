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
  test,
} from "vitest";
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { age, sweeping } from "../issue-2555/sweep-world";
import {
  checkRows,
  readImport,
  stage,
  target,
  turnOn,
} from "../issue-2557/harness";
import {
  callAs,
  realWorld,
  removeWorld,
  inOrder,
} from "../issue-2557/real-world";
import type { RealWorld, Step } from "../issue-2557/real-world";
import { checkedWith, FIELDS, matchedWith } from "../issue-2559/harness";
import { valueScenarios } from "./value-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const detail = z.object({
  data: z.object({
    discard_at: z.string(),
    import: z.object({
      revision: z.number(),
      mapping_version: z.number(),
      status: z.string(),
    }),
  }),
});

const listed = z.object({
  data: z.object({
    imports: z.array(z.object({ id: z.string(), discard_at: z.string() })),
  }),
});

const DAY = 86_400_000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2565 the migrate job provides a local database for value choices",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

async function checkedDraft(world: RealWorld) {
  await turnOn(world);
  const s = stage(world);
  s.offer([
    ...FIELDS,
    {
      key: "frequency",
      kind: "option",
      label: "Frequency",
      required: false,
      cardinality: "single",
      options: {
        allowsOpenValues: true,
        choices: [{ id: "freq_m", label: "Monthly" }],
      },
    },
  ]);

  const { id, revision } = await checkedWith(
    s,
    "Name,Frequency\nAna,Monthly\nBen,MONTH-ly.\nCy,Once\nDi,",
    matchedWith({}, ["name", "frequency"]),
  );

  return { s, id, revision };
}

describe.skipIf(!ADMIN_URL)("#2565 versioned option choices", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  describe("the values of a column on the database", () => {
    valueScenarios(async () => await realWorld(db));
  });

  const setup = async () => {
    const world = await realWorld(db);
    const { s, id, revision } = await checkedDraft(world);

    const member = world.staffOf(world.A);
    const held = { p_tenant_id: world.A, p_import_id: id };

    const request = {
      ...held,
      p_expected_revision: revision,
      p_operation_id: randomUUID(),
      p_row: 2,
      p_column: 2,
      p_option_id: "freq_m",
    };

    const read = async () =>
      detail.parse(await callAs(db, member, "read_data_import", held)).data;

    const notices = async () => {
      const one = await read();

      const many = listed.parse(
        await callAs(db, member, "read_data_imports", {
          p_tenant_id: world.A,
          p_needs_attention: false,
          p_kind: null,
          p_status: null,
          p_started_by: null,
          p_from: null,
          p_to: null,
          p_page: 1,
          p_page_size: 20,
        }),
      ).data;

      expect(many.imports.find((row) => row.id === id)?.discard_at).toBe(
        one.discard_at,
      );

      return { due: Date.parse(one.discard_at), ...one.import };
    };

    const values = async () =>
      await world.work.rpc("read_import_option_values", {
        p_membership_id: member.assignment ?? null,
        p_actor_user_id: member.user,
        p_import_id: id,
        p_column: 2,
        p_after_row: 0,
        p_limit: 20,
        p_search: null,
      });

    const save = async () =>
      await callAs(db, member, "record_data_import_value", request);

    return { world, s, id, revision, member, request, save, notices, values };
  };

  it("moves both notices on day 13 only on a new choice and survives the old deadline", async () => {
    const { world, id, revision, notices, values, save } = await setup();
    await age(db, id, 13);
    const old = await notices();
    expect(old.due - Date.now()).toBeGreaterThan(DAY - 60_000);
    expect(old.due - Date.now()).toBeLessThan(DAY + 60_000);

    await expect(values()).resolves.toMatchObject({
      data: {
        outcome: "found",
        values: [
          { row: 2, source: "Monthly", rows: 2 },
          { row: 4, source: "Once", rows: 1 },
        ],
      },
    });
    await expect(notices()).resolves.toEqual(old);
    await expect(save()).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    const saved = await notices();

    expect(saved.revision).toBe(revision + 1);
    expect(saved.mapping_version).toBe(old.mapping_version + 1);
    expect(saved.due - old.due).toBeGreaterThanOrEqual(13 * DAY);
    await expect(save()).resolves.toMatchObject({
      data: { outcome: "existing" },
    });
    await expect(values()).resolves.toMatchObject({
      data: {
        values: [
          { row: 2, optionId: "freq_m", decided: true },
          { row: 4, decided: false },
        ],
      },
    });
    await expect(notices()).resolves.toEqual(saved);

    await age(db, id, 2);
    await sweeping(db, world).sweep();
    await expect(notices()).resolves.toEqual({
      ...saved,
      due: saved.due - 2 * DAY,
    });
  });

  it("scopes a choice to the checked cell and staff assignment, and binds retries to the original input", async () => {
    const { world, member, request, save, notices } = await setup();
    const stranger = world.staffOf(world.B);

    const wrong = await callAs(db, stranger, "record_data_import_value", {
      ...request,
      p_tenant_id: world.B,
    });

    expect(wrong).toMatchObject({ data: { outcome: "not_found" } });

    await expect(
      world.work.rpc("read_import_option_values", {
        p_actor_user_id: stranger.user,
        p_membership_id: stranger.assignment ?? null,
        p_import_id: request.p_import_id,
        p_column: 2,
        p_after_row: 0,
        p_limit: 20,
        p_search: null,
      }),
    ).resolves.toMatchObject({ data: { outcome: "not_found" } });
    await expect(
      callAs(db, member, "record_data_import_value", {
        ...request,
        p_column: 1,
      }),
    ).resolves.toMatchObject({ data: { outcome: "not_found" } });
    await expect(
      callAs(db, member, "record_data_import_value", { ...request, p_row: 5 }),
    ).resolves.toMatchObject({ data: { outcome: "not_found" } });
    await expect(save()).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });

    const before = await notices();

    await expect(
      callAs(db, member, "record_data_import_value", {
        ...request,
        p_option_id: null,
      }),
    ).resolves.toMatchObject({ code: "22023" });
    await expect(notices()).resolves.toEqual(before);
    await world.endAssignment(world.A);
    await expect(save()).resolves.toMatchObject({ code: "42501" });
  });

  it("searches the variants of a group on the server and pages by first row", async () => {
    const { world, id, member } = await setup();

    const page = async (after: number, search: string | null) =>
      await world.work.rpc("read_import_option_values", {
        p_actor_user_id: member.user,
        p_membership_id: member.assignment ?? null,
        p_import_id: id,
        p_column: 2,
        p_after_row: after,
        p_limit: 1,
        p_search: search,
      });

    await expect(page(0, "th-ly")).resolves.toMatchObject({
      data: { values: [{ row: 2, rows: 2, source: "Monthly" }] },
    });
    await expect(page(2, null)).resolves.toMatchObject({
      data: { values: [{ row: 4, rows: 1, source: "Once" }] },
    });
    await expect(page(4, null)).resolves.toMatchObject({
      data: { values: [] },
    });
  });

  it("offers existing choices to a preparer and refuses hidden values, inaccessible fields and arbitrary IDs", async () => {
    const { s, id, revision, notices } = await setup();
    const initial = await notices();
    const given = { importId: id, column: 2 };

    const choice = {
      ...given,
      expectedRevision: revision,
      operationId: randomUUID(),
      row: 2,
      optionId: "freq_m",
    };

    const read = async (hidden = false) =>
      await s.queries.readValues(s.caller(), given, { hidden });

    const choose = async (optionId: string, hidden = false) =>
      await s.commands.chooseValue(s.caller(), { ...choice, optionId }, hidden);

    await expect(read()).resolves.toMatchObject({
      outcome: "found",
      revision,
      options: [{ id: "freq_m", label: "Monthly" }],
      values: [
        { row: 2, rows: 2, source: "Monthly", decided: false },
        { row: 4, rows: 1, source: "Once", decided: false },
      ],
    });

    await expect(read(true)).resolves.toMatchObject({ outcome: "refused" });
    await expect(choose("freq_m", true)).resolves.toMatchObject({
      outcome: "refused",
    });
    await expect(choose("Monthly")).resolves.toMatchObject({
      outcome: "refused",
    });
    await expect(choose("not-an-option")).resolves.toMatchObject({
      outcome: "refused",
    });

    s.answers.mayEdit = (key) => key !== "frequency";
    await expect(read()).resolves.toMatchObject({
      outcome: "refused",
      code: "field_not_editable",
    });
    await expect(choose("freq_m")).resolves.toMatchObject({
      outcome: "refused",
      code: "field_not_editable",
    });
    await expect(notices()).resolves.toEqual(initial);

    s.answers.mayEdit = () => true;
    await expect(choose("freq_m")).resolves.toMatchObject({
      outcome: "recorded",
    });
    await expect(choose("freq_m")).resolves.toMatchObject({
      outcome: "existing",
    });
    await expect(read()).resolves.toMatchObject({
      revision: revision + 1,
      values: [{ optionId: "freq_m", decided: true }, { decided: false }],
    });
  });

  it("reopens a changed draft by the current option label and withdraws a deleted choice without touching the draft", async () => {
    const { s, id, save, notices } = await setup();
    await expect(save()).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    const saved = await notices();

    const read = async (choices: { id: string; label: string }[]) => {
      s.offer([
        ...FIELDS,
        {
          key: "frequency",
          kind: "option",
          label: "Frequency",
          required: false,
          cardinality: "single",
          options: { allowsOpenValues: true, choices },
        },
      ]);

      return await s.queries.readValues(s.caller(), {
        importId: id,
        column: 2,
      });
    };

    await expect(s.queries.readImport(s.caller(), id)).resolves.toMatchObject({
      prepared: { hasValueChoices: true },
    });
    await expect(
      read([{ id: "freq_m", label: "Every month" }]),
    ).resolves.toMatchObject({
      options: [{ id: "freq_m", label: "Every month" }],
      values: [
        { row: 2, decided: true, optionId: "freq_m" },
        { row: 4, decided: false },
      ],
    });
    await expect(
      read([{ id: "different", label: "Monthly" }]),
    ).resolves.toMatchObject({
      values: [
        { row: 2, decided: false, optionId: null },
        { row: 4, decided: false },
      ],
    });
    await expect(notices()).resolves.toEqual(saved);
  });

  it("takes the latest decision per group through the next check and preserves the old version", async () => {
    const { s, id, member, request, save, notices } = await setup();
    const initial = await notices();
    await expect(save()).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });

    const next = {
      ...request,
      p_operation_id: randomUUID(),
      p_row: 4,
      p_option_id: null,
    };

    await expect(
      callAs(db, member, "record_data_import_value", next),
    ).resolves.toMatchObject({ data: { outcome: "changed_elsewhere" } });
    await expect(
      callAs(db, member, "record_data_import_value", {
        ...next,
        p_expected_revision: request.p_expected_revision + 1,
      }),
    ).resolves.toMatchObject({ data: { outcome: "recorded" } });
    const checked = await checkRows(s, target(await readImport(s, id)));
    expect(checked.plan).toMatchObject({ new: 4, needsFixing: 0 });
    expect(
      s.matched
        .filter(({ values }) =>
          values.some(
            ({ field, value }) => field === "frequency" && value === "freq_m",
          ),
        )
        .map(({ row }) => row),
    ).toEqual([2, 3]);

    const old = await db.query(
      "select value_choice from public.imports_migration_mapping_versions where import_id=$1 and version=$2",
      [id, initial.mapping_version],
    );

    expect(old.rows).toEqual([{ value_choice: null }]);
  });
});

describe.skipIf(!ADMIN_URL)("#2565 two people saving the same group", () => {
  it("accepts one change and refuses the late editor without a second version", async () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const first = new pg.Client({ connectionString: ADMIN_URL });
    const second = new pg.Client({ connectionString: ADMIN_URL });
    const clients = [db, first, second];

    await Promise.all(clients.map(async (client) => await client.connect()));

    const world = await realWorld(db, { commits: true });

    try {
      const { id, revision } = await checkedDraft(world);
      const one = world.staffOf(world.A);

      await world.replaceStaff(world.A);

      const other = world.staffOf(world.A);

      const write =
        (who: typeof one, option: string | null): Step =>
        async (client) =>
          await callAs(client, who, "record_data_import_value", {
            p_tenant_id: world.A,
            p_import_id: id,
            p_row: 2,
            p_column: 2,
            p_operation_id: randomUUID(),
            p_expected_revision: revision,
            p_option_id: option,
          });

      const [early, late] = await inOrder(
        { first, second, watcher: db },
        write(one, "freq_m"),
        write(other, null),
      );

      expect(early).toMatchObject({ data: { outcome: "recorded" } });
      expect(late).toMatchObject({ data: { outcome: "changed_elsewhere" } });

      const saved = await db.query(
        "select actor_id,revision from public.imports_migration_import_steps where import_id=$1 and step='value_saved'",
        [id],
      );

      expect(saved.rows).toEqual([
        { actor_id: one.user, revision: revision + 1 },
      ]);
    } finally {
      await Promise.all(
        clients.map(async (client) => await client.query("rollback")),
      );
      await removeWorld(db, world);
      await Promise.all(clients.map(async (client) => await client.end()));
    }
  });
});
