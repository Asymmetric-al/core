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

import { createImportedPerson } from "../../../../packages/api/src/admin/crm/commands/create-person";
import type { ImportedPersonValue } from "../../../../packages/api/src/admin/crm/commands/create-person";
import type {
  ImportOwners,
  PersonAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asServiceWithin } from "../issue-2547/database-world";
import { clientOf, drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  pressConfirm,
  readImport,
  stage,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import { realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { addPerson, creationOf, ownerWithin } from "../issue-2569/live-people";
import { boundSources } from "../issue-2569/people";
import { rowsPerTable, tenantTables } from "../issue-620/harness";
import { ADMIN_URL, connectImportSuite } from "../issue-2686/wp13-0-harness";
import {
  applyUntilSettled,
  batchRow,
  commitSealed,
  giftRow,
  ok,
  sealGiftFile,
} from "../issue-2686/wp13-3-harness";

const INVISIBLE = "\u200B";
const SHARED = `sam${INVISIBLE}@example.org`;

const PEOPLE_FILE = [
  "First name,Last name,Email",
  "Ana,Reyes,ana@example.org",
  "Ben,Okoro,ben@example.org",
  "Mary,Smith,mary@example.org",
  `Sam,Cole,${SHARED}`,
  "Jane,Park,park@example.org",
].join("\n");

const ONE_MORE = `${PEOPLE_FILE}\nEve,Lind,eve@example.org`;

const COLUMNS = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
];

const SAM = 5;
const JANE = 6;

const MAIL_AND_RECEIPTS = [
  "contribution_approval_notifications",
  "contribution_notification_events",
  "contribution_receipt_snapshots",
  "donation_saga_outbox",
  "email_events",
  "email_send_logs",
  "eve_notification_records",
  "gift_receipt_facts",
  "gift_receipt_files",
  "gift_receipt_records",
  "notification_queue",
  "private.receipt_reissues",
  "private.workflow_mail_outcomes",
];

const RUN_RECORDS =
  /^(?:audit_logs|imports_migration_\w+|workflow_\w+|private\.import_\w+|private\.staff_sessions?\w*)$/u;

const NESTED: ReadonlyMap<string, string> = new Map([
  ["BEGIN", "savepoint nested"],
  ["COMMIT", "release savepoint nested"],
  ["ROLLBACK", "rollback to savepoint nested"],
]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2682: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2682 story 16: an old export, twice", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const send = db.query.bind(db);

  Object.assign(db, {
    query: async (text: string, values?: unknown[]) =>
      await send(NESTED.get(text) ?? text, values),
  });

  beforeAll(async () => {
    await connectImportSuite(db);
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

  const never = async () =>
    await Promise.reject(new Error("The import wrote to a person it matched"));

  const livePeople = (world: RealWorld): Partial<ImportOwners> => {
    const client = clientOf({
      ...world.work,
      rpc: async (name, { p_values: values, ...args }) =>
        await asServiceWithin(db, name, {
          ...args,
          p_values: JSON.stringify(values),
        }),
    });

    return {
      ...ownerWithin(db, world),
      addPerson: async ({
        actingPerson,
        fence,
        origin,
        values,
        separateFrom,
      }): Promise<PersonAnswer> => {
        const answer = await createImportedPerson({
          client,
          fence,
          actingProfileId: actingPerson.personId,
          importId: origin.importId,
          row: origin.row,
          values: z.array(z.custom<ImportedPersonValue>()).parse(values),
          separateFrom,
        });

        if (answer.outcome === "added") {
          return {
            ...answer,
            effects: [await creationOf(db, answer.personId)],
          };
        }

        if (answer.outcome === "refused") {
          return answer;
        }

        throw new Error(answer.outcome);
      },
      fillInPerson: never,
      restrictPerson: never,
      addToHousehold: never,
      keepOptInEvidence: never,
    };
  };

  const peopleIn = async (tenant: string) => {
    const { rows } = await db.query(
      `select d.name, d.email, count(g.id)::int as gifts, coalesce(sum(g.amount), 0)::int as cents
         from public.donors d
         left join public.posted_gifts g on g.donor_id = d.id and g.tenant_id = d.tenant_id
        where d.tenant_id = $1
        group by d.id, d.name, d.email order by d.name, d.email`,
      [tenant],
    );

    return z
      .array(
        z.object({
          name: z.string(),
          email: z.string(),
          gifts: z.number(),
          cents: z.number(),
        }),
      )
      .parse(rows)
      .map(({ name, email, gifts, cents }) => [name, email, gifts, cents]);
  };

  const idOf = async (sql: string, values: readonly string[]) => {
    const { rows } = await db.query(sql, [...values]);

    return z.tuple([z.object({ id: z.guid() })]).parse(rows)[0].id;
  };

  const givingTo = async (tenant: string) => {
    const entity = await idOf(
      "insert into public.legal_entities (tenant_id, name, legal_name, country_code, currency) values ($1, 'Sample', 'Sample', 'US', 'usd') returning id",
      [tenant],
    );

    return await idOf(
      "insert into public.funds (tenant_id, legal_entity_id, name, currency, public_visibility) values ($1, $2, 'General', 'usd', 'direct_link_only') returning id",
      [tenant, entity],
    );
  };

  const sampleOrganization = async () => {
    const world = await realWorld(db);
    await turnOn(world);
    const { A: tenant } = world;

    const sams = [
      await addPerson(db, tenant, { name: "Sam Cole", email: SHARED }),
      await addPerson(db, tenant, {
        name: "Sam Cole",
        email: "sam@example.org",
      }),
    ] as const;

    await addPerson(db, tenant, {
      name: "Mary Smith",
      email: "mary@example.org",
    });
    await addPerson(db, tenant, {
      name: "John Park",
      email: "park@example.org",
    });

    const s = stage(world, undefined, boundSources());
    Object.assign(s.owners, livePeople(world));
    s.answers.sight = () => ({ sight: "seen", label: "Person", now: [] });

    const job = createPeopleImportJob({
      owners: s.owners,
      sources: boundSources().sources,
      access: s.ports.access,
      registry: REGISTRY,
    });

    const { user, assignment = "" } = world.staffOf(tenant);
    const actor = { user, assignment, tenant, email: "" };
    const fund = await givingTo(tenant);

    const groupsOf = async (importId: string) =>
      (await readImport(s, importId)).plan?.groups;

    const confirm = async (importId: string) => {
      const confirmed = await pressConfirm(s, importId, { planRevision: 1 });

      if (confirmed.outcome === "refused") {
        return confirmed.code;
      }

      if (confirmed.job !== undefined) {
        await sendJob(confirmed.job, s.planBox.dispatcher);
        await drain(world.work, job, s.planBox);
      }

      return (await readImport(s, importId)).status;
    };

    const decide = async (importId: string, row: number, choice: string) =>
      (
        await s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId,
          planRevision: 1,
          row,
          seenDecision: null,
          choice,
          ...(row === SAM && { recordId: sams[1] }),
        })
      ).outcome;

    const couldBe = async (importId: string, row: number) => {
      const { rows } = await db.query(
        "select fitted_record_ids as ids from public.imports_migration_staged_rows where import_id = $1 and row_number = $2",
        [importId, row],
      );

      return z.tuple([z.object({ ids: z.array(z.guid()) })]).parse(rows)[0].ids;
    };

    const importPeople = async (file = PEOPLE_FILE) => {
      const { id } = await toReview(s, file, 1, COLUMNS);
      const groups = await groupsOf(id);
      const undecided = await confirm(id);
      const samCouldBe = await couldBe(id, SAM);

      const decisions = [
        await decide(id, SAM, "use_match"),
        await decide(id, JANE, "leave_out"),
      ];

      return {
        groups,
        undecided,
        samCouldBe: new Set(samCouldBe),
        decisions,
        status: await confirm(id),
        outcomes: (await world.outcomes(id)).map(
          ({ row_number: row, outcome }) => [row, outcome],
        ),
      };
    };

    const importGifts = async () => {
      const donor = async (email: string) =>
        await idOf(
          "select id from public.donors where tenant_id = $1 and email = $2",
          [tenant, email],
        );

      const gifts = [
        { id: "g-1", email: "ana@example.org", cents: "2500" },
        { id: "g-2", email: "ana@example.org", cents: "4000" },
        { id: "g-3", email: "mary@example.org", cents: "1000" },
      ];

      const rows = [];

      for (const { id, email, cents } of gifts) {
        rows.push(
          giftRow(
            "legacy_crm",
            id,
            { fund, worker: "", donor: await donor(email) },
            { lines: [{ kind: "fund", amount: cents }] },
          ),
        );
      }

      const sealed = await sealGiftFile(db, actor, "legacy_crm", rows);
      ok(await commitSealed(db, actor, sealed));
      await applyUntilSettled(db, sealed.batchId);
      const { state, actual } = await batchRow(db, sealed.batchId);

      return {
        state,
        created: actual?.created,
        unchanged: actual?.unchanged,
      };
    };

    return { world, tenant, sams: new Set(sams), importPeople, importGifts };
  };

  const grown = (
    before: ReadonlyMap<string, number>,
    after: ReadonlyMap<string, number>,
  ) =>
    Object.fromEntries(
      [...new Set([...before.keys(), ...after.keys()])].flatMap((table) => {
        const more = (after.get(table) ?? 0) - (before.get(table) ?? 0);

        return more === 0 || RUN_RECORDS.test(table) ? [] : [[table, more]];
      }),
    );

  const workAsked = async (tenant: string) => {
    const { rows } = await db.query(
      "select distinct product_area as area from public.workflow_dispatch_requests where tenant_id = $1",
      [tenant],
    );

    return z.array(z.object({ area: z.string() })).parse(rows);
  };

  it("adds no person and no gift again, sends nothing, and leaves the unclear rows to a person both times", async () => {
    const { tenant, sams, importPeople, importGifts } =
      await sampleOrganization();

    const known = await tenantTables(db);
    expect(MAIL_AND_RECEIPTS.filter((name) => !known.includes(name))).toEqual(
      [],
    );

    const atFirst = await rowsPerTable(db, tenant);

    const first = await importPeople();
    const firstGifts = await importGifts();
    const afterFirst = await rowsPerTable(db, tenant);
    const people = await peopleIn(tenant);

    expect(first).toMatchObject({
      groups: { no_change: 1, needs_decision: 2 },
      undecided: "rows_need_decision",
      samCouldBe: sams,
      decisions: ["recorded", "recorded"],
      status: "needs_attention",
      outcomes: [
        [2, "added"],
        [3, "added"],
      ],
    });
    expect(firstGifts).toEqual({
      state: "committed",
      created: 3,
      unchanged: 0,
    });
    expect(people).toEqual([
      ["Ana Reyes", "ana@example.org", 2, 6500],
      ["Ben Okoro", "ben@example.org", 0, 0],
      ["John Park", "park@example.org", 0, 0],
      ["Mary Smith", "mary@example.org", 1, 1000],
      ["Sam Cole", "sam@example.org", 0, 0],
      ["Sam Cole", SHARED, 0, 0],
    ]);
    const addedFirst = grown(atFirst, afterFirst);
    expect(addedFirst).toMatchObject({
      crm_person_receipts: 2,
      donors: 2,
      parties: 2,
      posted_gift_lines: 3,
      posted_gifts: 3,
    });
    expect(MAIL_AND_RECEIPTS.filter((name) => name in addedFirst)).toEqual([]);

    const second = await importPeople();
    const secondGifts = await importGifts();

    expect(second).toMatchObject({
      groups: { no_change: 3, needs_decision: 2 },
      undecided: "rows_need_decision",
      samCouldBe: sams,
      decisions: ["recorded", "recorded"],
      status: "nothing_to_add",
      outcomes: [],
    });
    expect(secondGifts).toEqual({
      state: "committed",
      created: 0,
      unchanged: 3,
    });
    await expect(peopleIn(tenant)).resolves.toEqual(people);
    expect(grown(afterFirst, await rowsPerTable(db, tenant))).toEqual({});

    const later = await importPeople(ONE_MORE);

    expect(later).toMatchObject({
      groups: { no_change: 3, needs_decision: 2 },
      undecided: "rows_need_decision",
      samCouldBe: sams,
      status: "needs_attention",
      outcomes: [[7, "added"]],
    });
    await expect(peopleIn(tenant)).resolves.toEqual([
      ...people.slice(0, 2),
      ["Eve Lind", "eve@example.org", 0, 0],
      ...people.slice(2),
    ]);

    const addedInAll = grown(afterFirst, await rowsPerTable(db, tenant));
    expect(addedInAll).toMatchObject({ donors: 1, parties: 1 });
    expect(
      [...MAIL_AND_RECEIPTS, "posted_gifts", "posted_gift_lines"].filter(
        (name) => name in addedInAll,
      ),
    ).toEqual([]);
    await expect(workAsked(tenant)).resolves.toEqual([
      { area: "imports-migration" },
    ]);
  }, 120_000);
});
