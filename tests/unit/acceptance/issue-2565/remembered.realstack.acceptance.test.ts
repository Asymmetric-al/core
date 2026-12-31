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

import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { boundSources } from "../issue-2569/people";
import { giveImportRights } from "../issue-2543/import-rights";
import { age } from "../issue-2555/sweep-world";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  stage,
  storedMapping,
  target,
  turnOn,
} from "../issue-2557/harness";
import {
  addMember,
  callAs,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Step } from "../issue-2557/real-world";
import {
  columnsOf,
  FIELDS,
  matchedWith,
  shownImport,
} from "../issue-2559/harness";
import {
  nameSheetRow,
  readSheet,
  rowsOf,
  uploadWorkbook,
} from "../issue-2564/harness";
import { migrationBody } from "../issue-2674/harness";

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
    mapping: z.object({
      confirmed: z.boolean(),
      remembered: z.never().optional(),
    }),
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
    const bindings = boundSources();
    const s = stage(world, undefined, bindings);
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

    const read = async (id: string) => {
      const direct = DETAIL.parse(
        await callAs(db, member, "read_data_import", {
          p_tenant_id: world.A,
          p_import_id: id,
        }),
      ).data;

      const { mapping } = await storedMapping(world, s, id);
      expect(mapping.confirmed).toBe(direct.mapping.confirmed);

      return {
        ...direct,
        mapping: {
          confirmed: direct.mapping.confirmed,
          remembered: mapping.remembered?.saved ?? null,
        },
      };
    };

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

    return { world, s, member, read, confirmed, again, bindings };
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

  it("does not carry an accepted offer into a manual confirmation on another sheet of the same workbook", async () => {
    const { world, s, read, confirmed } = await setup();
    const checkedFirst = await checkRows(s, target(confirmed));
    saved(
      await s.commands.chooseValue(s.caller(), {
        ...target(checkedFirst),
        column: 3,
        row: 2,
        optionId: "freq_m",
      }),
    );

    const headers = ["Contact ID", "Given Name", "Frequency"];

    const uploaded = await uploadWorkbook(s, {
      sheets: [
        { name: "Sheet 1", rows: rowsOf([headers, ["25", "Ben", "Monthly"]]) },
        { name: "Sheet 2", rows: rowsOf([headers, ["26", "Cy", "Monthly"]]) },
      ],
    });

    saved(await readSheet(s, uploaded, 1));

    const sheetOne = saved(
      await nameSheetRow(s, await readImport(s, uploaded.id), 1, 1),
    );

    const prepared = saved(
      await s.commands.saveColumns(s.caller(), {
        ...target(sheetOne),
        columns: [{ column: 1, field: "source_id" }],
        source: SOURCE,
      }),
    );

    const offer = OFFER.parse((await read(prepared.id)).mapping.remembered);

    const taken = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(prepared),
        columns: COLUMNS,
        source: SOURCE,
        remembered: { id: offer.id, version: offer.version },
      }),
    );

    const onOne = await db.query(
      `select choice
         from public.imports_migration_imports as i,
              lateral tenant_guard.import_option_choices(i) as c(choice)
        where i.tenant_id = $1 and i.id = $2`,
      [world.A, taken.id],
    );

    expect(onOne.rows).toHaveLength(1);

    saved(await readSheet(s, taken, 2));

    const sheetTwo = saved(
      await nameSheetRow(s, await readImport(s, taken.id), 2, 1),
    );

    const manual = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(sheetTwo),
        columns: COLUMNS,
        source: SOURCE,
      }),
    );

    const onTwo = await db.query(
      `select choice
         from public.imports_migration_imports as i,
              lateral tenant_guard.import_option_choices(i) as c(choice)
        where i.tenant_id = $1 and i.id = $2`,
      [world.A, manual.id],
    );

    expect(onTwo.rows).toEqual([]);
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

  it("keeps no text of a cell that is left out or longer than a code", async () => {
    const { world, s } = await setup();
    const long = "long note ".repeat(30).trim();

    const reviewed = await checkRows(
      s,
      target(
        saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(
              await columnsOf(
                s,
                `${FILE}\n25,Ben,Monthly by post\n26,Cy,${long}`,
              ),
            ),
            columns: COLUMNS,
            source: SOURCE,
          }),
        ),
      ),
    );

    let current = reviewed;

    for (const [row, optionId] of [
      [2, null],
      [3, "freq_m"],
      [4, "freq_m"],
      [3, null],
    ] as const) {
      current = saved(
        await s.commands.chooseValue(s.caller(), {
          ...target(current),
          column: 3,
          row,
          optionId,
        }),
      );
    }

    const { rows } = await db.query<{
      value_choice: { group: string; source?: string };
    }>(
      "select value_choice from public.imports_migration_remembered_versions where tenant_id = $1 and value_choice is not null order by version",
      [world.A],
    );

    const group = rows[0]?.value_choice.group;
    expect(group).toMatch(/^[0-9a-f]{64}$/u);

    const known = { column: 3, field: "frequency", group };
    expect(rows.map(({ value_choice: choice }) => choice)).toEqual([
      { ...known, source: "Monthly by post", optionId: "freq_m" },
      { ...known, optionId: null },
    ]);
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
    ).toBeUndefined();
    await expect(read(confirmed.id)).resolves.toMatchObject({
      data: { outcome: "not_found" },
    });
  });

  it.each([SOURCE.name, "New sheet"])(
    "remembers the layout of %s without giving its people an ID namespace",
    async (name) => {
      const { s, world, member, read } = await setup();
      const file = "Name,Frequency\nBo,Every month";
      const start = await columnsOf(s, file);

      const chosen = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(start),
          columns: matchedWith({}, ["name", "frequency"]),
          source: { name },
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
          source: { name },
        }),
      );

      const offer = OFFER.parse((await read(next.id)).mapping.remembered);
      expect(offer.version).toBe(2);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(next),
          columns: matchedWith({}, ["name", "frequency"]),
          source: { name },
          rememberSource: true,
          remembered: { id: offer.id, version: offer.version },
        }),
      );

      expect(confirmed.sourceNamespaceId).toBeUndefined();
      expect((await read(confirmed.id)).import.source_namespace_id).toBeNull();
    },
  );

  async function managed() {
    const first = await setup();
    const { member } = first;
    await db.query(
      "update public.profiles set display_name = $2 where user_id = $1",
      [member.user, "Robin Hill"],
    );

    const list = async (page = 1, search = "", who = member) =>
      await callAs(db, who, "read_remembered_mappings", {
        p_tenant_id: who.tenant,
        p_page: page,
        p_page_size: 1,
        p_search: search,
      });

    const row = z.object({
      id: z.guid(),
      name: z.string(),
      sequence: z.int(),
      version: z.int(),
    });

    const found = z
      .object({ data: z.object({ mappings: z.array(row) }) })
      .parse(await list());

    const mapping = row.parse(found.data.mappings[0]);

    const change = async (
      name: string,
      activity = "renamed",
      sequence = 0,
      operationId: string = randomUUID(),
      who = member,
      id = mapping.id,
    ) =>
      await callAs(db, who, "change_remembered_mapping", {
        p_tenant_id: who.tenant,
        p_operation_id: operationId,
        p_mapping_id: id,
        p_expected_sequence: sequence,
        p_expected_version: mapping.version,
        p_activity: activity,
        p_name: name,
      });

    return { ...first, list, mapping, change };
  }

  it("pages and searches the current ministry by source with the last use and no raw choices", async () => {
    const { world, s, list, member } = await managed();
    saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await columnsOf(s, FILE)),
        columns: COLUMNS,
        source: { name: "Autumn roll" },
      }),
    );
    const first = await list();
    const timestamp: unknown = expect.any(String);
    expect(first).toMatchObject({
      data: {
        tenant_id: world.A,
        total: 2,
        page: 1,
        any: true,
        can_manage: true,
        time_zone: "Asia/Bangkok",
        mappings: [
          {
            source_system: "autumn_roll",
            version: 1,
            sequence: 0,
            used_by: "Robin Hill",
            used_at: timestamp,
          },
        ],
      },
    });
    expect(JSON.stringify(first)).not.toMatch(/Given Name|frequency|Monthly/u);
    await expect(list(2)).resolves.toMatchObject({
      data: { page: 2, mappings: [{ source_system: "north_list" }] },
    });
    await expect(list(1, "North list")).resolves.toMatchObject({
      data: { total: 1, mappings: [{ source_system: "north_list" }] },
    });
    await expect(list(1, "%")).resolves.toMatchObject({
      data: { any: true, total: 0, mappings: [] },
    });
    await expect(list(1, "", world.staffOf(world.B))).resolves.toMatchObject({
      data: { any: false, total: 0, mappings: [] },
    });
    await giveImportRights(db, member.user, world.A, ["imports.view"]);
    await expect(list()).resolves.toMatchObject({
      data: { can_manage: false, total: 2 },
    });
  });

  it("attributes rename and delete once, checks the displayed name, preserves both drafts and their clocks", async () => {
    const { list, change, read, member, confirmed, again, mapping, world } =
      await managed();

    const another = await again();
    await age(db, confirmed.id, 13);
    await age(db, another.id, 13);

    const snapshot = async () =>
      (
        await db.query<{
          id: string;
          revision: number;
          mapping_version: number;
          updated_at: Date;
        }>(
          "select id,revision,mapping_version,updated_at from public.imports_migration_imports where tenant_id=$1 order by id",
          [world.A],
        )
      ).rows;

    const before = await snapshot();
    const original = await read(confirmed.id);
    const draft = await read(another.id);
    const renameId = randomUUID();
    const removeId = randomUUID();
    const name = "September roll";
    await expect(change(name, "renamed", 0, renameId)).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    await expect(change(name, "renamed", 0, renameId)).resolves.toMatchObject({
      data: { outcome: "existing" },
    });
    await expect(change("Late name")).resolves.toMatchObject({
      data: { outcome: "changed_elsewhere" },
    });
    await expect(list(1, "September")).resolves.toMatchObject({
      data: {
        mappings: [{ name, sequence: 1, version: 1, used_by: "Robin Hill" }],
      },
    });
    await expect(change(mapping.name, "deleted", 1)).resolves.toMatchObject({
      data: { outcome: "name_needed" },
    });
    await expect(read(another.id)).resolves.toEqual(draft);
    await expect(change(name, "deleted", 1, removeId)).resolves.toMatchObject({
      data: { outcome: "recorded" },
    });
    await expect(change(name, "deleted", 1, removeId)).resolves.toMatchObject({
      data: { outcome: "existing" },
    });
    await expect(change("Again", "renamed", 2)).resolves.toMatchObject({
      data: { outcome: "not_found" },
    });
    await expect(snapshot()).resolves.toEqual(before);
    await expect(read(confirmed.id)).resolves.toEqual(original);
    expect((await read(another.id)).mapping.remembered).toBeNull();
    expect((await read((await again()).id)).mapping.remembered).toBeNull();
    await expect(list()).resolves.toMatchObject({
      data: { any: false, mappings: [] },
    });

    const log = await db.query(
      "select actor_id, activity, operation_id from public.imports_migration_remembered_activity where tenant_id=$1 order by sequence",
      [world.A],
    );

    expect(log.rows).toEqual([
      { actor_id: member.user, activity: "renamed", operation_id: renameId },
      { actor_id: member.user, activity: "deleted", operation_id: removeId },
    ]);
  });

  it("refuses an old removal after another use and preserves the finished import's choices after retirement", async () => {
    const { s, confirmed, change, member, mapping, world, bindings } =
      await managed();

    const first = await checkRows(s, target(confirmed));

    const choice = saved(
      await s.commands.chooseValue(s.caller(), {
        ...target(first),
        column: 3,
        row: 2,
        optionId: "freq_m",
      }),
    );

    await expect(change(mapping.name, "deleted")).resolves.toMatchObject({
      data: { outcome: "changed_elsewhere" },
    });
    const current = await checkRows(s, target(choice));
    const answer = await pressConfirm(s, current.id);

    if (answer.outcome === "refused" || answer.job === undefined) {
      throw new Error(answer.outcome === "refused" ? answer.code : "No job");
    }

    const job = createPeopleImportJob({
      owners: s.owners,
      sources: bindings.sources,
      access: s.ports.access,
      registry: REGISTRY,
    });

    await sendJob(answer.job, s.planBox.dispatcher);
    await drain(s.world.work, job, s.planBox);

    const recorded = async () =>
      (
        await db.query<{
          status: string;
          revision: number;
          mapping_version: number;
          version: number;
          option_id: string;
        }>(
          "select i.status, i.revision, i.mapping_version, v.version, v.value_choice ->> 'optionId' as option_id from public.imports_migration_imports i join public.imports_migration_remembered_versions v on v.tenant_id=i.tenant_id and v.environment=i.environment and v.import_id=i.id and v.mapping_version=i.mapping_version where i.id=$1 and i.tenant_id=$2",
          [confirmed.id, world.A],
        )
      ).rows;

    const finished = await recorded();
    expect(finished).toMatchObject([
      { status: "done", version: 2, option_id: "freq_m" },
    ]);

    for (const [sequence, activity] of ["renamed", "deleted"].entries()) {
      await expect(
        callAs(db, member, "change_remembered_mapping", {
          p_tenant_id: world.A,
          p_operation_id: randomUUID(),
          p_mapping_id: mapping.id,
          p_expected_sequence: sequence,
          p_expected_version: 2,
          p_activity: activity,
          p_name: "Last season",
        }),
      ).resolves.toMatchObject({ data: { outcome: "recorded" } });
      await expect(recorded()).resolves.toEqual(finished);
    }
  });

  it.each([
    ["renamed", "deleted", "changed_elsewhere"],
    ["deleted", "renamed", "not_found"],
  ] as const)(
    "when one manager has %s the mapping a waiting change cannot overwrite it (%s)",
    async (early, late, refused) => {
      const before = await committedRows(db);
      const { world, mapping, member } = await managed();
      const colleague = await addMember(db, world.A, { admin: true });
      const first = new pg.Client({ connectionString: ADMIN_URL });
      const second = new pg.Client({ connectionString: ADMIN_URL });

      const send =
        (who: typeof member, activity: "renamed" | "deleted"): Step =>
        async (client) =>
          await callAs(client, who, "change_remembered_mapping", {
            p_tenant_id: world.A,
            p_operation_id: randomUUID(),
            p_mapping_id: mapping.id,
            p_expected_sequence: mapping.sequence,
            p_expected_version: mapping.version,
            p_activity: activity,
            p_name: activity === "renamed" ? "New name" : mapping.name,
          });

      await db.query("commit");

      try {
        await Promise.all([first.connect(), second.connect()]);
        await expect(
          inOrder(
            { first, second, watcher: db },
            send(member, early),
            send(colleague, late),
          ),
        ).resolves.toMatchObject([
          { data: { outcome: "recorded" } },
          { data: { outcome: refused } },
        ]);

        const log = await db.query(
          "select actor_id, activity from public.imports_migration_remembered_activity where tenant_id = $1",
          [world.A],
        );

        expect(log.rows).toEqual([{ actor_id: member.user, activity: early }]);
      } finally {
        await Promise.all([first.end(), second.end()]);
        await removeWorld(db, world);
      }

      await expect(committedRows(db)).resolves.toEqual(before);
    },
    45_000,
  );

  it("goes back only before the first remembered mapping, also while somebody is saving one", async () => {
    const before = await committedRows(db);

    const rollback = migrationBody(
      "supabase/migrations/rollback_20270357366748_al2565_remembered_mappings.sql",
    );

    const check = rollback.slice(0, rollback.indexOf("$$;") + "$$;".length);
    const { world } = await setup();
    const second = new pg.Client({ connectionString: ADMIN_URL });

    const attempt = async () => {
      try {
        await second.query(check);

        return "";
      } catch (error) {
        return error instanceof Error ? error.message : "";
      }
    };

    try {
      await second.connect();
      await second.query("begin");
      const { rows } = await second.query("select pg_backend_pid() as pid");
      const { pid } = z.object({ pid: z.number() }).parse(rows[0]);
      const waiting = attempt();

      await expect
        .poll(async () => {
          const blocked = await db.query(
            "select cardinality(pg_blocking_pids($1)) as blockers",
            [pid],
          );

          return z.object({ blockers: z.number() }).parse(blocked.rows[0])
            .blockers;
        })
        .toBeGreaterThan(0);

      await db.query("commit");
      await expect(waiting).resolves.toBe("imports: a mapping was remembered");
    } finally {
      await second.end();
      await removeWorld(db, world);
    }

    await expect(committedRows(db)).resolves.toEqual(before);
  }, 45_000);

  it("requires the acting assignment's full Manage level, and conceals foreign and missing IDs", async () => {
    const { change, world, member, mapping } = await managed();
    const other = world.staffOf(world.B);

    for (const id of [mapping.id, randomUUID()]) {
      await expect(
        change("Elsewhere", "renamed", 0, randomUUID(), other, id),
      ).resolves.toMatchObject({ data: { outcome: "not_found" } });
    }

    for (const rights of [
      ["imports.view"],
      ["imports.view", "imports.prepare"],
      ["imports.prepare", "imports.run"],
      ["imports.view", "imports.run"],
    ] as const) {
      await giveImportRights(db, member.user, world.A, rights);
      await expect(change("New")).resolves.toMatchObject({ code: "42501" });
      await expect(change(mapping.name, "deleted")).resolves.toMatchObject({
        code: "42501",
      });
    }
  });

  it("never grants the remembered tables to clients or to the service role", async () => {
    const tables = [
      "imports_migration_remembered_mappings",
      "imports_migration_remembered_versions",
      "imports_migration_remembered_activity",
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
