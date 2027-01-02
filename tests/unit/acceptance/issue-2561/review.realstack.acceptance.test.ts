import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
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

import { REVIEW_GROUPS } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  asService,
  asServiceWithin,
  LEDGER,
} from "../issue-2547/database-world";
import { claimArgs, dataOf, deliver, drain } from "../issue-2547/harness";
import { change } from "../issue-2552/harness";
import type { Arguments } from "../issue-2552/harness";
import {
  checkRows,
  MATCHES,
  readImport,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import {
  addMember,
  assignmentOf,
  callAs,
  codeOf,
  committedRows,
  inOrder,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld, Step } from "../issue-2557/real-world";
import {
  fileOf,
  KIND_NAMES,
  knownPeople,
  personName,
  recordIdOf,
} from "./people";
import type { KindName } from "./people";
import { describeReview } from "./review-scenarios";
import { pendingDataToolsWrappers } from "../shared/data-tools-commands";
import { withAccents } from "../shared/with-accents";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const IMPORTS = "public.imports_migration_imports";
const ROWS = "public.imports_migration_staged_rows";
const PLANS = "public.imports_migration_plan_revisions";
const DECISIONS = "public.imports_migration_plan_decisions";
const COUNTS = "public.imports_migration_review_counts";

const WORKER_FUNCTIONS = [
  "finish_import_plan",
  "open_import_plan",
  "read_import_plan_chunk",
  "read_import_plan_job",
  "record_import_plan_rows",
  "stage_import_plan_rows",
  "stop_import_plan",
];

const REVIEW_FUNCTIONS = [
  "bring_in_held_import_row",
  "read_held_review_status",
  "stop_held_review",
  "give_up_held_review",
  "read_held_review",
  "settle_held_review",
  "decide_import_address_holder",
  "decide_import_review_rows",
  "leave_out_held_import_row",
  "read_held_import_rows",
  "read_import_people",
  "read_import_people_restrictions",
  "read_import_review_records",
  "read_import_review_rows",
];

const CHANGED = { data: { outcome: "changed_elsewhere" } };
const REPLACED = { data: { outcome: "replaced" } };
const RECORDED = { data: { outcome: "recorded" } };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2561: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2561 the review plan on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  const counted: Record<string, number>[] = [];

  const makeWorld = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);

    return world;
  };

  beforeAll(async () => {
    await Promise.all([db.connect(), first.connect(), second.connect()]);
  });

  beforeEach(async () => {
    counted.push(await committedRows(db));
  });

  afterEach(async () => {
    await Promise.all(
      [first, second].map(async (client) => await client.query("rollback")),
    );

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, counted.at(-1))) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), first.end(), second.end()]);
  });

  const actingAs = (member: Member) => {
    const { assignmentId, userId } = assignmentOf(member);

    return { p_membership_id: assignmentId, p_actor_user_id: userId };
  };

  const summariesOf = async (id: string, planRevision: number) => {
    const world = worlds.at(-1);

    if (world === undefined) {
      throw new Error("No world is open");
    }

    const summaries: [string, string[]][] = [];

    for (const group of [null, ...REVIEW_GROUPS]) {
      const answer = await asServiceWithin(db, "read_import_review_records", {
        ...actingAs(world.staffOf(world.A)),
        p_import_id: id,
        p_plan_revision: planRevision,
        p_group: group,
        p_outcome: null,
      });

      const { records } = z
        .object({ records: z.array(z.json()) })
        .parse(dataOf(answer));

      summaries.push([
        group ?? "every group",
        records.map((record) => JSON.stringify(record)).toSorted(),
      ]);
    }

    return summaries;
  };

  const verify = async (id: string) => {
    const { rows } = await db.query(
      `select c.people = tenant_guard.count_writable_import_people(i, '{}') as same,
              c.revision = i.revision as current,
              c.plan_revision = i.plan_revision as checked,
              (select array_agg(g.key order by g.key) from jsonb_each(c.groups) as g where g.value = 'null') is not distinct from
              (select array_agg(m.label order by m.label)
                 from (select distinct unnest(array[r.planned, '*']) as label
                         from ${ROWS} r
                        where (r.tenant_id,r.environment,r.import_id,r.plan_revision) = (i.tenant_id,i.environment,i.id,i.plan_revision)
                          and r.record_id is not null) as m) as matched
         from ${IMPORTS} i
         join ${COUNTS} c on (c.tenant_id,c.environment,c.import_id) = (i.tenant_id,i.environment,i.id)
        where i.id = $1`,
      [id],
    );

    expect(rows).toEqual([
      { same: true, current: true, checked: true, matched: true },
    ]);

    const { rows: plans } = await db.query(
      `select plan_revision from ${IMPORTS} where id = $1`,
      [id],
    );

    const { plan_revision: revision } = z
      .object({ plan_revision: z.number() })
      .parse(plans[0]);

    await db.query("begin");

    try {
      const stored = await summariesOf(id, revision);
      await db.query(`delete from ${COUNTS} where import_id = $1`, [id]);

      expect(stored).toEqual(await summariesOf(id, revision));
    } finally {
      await db.query("rollback");
    }
  };

  describeReview("the shared scenarios", makeWorld, { files: 5, verify });

  const attempt = async (sql: string, values: unknown[] = []) => {
    await db.query("begin");

    try {
      await db.query(sql, values);

      return "";
    } catch (error) {
      return codeOf(error);
    } finally {
      await db.query("rollback");
    }
  };

  const reviewed = async (kinds: readonly KindName[] = KIND_NAMES) => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    const people = knownPeople(s);
    const { id } = await toReview(s, fileOf(kinds), 1);

    return { world, s, people, id, member: world.staffOf(world.A) };
  };

  const checking = async (kinds: readonly KindName[] = ["Fresh"]) => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    knownPeople(s);

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await toColumns(s, fileOf(kinds), 1)),
        columns: MATCHES,
      }),
    );

    return await toSecondChunk(world, s, confirmed);
  };

  const toSecondChunk = async (
    world: RealWorld,
    s: Stage,
    record: Awaited<ReturnType<typeof readImport>>,
  ) => {
    await startCheck(s, target(record));
    const event = s.planBox.events.shift();

    if (event === undefined) {
      throw new Error("No event was sent");
    }

    await deliver(world.work, s.planJob, s.planBox, event);

    const { rows } = await db.query(
      `select id from ${LEDGER} where subject_id = $1 and context ->> 'chunk' = '2' order by created_at desc limit 1`,
      [record.id],
    );

    const request = z.object({ id: z.string() }).parse(rows[0]).id;

    const { fencing_token: token } = z
      .object({ fencing_token: z.number() })
      .parse(
        dataOf(
          await world.work.rpc("claim_workflow_chunk", {
            ...claimArgs(world.A, request),
            p_chunk_size: 100,
          }),
        ),
      );

    const held: JsonObject = {
      p_dispatch_request_id: request,
      p_fencing_token: token,
    };

    return {
      world,
      s,
      id: record.id,
      member: world.staffOf(world.A),
      held,
      request,
    };
  };

  const race = async (one: Step, other: Step) =>
    await inOrder({ first, second, watcher: db }, one, other);

  const human =
    (member: Member, name: string, args: Arguments): Step =>
    async (client) =>
      await callAs(client, member, name, {
        p_tenant_id: member.tenant,
        p_operation_id: randomUUID(),
        ...args,
      });

  const worker =
    (name: string, args: JsonObject): Step =>
    async (client) =>
      await asServiceWithin(client, name, args);

  const request = (member: Member, id: string, revision: number) =>
    human(member, "request_data_import_plan", {
      p_import_id: id,
      p_expected_revision: revision,
    });

  const confirm = (member: Member, id: string, revision: number) =>
    human(member, "confirm_data_import", {
      p_import_id: id,
      p_plan_revision: 1,
      p_expected_revision: revision,
      p_may_wait: true,
      p_left_out_fields: [],
    });

  const decide = (
    member: Member,
    id: string,
    changes: JsonObject = {},
  ): Step => {
    const args = {
      ...actingAs(member),
      p_operation_id: randomUUID(),
      p_import_id: id,
      p_plan_revision: 1,
      p_choice: "leave_out",
      p_reason_code: "shared_mailbox",
      p_rows: [2],
      p_seen_decision: null,
      p_skip_changed: false,
      ...changes,
    };

    return async (client) =>
      await asServiceWithin(client, "decide_import_review_rows", args);
  };

  const committed = async (step: Step) => {
    await db.query("begin");
    const answer = await step(db);
    await db.query("commit");

    return answer;
  };

  const lastDecision = async (id: string) => {
    const { rows } = await db.query(
      `select max(revision) as revision from ${DECISIONS} where import_id = $1 and plan_revision = 1 and row_number = 2`,
      [id],
    );

    return z.object({ revision: z.number() }).parse(rows[0]).revision;
  };

  const goneBy =
    ({ user, tenant }: Member): Step =>
    async (client) => {
      await client.query(
        "update authz.memberships set is_active = false where user_id = $1 and tenant_id = $2",
        [user, tenant],
      );

      return { data: { outcome: "removed" } };
    };

  const asNew = {
    row_number: 2,
    planned: "new",
    reason_code: null,
    record_id: null,
    record_revision: null,
    matched_by: null,
    match_planned: null,
    changes: null,
    refused_choice: null,
    refused_fields: null,
    problems: null,
  };

  describe("what a change counts again", () => {
    const MARK = { counted_before: true };

    const corrections = async () => {
      const { s, id } = await reviewed(["Bare", "Mailbox", "Fresh"]);

      const edit = async (changes: JsonObject) => {
        const asked = {
          ...target(await readImport(s, id)),
          planRevision: 1,
          ...changes,
        };

        saved(await s.commands.editRows(s.caller(), asked));

        return asked.operationId;
      };

      const isKept = async (act: () => Promise<void>) => {
        await db.query(
          `update ${COUNTS} set people = people || $2 where import_id = $1`,
          [id, MARK],
        );

        await act();

        const { rows } = await db.query(
          `with found as (
             select tenant_id, environment, import_id, people @> $2 as kept from ${COUNTS} where import_id = $1)
           update ${COUNTS} c set people = c.people - 'counted_before'
             from found f where (c.tenant_id,c.environment,c.import_id) = (f.tenant_id,f.environment,f.import_id)
           returning f.kept`,
          [id, MARK],
        );

        await verify(id);

        return z.object({ kept: z.boolean() }).parse(rows[0]).kept;
      };

      return { s, id, edit, isKept };
    };

    const fix = {
      action: "fix",
      row: 2,
      column: 2,
      seen: "",
      value: "Reyes",
    };

    it("keeps the counts for a corrected cell, and counts again when a row moves", async () => {
      const { s, id, edit, isKept } = await corrections();
      let undoOperationId = "";

      const undoable = (changes: JsonObject) => async () => {
        undoOperationId = await edit(changes);
      };

      const undo = async () => {
        await edit({ action: "undo", undoOperationId });
      };

      await expect(isKept(undoable(fix))).resolves.toBe(true);
      await expect(isKept(undo)).resolves.toBe(true);
      await expect(isKept(undoable(fix))).resolves.toBe(true);
      await expect(
        isKept(
          undoable({
            action: "replace",
            column: 2,
            find: "Reyes",
            replacement: "Santos",
            matchCase: true,
            whole: true,
            preview: false,
          }),
        ),
      ).resolves.toBe(true);
      await expect(isKept(undo)).resolves.toBe(true);

      for (const changes of [
        { action: "exclude", row: 2 },
        { action: "restore", row: 2 },
        { action: "excludeGroup", problem: "missing_value", column: 2 },
        { action: "restore", row: 2 },
      ]) {
        await expect(isKept(undoable(changes)), changes.action).resolves.toBe(
          false,
        );
      }

      await expect(
        isKept(async () => {
          saved(
            await s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              planRevision: 1,
              row: 3,
              choice: "leave_out",
              seenDecision: null,
            }),
          );
        }),
      ).resolves.toBe(false);
      await expect(
        isKept(undoable({ ...fix, seen: "Reyes", value: "Cruz" })),
      ).resolves.toBe(true);
    });

    it.each([
      ["no counts", `delete from ${COUNTS} where import_id = $1`],
      [
        "counts of an older revision",
        `update ${COUNTS} set revision = revision - 1, people = '{}' where import_id = $1`,
      ],
    ])("counts again for a corrected cell with %s", async (_name, spoil) => {
      const { id, edit } = await corrections();
      await db.query(spoil, [id]);
      await edit(fix);
      await expect(verify(id)).resolves.toBeUndefined();
    });
  });

  describe("two at the same moment, in both orders", () => {
    it("two checks of one import: the first one is the check, and the second one starts nothing", async () => {
      const { world, s, id, member } = await reviewed(["Fresh"]);
      const colleague = await addMember(db, world.A, { admin: true });
      const { revision } = await readImport(s, id);

      await expect(
        race(request(member, id, revision), request(colleague, id, revision)),
      ).resolves.toMatchObject([RECORDED, CHANGED]);

      const { rows } = await db.query(
        `select count(*)::int as checks from ${LEDGER} where subject_id = $1 and subject_type = 'import_plan' and context ->> 'planRevision' = '2' and context ->> 'chunk' = '1'`,
        [id],
      );

      expect(rows).toEqual([{ checks: 1 }]);
    });

    it("Confirm and a new check: only the first one happens", async () => {
      for (const confirmFirst of [true, false]) {
        const { s, id, member } = await reviewed(["Fresh"]);
        const { revision } = await readImport(s, id);
        const check = request(member, id, revision);
        const press = confirm(member, id, revision);

        await expect(
          confirmFirst ? race(press, check) : race(check, press),
        ).resolves.toMatchObject([RECORDED, CHANGED]);
        await expect(readImport(s, id)).resolves.toMatchObject(
          confirmFirst
            ? { status: "importing", check: undefined }
            : { plan: undefined, check: { revision: 2 } },
        );
      }
    });

    it("Confirm and a decision: Confirm starts nothing that its page didn't show", async () => {
      const { s, id, member } = await reviewed(["Mailbox", "Fresh"]);
      const { revision } = await readImport(s, id);

      await expect(
        race(decide(member, id), confirm(member, id, revision)),
      ).resolves.toMatchObject([RECORDED, CHANGED]);
      await expect(readImport(s, id)).resolves.toMatchObject({
        status: "ready_to_review",
        plan: { new: 1, groups: { left_out: 1 } },
      });

      const other = await reviewed(["Mailbox", "Fresh"]);
      const seen = await readImport(other.s, other.id);

      await expect(
        race(
          confirm(other.member, other.id, seen.revision),
          decide(other.member, other.id),
        ),
      ).resolves.toMatchObject([
        { data: { outcome: "needs_decision" } },
        RECORDED,
      ]);
    });

    it("two people and one row: the second one is refused, whoever is first", async () => {
      const { world, s, id, member } = await reviewed(["Mailbox"]);
      const colleague = await addMember(db, world.A, { admin: true });
      const other = { p_choice: "add_as_new" };

      await expect(
        race(decide(member, id), decide(colleague, id, other)),
      ).resolves.toMatchObject([RECORDED, CHANGED]);
      await expect(readImport(s, id)).resolves.toMatchObject({
        plan: { groups: { left_out: 1, new: 0 } },
      });

      await verify(id);
      const seen = { p_seen_decision: await lastDecision(id) };

      await expect(
        race(
          decide(colleague, id, { ...seen, ...other }),
          decide(member, id, seen),
        ),
      ).resolves.toMatchObject([RECORDED, CHANGED]);
      await verify(id);
    });

    it("two people and one reason: the second one takes only what is left", async () => {
      const { world, s, id, member } = await reviewed(["Mailbox", "Mailbox"]);
      const colleague = await addMember(db, world.A, { admin: true });

      const all = {
        p_choice: "add_as_new",
        p_rows: [2, 3],
        p_skip_changed: true,
      };

      await expect(
        race(decide(member, id), decide(colleague, id, all)),
      ).resolves.toMatchObject([
        RECORDED,
        { data: { outcome: "recorded", decided: 1 } },
      ]);

      const before = await world.recorded();

      await expect(
        committed(decide(member, id, { ...all, p_choice: "leave_out" })),
      ).resolves.toMatchObject({ data: { outcome: "existing", decided: 0 } });
      await expect(world.recorded()).resolves.toEqual(before);
      await expect(readImport(s, id)).resolves.toMatchObject({
        plan: { groups: { left_out: 1, new: 1 } },
      });
    });

    it("a decision and a new check: a decision never lands on a dropped plan", async () => {
      for (const decisionFirst of [true, false]) {
        const { s, id, member } = await reviewed(["Mailbox"]);
        const { revision } = await readImport(s, id);
        const check = request(member, id, revision);

        await expect(
          decisionFirst
            ? race(decide(member, id), check)
            : race(check, decide(member, id)),
        ).resolves.toMatchObject([RECORDED, CHANGED]);
      }
    });

    it.each(["record_import_plan_rows", "finish_import_plan"])(
      "a running check at %s and a newer check: the older one never becomes the plan",
      async (name) => {
        for (const olderFirst of [true, false]) {
          const { s, id, member, held } = await checking();
          const isLast = name === "finish_import_plan";
          const rows = { ...held, p_rows: [asNew] };

          if (isLast) {
            dataOf(await asService(db, "record_import_plan_rows", rows));
          }

          const { revision } = await readImport(s, id);
          const older = worker(name, isLast ? held : rows);
          const newer = request(member, id, revision);

          await expect(
            olderFirst ? race(older, newer) : race(newer, older),
          ).resolves.toMatchObject(
            olderFirst
              ? [
                  { data: { outcome: isLast ? "finished" : "recorded" } },
                  isLast ? CHANGED : RECORDED,
                ]
              : [RECORDED, REPLACED],
          );

          await expect(readImport(s, id)).resolves.toMatchObject(
            olderFirst && isLast
              ? { plan: { revision: 1 }, check: undefined }
              : { plan: undefined, check: { revision: 2 } },
          );
        }
      },
    );

    it.each([
      ["decision", "Mailbox"],
      ["check", "Mailbox"],
      ["Confirm", "Fresh"],
    ] as const)(
      "a person whose access ends before or after their %s: it is refused, or it was theirs",
      async (kind, row) => {
        const { world, s, id } = await reviewed([row]);
        const { revision } = await readImport(s, id);

        const commandOf = (member: Member) =>
          ({
            decision: () => decide(member, id),
            check: () => request(member, id, revision),
            Confirm: () => confirm(member, id, revision),
          })[kind]();

        const gone = await addMember(db, world.A, { admin: true });
        const before = await world.recorded();
        const [, late] = await race(goneBy(gone), commandOf(gone));

        expect(late).toMatchObject({ code: "42501" });
        await expect(world.recorded()).resolves.toEqual(before);

        const leaving = await addMember(db, world.A, { admin: true });
        const [answer] = await race(commandOf(leaving), goneBy(leaving));

        expect(answer).toMatchObject(RECORDED);
      },
    );

    it("a kind that is switched off: nothing starts after it, and a check that started before it stops", async () => {
      const { world, s, id, member } = await reviewed(["Mailbox"]);
      const { revision } = await readImport(s, id);
      await startCheck(s, target(await readImport(s, id)));
      await change(world, world.A, "people_import", false);

      await first.query("begin");
      await expect(
        request(member, id, revision + 1)(first),
      ).resolves.toMatchObject({ data: { outcome: "not_switched_on" } });
      await first.query("rollback");
      await expect(
        drain(world.work, s.planJob, s.planBox),
      ).resolves.toMatchObject([
        { outcome: "stopped", reason: "not_switched_on" },
      ]);
      await expect(readImport(s, id)).resolves.toMatchObject({
        plan: undefined,
        check: { stopped: "not_switched_on" },
      });
    });
  });

  it("names who made each decision, and keeps the earlier ones", async () => {
    const { world, s, people, id, member } = await reviewed([
      "Mailbox",
      "Taken",
      "Fresh",
    ]);

    const colleague = await addMember(db, world.A, { admin: true });

    await expect(committed(decide(member, id))).resolves.toMatchObject(
      RECORDED,
    );
    await expect(
      committed(
        decide(colleague, id, {
          p_choice: "add_as_new",
          p_seen_decision: await lastDecision(id),
        }),
      ),
    ).resolves.toMatchObject(RECORDED);

    saved(
      await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
        row: 3,
        choice: "add_as_new",
        seenDecision: null,
      }),
    );
    people.changeRecord("Taken3x");
    await checkRows(s, target(await readImport(s, id)));

    const { rows } = await db.query(
      `select plan_revision, row_number, choice, reason_code, actor_id, carried_from
         from ${DECISIONS} where import_id = $1 order by plan_revision, row_number, revision`,
      [id],
    );

    const made = {
      plan_revision: 1,
      row_number: 2,
      reason_code: "shared_mailbox",
      carried_from: null,
    };

    expect(rows).toEqual([
      { ...made, choice: "leave_out", actor_id: member.user },
      { ...made, choice: "add_as_new", actor_id: colleague.user },
      {
        ...made,
        row_number: 3,
        reason_code: "email_in_use",
        choice: "add_as_new",
        actor_id: member.user,
      },
      {
        ...made,
        plan_revision: 2,
        choice: "add_as_new",
        actor_id: colleague.user,
        carried_from: 1,
      },
    ]);
  });

  it("keeps in the plan its mapping, its file, its revisions and where its decisions come from", async () => {
    const { s, id } = await reviewed(["Mailbox"]);
    await checkRows(s, target(await readImport(s, id)));

    const { rows } = await db.query(
      `select p.revision, p.schema_version, p.mapping_version, p.content::jsonb -> 'decisionsFrom' as decisions,
              p.content::jsonb ->> 'sourceDigest' ~ '^[0-9a-f]{64}$' as digest,
              p.content::jsonb -> 'revisions' as revisions,
              s.record_revision, s.file_source_id, s.content ? 'effects' as cells
         from ${PLANS} p join ${ROWS} s on s.import_id = p.import_id and s.plan_revision = p.revision
        where p.import_id = $1 order by p.revision`,
      [id],
    );

    const plan = {
      revision: 1,
      schema_version: 3,
      mapping_version: 2,
      decisions: null,
      digest: true,
      revisions: { catalog: "catalog-1", policy: "policy-1" },
      record_revision: "r1",
      file_source_id: null,
      cells: true,
    };

    expect(rows).toEqual([plan, { ...plan, revision: 2, decisions: 1 }]);
  });

  it("holds the groups to the file's rows, whoever writes", async () => {
    const { id } = await reviewed();

    for (const statement of [
      `update ${IMPORTS} set new_count = new_count + 1 where id = $1`,
      `update ${IMPORTS} set new_count = new_count + 1, held_count = held_count - 1 where id = $1`,
      `update ${IMPORTS} set held_count = null where id = $1`,
      `update ${IMPORTS} set status = 'importing', confirmed_at = now(), confirmed_by = created_by, acting_profile_id = created_by, acting_needs = '[{"key": "imports.run"}]', revision = revision + 1 where id = $1`,
      `update ${ROWS} set planned = 'new' where import_id = $1 and planned = 'held'`,
      `update ${ROWS} set planned = 'new' where import_id = $1 and planned = 'needs_decision'`,
      `update ${ROWS} set planned = 'new' where import_id = $1 and planned = 'needs_fixing'`,
      `update ${ROWS} set planned = 'new', decision = 'leave_out' where import_id = $1 and planned = 'needs_decision'`,
      `update ${ROWS} set content = content || '{"effects": []}' where import_id = $1 and planned = 'new'`,
    ]) {
      await expect(attempt(statement, [id]), statement).resolves.toBe("23514");
    }
  });

  it("adds the groups up to the file's rows even without the recount", async () => {
    const { id } = await reviewed();
    await db.query("begin");

    try {
      await db.query(
        `alter table ${IMPORTS} disable trigger imports_migration_imports_guard`,
      );
      await expect(
        db.query(
          `update ${IMPORTS} set held_count = held_count + 1 where id = $1`,
          [id],
        ),
      ).rejects.toMatchObject({
        constraint: "imports_migration_imports_review_counts_check",
      });
    } finally {
      await db.query("rollback");
    }
  });

  it("gives a member of staff no match fact and no way to decide, whichever function they call", async () => {
    const { world, id, member } = await reviewed();
    const before = await world.recorded();

    const { rows } = await db.query(
      `select n.nspname as schema, p.proname as name,
              array(select a from unnest(p.proargnames[1:p.pronargs]) as a) as args
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'tenant_guard') and p.proname ~ 'import'
          and (p.proname ~ 'data_import|import_plan|import_review' or exists (
                select from pg_proc g join pg_namespace o on o.oid = g.pronamespace
                 where o.nspname = 'tenant_guard' and g.proname = p.proname
                   and g.prosrc ~ 'imports_migration_(imports|staged_rows|plan_)'))
          and has_function_privilege('authenticated', p.oid, 'execute')
        order by n.nspname, p.proname`,
    );

    const functions = z
      .array(
        z.object({
          schema: z.enum(["public", "tenant_guard"]),
          name: z.string(),
          args: z.array(z.string()),
        }),
      )
      .parse(rows);

    const { revision } = await readImport(stage(world), id);

    const known = new Map<string, Arguments[string]>(
      Object.entries({
        p_tenant_id: member.tenant,
        p_operation_id: randomUUID(),
        p_import_id: id,
        p_expected_revision: revision,
        p_expected_name_version: 0,
        p_name: "Spring letter",
        p_plan_revision: 1,
        p_may_wait: true,
        p_wish: "cancel",
        p_left_out_fields: [],
        p_omitted_rows: [],
        p_after_row: 0,
        p_limit: 1000,
        p_kind: "people_import",
        p_header_row: 1,
        p_separator: ",",
        p_sheet: null,
        p_text_encoding: null,
        p_columns: [],
        p_confirmed: false,
        p_source_namespace_id: null,
        p_file_id: randomUUID(),
        p_file_name: "people.csv",
        p_file_type: "csv",
        p_file_bytes: 1,
        p_content: '{"schemaVersion": 1, "rows": []}',
        p_first_position: 1,
        p_rows: [2],
        p_needs_attention: false,
        p_status: null,
        p_started_by: null,
        p_from: null,
        p_to: null,
        p_page: 1,
        p_page_size: 100,
        p_upload_id: randomUUID(),
        p_read_revision: 1,
        p_profile_id: "staff-import",
        p_profile_version: "2",
        p_from_byte: 0,
        p_received_bytes: 0,
        p_file_sha256: "0".repeat(64),
        p_generation: "1",
        p_row: 2,
        p_option_id: "west",
        p_column: 1,
        p_mode: "ignore",
        p_action: "take_back",
        p_values: null,
      }),
    );

    const expected = [
      "cancel_data_import_upload",
      "confirm_data_import",
      "confirm_data_import_file_encoding",
      "count_data_import_people",
      "discard_data_import",
      "end_data_import",
      "finish_data_import_plan",
      "finish_data_import_upload",
      "open_data_import_plan",
      "read_data_import",
      "read_data_import_file",
      "read_data_import_first_rows",
      "read_data_import_header",
      "read_data_import_outcomes",
      "read_data_import_plan",
      "read_data_import_problems",
      "read_data_imports",
      "record_data_import_columns",
      "record_data_import_file",
      "record_data_import_upload_part",
      "record_data_import_value",
      "rename_data_import",
      "request_data_import_file_read",
      "request_data_import_plan",
      "resume_data_import",
      "set_data_import_column_clear",
      "set_data_import_column_mode",
      "stage_data_import_rows",
      "start_data_import",
      "start_data_import_upload",
    ];

    for (const schema of ["public", "tenant_guard"]) {
      expect(
        functions.filter((fn) => fn.schema === schema).map((fn) => fn.name),
      ).toEqual(
        schema === "public"
          ? expected.filter(
              (name) => !pendingDataToolsWrappers.has(`public.${name}`),
            )
          : expected,
      );
    }

    for (const { schema, name, args } of functions) {
      for (const outcome of name === "read_data_import_outcomes"
        ? ["added", "not_added"]
        : [""]) {
        await db.query("begin");

        const answer = await callAs(
          db,
          member,
          name,
          Object.fromEntries(
            args.map((arg) => {
              const value = arg === "p_outcome" ? outcome : known.get(arg);

              if (value === undefined) {
                throw new Error(
                  `${name} has an argument without a value: ${arg}`,
                );
              }

              return [arg, value];
            }),
          ),
          schema,
        );

        const { rows: changed } = await db.query(
          `select row_number from ${ROWS} where import_id = $1 and plan_revision = 1 and decision is not null
            union all select row_number from ${DECISIONS} where import_id = $1`,
          [id],
        );

        await db.query("rollback");
        expect(changed, name).toEqual([]);
        expect(answer, name).toHaveProperty(["data", "outcome"]);

        const said = JSON.stringify(answer);

        for (const fact of [
          ...[7, 8, 9, 10, 11, 13].map((row) =>
            recordIdOf(personName(KIND_NAMES[row - 2] ?? "Fresh", row)),
          ),
          "shared_mailbox",
          "email_in_use",
          "uncertain_match",
          "owner_rule",
          "record_id",
          "matched_by",
          "match_planned",
          "reason_code",
          "result@asym",
        ]) {
          expect(said, `${name}: ${fact}`).not.toContain(fact);
        }
      }
    }

    await expect(world.recorded()).resolves.toEqual(before);
  });

  it("reads and decides only for the live assignment of the person who asks", async () => {
    const { world, id, member } = await reviewed(["Mailbox"]);
    const { user, assignment = "" } = member;
    const stranger = world.staffOf(world.B);
    const left = await addMember(db, world.A, { admin: true, active: false });
    const donor = await addMember(db, world.A, { kind: "donor" });

    const read = (person: Member, search: string | null = null): Step => {
      const args = {
        ...actingAs(person),
        p_import_id: id,
        p_plan_revision: 1,
        p_group: null,
        p_reason_code: null,
        p_problem_code: null,
        p_search: search,
        p_outcome: null,
        p_after_row: 0,
        p_limit: 10,
      };

      return async (client) =>
        await asServiceWithin(client, "read_import_review_rows", args);
    };

    const readRecords = (person: Member): Step => {
      const args = {
        ...actingAs(person),
        p_import_id: id,
        p_plan_revision: 1,
        p_group: "needs_decision",
        p_outcome: null,
      };

      return async (client) =>
        await asServiceWithin(client, "read_import_review_records", args);
    };

    await expect(committed(read(member))).resolves.toMatchObject({
      data: { outcome: "found", tenant_id: world.A, rows: [{ row: 2 }] },
    });

    for (const [search, rows] of [
      ["MAILBOX2x", [{ row: 2 }]],
      [withAccents("mailbox2x"), [{ row: 2 }]],
      ["mailbox3x", []],
      ["mail%", []],
    ] as const) {
      await expect(committed(read(member, search))).resolves.toMatchObject({
        data: { outcome: "found", rows },
      });
    }

    await expect(committed(readRecords(member))).resolves.toEqual({
      data: {
        outcome: "found",
        tenant_id: world.A,
        revision: 6,
        brought_in_count: 0,
        records: [
          {
            record_id: recordIdOf("Mailbox2x"),
            brought_in: false,
            address_open: false,
            related: false,
            set_records: null,
            left_out_fields: null,
            reason_code: "shared_mailbox",
            refused_choice: null,
            address_from_service: false,
            excluded: false,
            expired: false,
            left_out_in_review: false,
            multiple: false,
            rows: 1,
            last_row: 2,
          },
        ],
      },
    });

    for (const person of [
      left,
      donor,
      { ...member, user: stranger.user },
      { ...stranger, user },
      { ...member, assignment: randomUUID() },
      { ...member, assignment, user: randomUUID() },
    ]) {
      await expect(committed(read(person))).resolves.toMatchObject({
        code: "42501",
      });
      await expect(committed(readRecords(person))).resolves.toMatchObject({
        code: "42501",
      });
      await expect(committed(decide(person, id))).resolves.toMatchObject({
        code: "42501",
      });
    }

    await expect(committed(read(stranger))).resolves.toEqual({
      data: { outcome: "not_found" },
    });
    await expect(committed(readRecords(stranger))).resolves.toEqual({
      data: { outcome: "not_found" },
    });
    await expect(committed(decide(stranger, id))).resolves.toEqual({
      data: { outcome: "not_found" },
    });
  });

  const older = async (member: Member, id: string, revision: number) => {
    const operation = { p_operation_id: randomUUID(), p_import_id: id };

    const opened = human(member, "open_data_import_plan", {
      ...operation,
      p_expected_revision: revision,
      p_content: JSON.stringify({
        schemaVersion: 1,
        target: { id: "staff-import", version: "1" },
        rows: [],
      }),
    });

    return { opened, operation };
  };

  it("answers the older one-request way as changed once a check runs or has made a plan", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    knownPeople(s);
    const member = world.staffOf(world.A);

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await toColumns(s, fileOf(["Fresh"]), 1)),
        columns: MATCHES,
      }),
    );

    const early = await older(member, confirmed.id, confirmed.revision);
    await expect(committed(early.opened)).resolves.toMatchObject({
      data: { outcome: "opened", plan_revision: 1 },
    });

    const finish = human(member, "finish_data_import_plan", {
      ...early.operation,
      p_plan_revision: 1,
    });

    const refusedNow = async () => {
      const { revision } = await readImport(s, confirmed.id);
      const { opened } = await older(member, confirmed.id, revision);
      await expect(committed(opened)).resolves.toEqual(CHANGED);
      await expect(committed(early.opened)).resolves.toEqual(CHANGED);
      await expect(committed(finish)).resolves.toEqual(CHANGED);
    };

    await startCheck(s, target(confirmed));
    await refusedNow();
    await drain(world.work, s.planJob, s.planBox);
    await refusedNow();
    await expect(readImport(s, confirmed.id)).resolves.toMatchObject({
      plan: { revision: 2, new: 1 },
    });
    saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await readImport(s, confirmed.id)),
        columns: MATCHES,
      }),
    );
    await refusedNow();
  });

  it("answers the older way as changed after a check that opened its plan and stopped", async () => {
    const world = await makeWorld();
    await turnOn(world);
    const s = stage(world);
    knownPeople(s);
    const member = world.staffOf(world.A);

    const confirmed = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await toColumns(s, fileOf(["Fresh"]), 1)),
        columns: MATCHES,
      }),
    );

    const early = await older(member, confirmed.id, confirmed.revision);
    await expect(committed(early.opened)).resolves.toMatchObject({
      data: { outcome: "opened" },
    });

    const { request: part } = await toSecondChunk(world, s, confirmed);

    await expect(
      asService(db, "stop_import_plan", {
        p_dispatch_request_id: part,
        p_code: "not_switched_on",
      }),
    ).resolves.toMatchObject({ data: { outcome: "stopped" } });

    const { revision } = await readImport(s, confirmed.id);
    const again = await older(member, confirmed.id, revision);
    await expect(committed(again.opened)).resolves.toEqual(CHANGED);
    await expect(
      committed(
        human(member, "finish_data_import_plan", {
          ...early.operation,
          p_plan_revision: 1,
        }),
      ),
    ).resolves.toEqual(CHANGED);
  });

  it("reads a content once for a part, however often the file holds it", async () => {
    const { world, s, id, member } = await reviewed(["Mailbox"]);
    await committed(decide(member, id));

    const { held } = await toSecondChunk(world, s, await readImport(s, id));

    await db.query("begin");

    try {
      await db.query(
        `insert into ${ROWS}
         select copy.*
           from ${ROWS} s, generate_series(2, 20000) n,
                jsonb_populate_record(s, jsonb_build_object(
                  'row_number', 1 + n, 'position', n,
                  'content', s.content || jsonb_build_object('ordinal', 1 + n))) as copy
          where s.import_id = $1`,
        [id],
      );
      await db.query(`analyze ${ROWS}`);
      await db.query(
        `insert into ${DECISIONS}
         select copy.*
           from ${DECISIONS} d, generate_series(2, 20000) n,
                jsonb_populate_record(d, jsonb_build_object('row_number', 1 + n)) as copy
          where d.import_id = $1`,
        [id],
      );

      const rowsRead = async () => {
        const { rows } = await db.query(
          `select (seq_tup_read + idx_tup_fetch)::int as n
             from pg_stat_xact_user_tables where relid = $1::regclass`,
          [ROWS],
        );

        return z.object({ n: z.number() }).parse(rows[0]).n;
      };

      const before = await rowsRead();

      const answer = await asServiceWithin(db, "record_import_plan_rows", {
        ...held,
        p_rows: Array.from({ length: 100 }, (_, index) => ({
          ...asNew,
          row_number: index + 2,
          planned: "needs_decision",
          reason_code: "shared_mailbox",
          record_id: recordIdOf("Mailbox2x"),
          record_revision: "r1",
          fitted_record_ids: [recordIdOf("Mailbox2x")],
          match_planned: "fill_in",
          changes: [],
        })),
      });

      expect(answer).toMatchObject(RECORDED);
      expect((await rowsRead()) - before).toBeLessThan(200_000);

      const { rows } = await db.query(
        `select count(*)::int as carried from ${ROWS} where import_id = $1 and plan_revision = 2 and decision = 'leave_out'`,
        [id],
      );

      expect(rows).toEqual([{ carried: 100 }]);
    } finally {
      await db.query("rollback");
    }
  });

  it("takes a decision only for rows of the reason it names", async () => {
    const { s, id, member } = await reviewed(["Mailbox", "Taken"]);

    for (const rows of [[3], [2, 3]]) {
      await expect(
        committed(decide(member, id, { p_rows: rows })),
      ).resolves.toMatchObject(CHANGED);
    }

    await expect(readImport(s, id)).resolves.toMatchObject({
      plan: { groups: { needs_decision: 2, left_out: 0 } },
    });
  });

  it("takes no choice the owner refused, whoever asks the database", async () => {
    const { s, id, member } = await reviewed(["Unfit", "Stuck", "Loose"]);

    for (const [row, choice, reason] of [
      [2, "add_as_new", "shared_mailbox"],
      [3, "use_match", "shared_mailbox"],
      [4, "use_match", "uncertain_match"],
    ] as const) {
      await expect(
        committed(
          decide(member, id, {
            p_rows: [row],
            p_choice: choice,
            p_reason_code: reason,
          }),
        ),
      ).resolves.toEqual(CHANGED);
    }

    await expect(readImport(s, id)).resolves.toMatchObject({
      plan: { groups: { needs_decision: 3 } },
    });
  });

  it("changes no row of the plan after Confirm", async () => {
    const { s, id, member } = await reviewed(["Mailbox", "Fresh"]);
    const rewrite = `update ${ROWS} set planned = 'new', decision = 'add_as_new' where import_id = $1 and row_number = 2`;

    await expect(committed(decide(member, id))).resolves.toMatchObject(
      RECORDED,
    );
    await expect(attempt(rewrite, [id])).resolves.toBe("");

    const { revision } = await readImport(s, id);

    await expect(
      committed(confirm(member, id, revision)),
    ).resolves.toMatchObject(RECORDED);
    await expect(attempt(rewrite, [id])).resolves.toBe("23514");
  });

  it("changes no decision that was stored", async () => {
    const { id, member } = await reviewed(["Mailbox"]);
    await expect(committed(decide(member, id))).resolves.toMatchObject(
      RECORDED,
    );

    await expect(
      attempt(
        `update ${DECISIONS} set choice = 'add_as_new' where import_id = $1`,
        [id],
      ),
    ).resolves.not.toBe("");
    await expect(attempt(`truncate ${DECISIONS}`)).resolves.not.toBe("");
  });

  it("finishes no check while a row is not checked", async () => {
    const { held } = await checking(["Fresh", "Same"]);

    await expect(
      asService(db, "finish_import_plan", held),
    ).resolves.toMatchObject({
      code: "23514",
      message: "imports_migration_plan_is_incomplete",
    });
    await expect(
      asService(db, "record_import_plan_rows", {
        ...held,
        p_rows: [{ ...asNew, row_number: 9 }],
      }),
    ).resolves.toMatchObject({ code: "22023" });
  });

  it("lets only the service role run a check or read and decide its rows, and answers an unknown request as unknown", async () => {
    const { rows } = await db.query(
      `select n.nspname || '.' || p.proname as name,
              has_function_privilege('anon', p.oid, 'execute')
                or has_function_privilege('authenticated', p.oid, 'execute') as people,
              has_function_privilege('service_role', p.oid, 'execute') as service
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname = any ($1) order by 1`,
      [[...WORKER_FUNCTIONS, ...REVIEW_FUNCTIONS]],
    );

    expect(rows).toEqual(
      ["public", "tenant_guard"].flatMap((schema) =>
        [...WORKER_FUNCTIONS, ...REVIEW_FUNCTIONS].toSorted().map((name) => ({
          name: `${schema}.${name}`,
          people: false,
          service: true,
        })),
      ),
    );

    const held = { p_dispatch_request_id: randomUUID() };
    const fenced = { ...held, p_fencing_token: 1 };

    for (const [name, args] of [
      ["read_import_plan_job", held],
      ["stop_import_plan", { ...held, p_code: "not_switched_on" }],
      ["read_import_plan_chunk", fenced],
      ["open_import_plan", { ...fenced, p_content: "{}" }],
      [
        "stage_import_plan_rows",
        { ...fenced, p_first_position: 1, p_rows: [] },
      ],
      ["record_import_plan_rows", { ...fenced, p_rows: [] }],
      ["finish_import_plan", fenced],
    ] satisfies [string, JsonObject][]) {
      await expect(asService(db, name, args), name).resolves.toEqual({
        data: { outcome: "unknown_anchor" },
      });
    }
  });

  it("runs no part of a check for a request of the commit job, or of another ministry", async () => {
    const { world, id } = await checking();

    for (const [tenantId, type] of [
      [world.A, "import"],
      [world.B, "import_plan"],
    ] as const) {
      const row = await world.work.create({
        tenantId,
        productArea: "imports-migration",
        workflowName: "workflows/chunk.requested",
        subject: { type, id },
        idempotencyKey: `workflow-chunk/${type}/${id}/1/1`,
        context: {
          planRevision: 1,
          chunk: 1,
          actorId: world.personOf(tenantId),
        },
      });

      await expect(
        asService(db, "read_import_plan_job", {
          p_dispatch_request_id: row?.id ?? "",
        }),
      ).resolves.toEqual({ data: { outcome: "not_found" } });
    }
  });
});
