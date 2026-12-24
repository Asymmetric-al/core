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

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  asService,
  asServiceWithin,
  LEDGER,
} from "../issue-2547/database-world";
import { claimArgs, dataOf, deliver, drain } from "../issue-2547/harness";
import type { Answer } from "../issue-2547/harness";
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
import {
  addMember,
  callAs,
  codeOf,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld } from "../issue-2557/real-world";
import { fileOf, KIND_NAMES, knownPeople } from "./people";
import type { KindName } from "./people";
import { describeReview } from "./review-scenarios";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const IMPORTS = "public.imports_migration_imports";
const ROWS = "public.imports_migration_staged_rows";
const PLANS = "public.imports_migration_plan_revisions";
const DECISIONS = "public.imports_migration_plan_decisions";

const WORKER_FUNCTIONS = [
  "finish_import_plan",
  "open_import_plan",
  "read_import_plan_chunk",
  "read_import_plan_job",
  "record_import_plan_rows",
  "stage_import_plan_rows",
  "stop_import_plan",
];

const CHANGED = { data: { outcome: "changed_elsewhere" } };
const REPLACED = { data: { outcome: "replaced" } };
const RECORDED = { data: { outcome: "recorded" } };

type Step = (client: pg.Client) => Promise<Answer>;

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

  describeReview("the shared scenarios", makeWorld, { files: 5 });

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

    await startCheck(s, target(confirmed));
    const event = s.planBox.events.shift();

    if (event === undefined) {
      throw new Error("No event was sent");
    }

    await deliver(world.work, s.planJob, s.planBox, event);

    const { rows } = await db.query(
      `select id from ${LEDGER} where subject_id = $1 and context ->> 'chunk' = '2'`,
      [confirmed.id],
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
      id: confirmed.id,
      member: world.staffOf(world.A),
      held,
      request,
    };
  };

  const race = async (one: Step, other: Step) => {
    const { rows } = await second.query("select pg_backend_pid() as pid");
    const { pid } = z.object({ pid: z.number() }).parse(rows[0]);

    await first.query("begin");
    const answer = await one(first);
    await second.query("begin");
    const waiting = other(second);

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

    await first.query("commit");
    const late = await waiting;
    await second.query("commit");

    return [answer, late];
  };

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

  const confirm = (member: Member, id: string) =>
    human(member, "confirm_data_import", {
      p_import_id: id,
      p_plan_revision: 1,
    });

  const decide = (member: Member, id: string, choice = "leave_out") =>
    human(member, "decide_data_import_rows", {
      p_import_id: id,
      p_plan_revision: 1,
      p_choice: choice,
      p_reason_code: "shared_mailbox",
      p_rows: [2],
    });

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
    problems: null,
  };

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
        const press = confirm(member, id);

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

    it("Confirm and a decision: Confirm takes only what was decided before it", async () => {
      const { s, id, member } = await reviewed(["Mailbox", "Fresh"]);

      await expect(
        race(decide(member, id), confirm(member, id)),
      ).resolves.toMatchObject([RECORDED, RECORDED]);
      await expect(readImport(s, id)).resolves.toMatchObject({
        status: "importing",
        plan: { new: 1, groups: { left_out: 1 } },
      });

      const other = await reviewed(["Mailbox", "Fresh"]);

      await expect(
        race(confirm(other.member, other.id), decide(other.member, other.id)),
      ).resolves.toMatchObject([
        { data: { outcome: "needs_decision" } },
        RECORDED,
      ]);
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

    it.each(["decision", "check"])(
      "a person whose access ends before or after their %s: it is refused, or it was theirs",
      async (kind) => {
        const { world, s, id } = await reviewed(["Mailbox"]);
        const { revision } = await readImport(s, id);

        const commandOf = (member: Member) =>
          kind === "check" ? request(member, id, revision) : decide(member, id);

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

    for (const [presser, choice] of [
      [member, "leave_out"],
      [colleague, "add_as_new"],
    ] as const) {
      await db.query("begin");
      await expect(decide(presser, id, choice)(db)).resolves.toMatchObject(
        RECORDED,
      );
      await db.query("commit");
    }

    saved(
      await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId: id,
        planRevision: 1,
        row: 3,
        choice: "add_as_new",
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

  it("takes a decision only for rows of the reason it names", async () => {
    const { s, id, member } = await reviewed(["Mailbox", "Taken"]);

    for (const rows of [[3], [2, 3]]) {
      await db.query("begin");
      await expect(
        human(member, "decide_data_import_rows", {
          p_import_id: id,
          p_plan_revision: 1,
          p_choice: "leave_out",
          p_reason_code: "shared_mailbox",
          p_rows: rows,
        })(db),
      ).resolves.toMatchObject(CHANGED);
      await db.query("commit");
    }

    await expect(readImport(s, id)).resolves.toMatchObject({
      plan: { groups: { needs_decision: 2, left_out: 0 } },
    });
  });

  it("changes no row of the plan after Confirm", async () => {
    const { id, member } = await reviewed(["Mailbox", "Fresh"]);
    const rewrite = `update ${ROWS} set planned = 'new', decision = 'add_as_new' where import_id = $1 and row_number = 2`;

    await db.query("begin");
    await expect(decide(member, id)(db)).resolves.toMatchObject(RECORDED);
    await db.query("commit");
    await expect(attempt(rewrite, [id])).resolves.toBe("");

    await db.query("begin");
    await expect(confirm(member, id)(db)).resolves.toMatchObject(RECORDED);
    await db.query("commit");
    await expect(attempt(rewrite, [id])).resolves.toBe("23514");
  });

  it("changes no decision that was stored", async () => {
    const { id, member } = await reviewed(["Mailbox"]);
    await db.query("begin");
    await expect(decide(member, id)(db)).resolves.toMatchObject(RECORDED);
    await db.query("commit");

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

  it("lets only the service role run a check, and answers an unknown request as unknown", async () => {
    const { rows } = await db.query(
      `select n.nspname || '.' || p.proname as name,
              has_function_privilege('anon', p.oid, 'execute')
                or has_function_privilege('authenticated', p.oid, 'execute') as people,
              has_function_privilege('service_role', p.oid, 'execute') as service
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname = any ($1) order by 1`,
      [WORKER_FUNCTIONS],
    );

    expect(rows).toEqual(
      ["public", "tenant_guard"].flatMap((schema) =>
        WORKER_FUNCTIONS.map((name) => ({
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
