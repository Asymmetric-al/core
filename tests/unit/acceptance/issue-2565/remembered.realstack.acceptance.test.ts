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
import { checkRows, saved, stage, target, turnOn } from "../issue-2557/harness";
import { callAs, realWorld } from "../issue-2557/real-world";
import {
  columnsOf,
  FIELDS,
  matchedWith,
  shownImport,
} from "../issue-2559/harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const FILE = "Contact ID,Given Name,Frequency\n24,Ana,Monthly";
const COLUMNS = matchedWith({}, ["source_id", "name", "frequency"]);
const SOURCE = { name: "North list" };

const OFFER = z.object({
  id: z.guid(),
  version: z.int().positive(),
  headers: z.array(z.string()),
  fields: z.array(z.string().nullable()),
});

const DETAIL = z.object({
  data: z.object({
    discard_at: z.string(),
    import: z.object({
      revision: z.number(),
      mapping_version: z.number(),
      source_namespace_id: z.guid().nullable(),
    }),
    mapping: z.object({ confirmed: z.boolean(), remembered: OFFER.nullish() }),
  }),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2565 the migrate job checks remembered mapping versions",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2565 named sources and exact headers", () => {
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

  async function setup() {
    const world = await realWorld(db);
    await turnOn(world);
    const s = stage(world);
    s.offer([
      ...FIELDS,
      {
        key: "frequency",
        label: "Frequency",
        kind: "option",
        cardinality: "single",
        required: false,
        options: {
          allowsOpenValues: false,
          choices: [{ id: "freq_m", label: "Monthly" }],
        },
      },
    ]);
    const member = world.staffOf(world.A);

    const read = async (id: string) =>
      DETAIL.parse(
        await callAs(db, member, "read_data_import", {
          p_tenant_id: world.A,
          p_import_id: id,
        }),
      ).data;

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await columnsOf(s, FILE)),
        columns: COLUMNS,
        source: SOURCE,
      }),
    );

    const again = async (file = FILE, source = SOURCE) => {
      const mapped = await columnsOf(s, file);

      return saved(
        await s.commands.saveColumns(s.caller(), {
          ...target(mapped),
          columns: [{ column: 1, field: "source_id" }],
          source,
        }),
      );
    };

    return { world, s, member, read, confirmed, again };
  }

  it("saves confirmed matches once and only offers them in a new draft with that source and those headers", async () => {
    const { read, confirmed, again, member, world } = await setup();
    const first = await read(confirmed.id);
    const next = await again();
    const offered = await read(next.id);
    expect(offered.mapping).toMatchObject({
      confirmed: false,
      remembered: {
        version: 1,
        headers: ["Contact ID", "Given Name", "Frequency"],
        fields: ["source_id", "name", "frequency"],
      },
    });
    await expect(read(next.id)).resolves.toEqual(offered);
    const other = await again(FILE, { name: "South list" });
    expect((await read(other.id)).mapping.remembered).toBeNull();
    const changed = await again(FILE.replace("Given Name", "Given name"));
    expect((await read(changed.id)).mapping.remembered).toBeNull();

    const rows = await db.query(
      "select tenant_id, actor_id, import_id, mapping_version, version, fields from public.imports_migration_remembered_versions where tenant_id=$1",
      [world.A],
    );

    expect(rows.rows).toEqual([
      {
        tenant_id: world.A,
        actor_id: member.user,
        import_id: confirmed.id,
        mapping_version: first.import.mapping_version,
        version: 1,
        fields: ["source_id", "name", "frequency"],
      },
    ]);
  });

  it("adds one immutable version per new option decision and records only the target ID", async () => {
    const { world, s, member, confirmed, read, again } = await setup();
    const checked = await checkRows(s, target(confirmed));

    const request = {
      p_tenant_id: world.A,
      p_import_id: confirmed.id,
      p_expected_revision: checked.revision,
      p_operation_id: randomUUID(),
      p_column: 3,
      p_row: 2,
      p_option_id: "freq_m",
    };

    const save = async () =>
      await callAs(db, member, "record_data_import_value", request);

    await expect(save()).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    await expect(save()).resolves.toMatchObject({
      data: { outcome: "existing" },
    });
    const offered = await read((await again()).id);
    expect(offered.mapping.remembered?.version).toBe(2);

    const rows = await db.query(
      "select version, value_choice from public.imports_migration_remembered_versions where tenant_id=$1 order by version",
      [world.A],
    );

    expect(rows.rows).toMatchObject([
      { version: 1, value_choice: null },
      {
        version: 2,
        value_choice: {
          column: 3,
          field: "frequency",
          optionId: "freq_m",
        },
      },
    ]);
    expect(JSON.stringify(offered.mapping.remembered)).not.toContain("Monthly");
  });

  it("offers a new file the current version, keeps it unconfirmed, and uses its stable option on one confirmation", async () => {
    const { world, s, member, confirmed, read, again } = await setup();
    const checked = await checkRows(s, target(confirmed));
    await expect(
      callAs(db, member, "record_data_import_value", {
        p_tenant_id: world.A,
        p_import_id: confirmed.id,
        p_expected_revision: checked.revision,
        p_operation_id: randomUUID(),
        p_column: 3,
        p_row: 2,
        p_option_id: "freq_m",
      }),
    ).resolves.toMatchObject({ data: { outcome: "recorded" } });
    const next = await again(FILE.replace("Monthly", "MONTH-LY"));
    const before = await read(next.id);
    const { mapping } = await shownImport(s, next.id);
    const offer = OFFER.parse(before.mapping.remembered);
    const remembered = { id: offer.id, version: offer.version };
    expect(mapping).toMatchObject({ confirmed: false, offer: remembered });
    expect(
      mapping.columns.map(({ proposed, proposedAs }) => [proposed, proposedAs]),
    ).toEqual([
      ["source_id", "remembered"],
      ["name", "remembered"],
      ["frequency", "remembered"],
    ]);
    expect(mapping.columns[1]?.field).toBeNull();
    await expect(read(next.id)).resolves.toEqual(before);

    const accept = {
      ...target(next),
      source: SOURCE,
      columns: COLUMNS,
      remembered,
    };

    const accepted = saved(await s.commands.confirmColumns(s.caller(), accept));
    const repeated = saved(await s.commands.confirmColumns(s.caller(), accept));
    expect(repeated.revision).toBe(accepted.revision);
    await checkRows(s, target(accepted));

    const values = await world.work.rpc("read_import_option_values", {
      p_membership_id: member.assignment ?? null,
      p_actor_user_id: member.user,
      p_import_id: next.id,
      p_column: 3,
      p_after_row: 0,
      p_limit: 20,
      p_search: null,
    });

    expect(values).toMatchObject({
      data: { values: [{ row: 2, decided: true, optionId: "freq_m" }] },
    });

    const entries = await db.query(
      "select version, parent_version from public.imports_migration_remembered_versions where tenant_id=$1 and import_id=$2",
      [world.A, next.id],
    );

    expect(entries.rows).toEqual([{ version: 3, parent_version: 2 }]);
  });

  it("rejects an old offer when another draft changes the mapping, leaving both drafts untouched", async () => {
    const { s, read, again } = await setup();
    const old = await again();
    const current = await again();
    const first = OFFER.parse((await read(old.id)).mapping.remembered);
    const remembered = { id: first.id, version: first.version };

    const other = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(current),
        source: SOURCE,
        columns: COLUMNS,
      }),
    );

    const before = await read(old.id);
    await expect(
      s.commands.confirmColumns(s.caller(), {
        ...target(old),
        source: SOURCE,
        columns: COLUMNS,
        remembered,
      }),
    ).resolves.toMatchObject({ outcome: "refused", code: "changed_elsewhere" });
    await expect(read(old.id)).resolves.toEqual(before);
    expect((await read(other.id)).import.revision).toBe(other.revision);
  });

  it("matches the same source and headers afresh for a second ministry", async () => {
    const { world, confirmed } = await setup();
    await turnOn(world, world.B);

    const other = stage({ ...world, A: world.B, B: world.A });
    other.offer(FIELDS);
    const second = await columnsOf(other, FILE);

    const chosen = saved(
      await other.commands.saveColumns(other.caller(), {
        ...target(second),
        columns: [{ column: 1, field: "source_id" }],
        source: SOURCE,
      }),
    );

    const { mapping } = await shownImport(other, chosen.id);
    expect(mapping.offer).toBeUndefined();
    expect(
      mapping.columns.some(({ proposedAs }) => proposedAs === "remembered"),
    ).toBe(false);

    const read = async (id: string) =>
      await callAs(db, world.staffOf(world.B), "read_data_import", {
        p_tenant_id: world.B,
        p_import_id: id,
      });

    expect(
      DETAIL.parse(await read(chosen.id)).data.mapping.remembered,
    ).toBeNull();
    await expect(read(confirmed.id)).resolves.toMatchObject({
      data: { outcome: "not_found" },
    });
  });

  it("remembers the layout of a spreadsheet without giving its people an ID namespace", async () => {
    const { s, world, member, read } = await setup();
    const file = "Name,Frequency\nBo,Every month";
    const start = await columnsOf(s, file);

    const chosen = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(start),
        columns: matchedWith({}, ["name", "frequency"]),
        source: SOURCE,
        rememberSource: true,
      }),
    );

    expect(chosen.sourceNamespaceId).toBeUndefined();

    const review = await checkRows(s, target(chosen));
    await expect(
      callAs(db, member, "record_data_import_value", {
        p_tenant_id: world.A,
        p_import_id: chosen.id,
        p_expected_revision: review.revision,
        p_operation_id: randomUUID(),
        p_row: 2,
        p_column: 2,
        p_option_id: "freq_m",
      }),
    ).resolves.toMatchObject({ data: { outcome: "recorded" } });

    const newFile = await columnsOf(s, file);

    const next = saved(
      await s.commands.saveColumns(s.caller(), {
        ...target(newFile),
        columns: [],
        source: SOURCE,
      }),
    );

    const offer = OFFER.parse((await read(next.id)).mapping.remembered);
    expect(offer.version).toBe(2);

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(next),
        columns: matchedWith({}, ["name", "frequency"]),
        source: SOURCE,
        rememberSource: true,
        remembered: { id: offer.id, version: offer.version },
      }),
    );

    expect(confirmed.sourceNamespaceId).toBeUndefined();
    expect((await read(confirmed.id)).import.source_namespace_id).toBeNull();
  });

  it("never grants the two tables to clients or to the service role", async () => {
    const tables = [
      "imports_migration_remembered_mappings",
      "imports_migration_remembered_versions",
    ];

    for (const table of tables) {
      const rows = await db.query(
        "select relrowsecurity, relforcerowsecurity, has_table_privilege(r, c.oid,'SELECT,INSERT,DELETE,UPDATE,TRUNCATE') as allowed from pg_class c cross join unnest(array['anon','authenticated','service_role']) as t(r) where c.oid = $1::regclass",
        [`public.${table}`],
      );

      expect(rows.rows).toEqual(
        Array.from({ length: 3 }, () => ({
          relrowsecurity: true,
          relforcerowsecurity: true,
          allowed: false,
        })),
      );
    }
  });
});
