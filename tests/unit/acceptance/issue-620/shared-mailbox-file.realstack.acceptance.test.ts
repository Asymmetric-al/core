import { randomUUID } from "node:crypto";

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
} from "vitest";
import { z } from "zod";

import {
  createImportedPerson,
  PERSON_FIELDS,
} from "../../../../packages/api/src/admin/crm/commands/create-person";
import type { ImportedPersonValue } from "../../../../packages/api/src/admin/crm/commands/create-person";
import type {
  ImportOwners,
  PersonValue,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { addPerson, clientWithin, liveWorld } from "../issue-2569/live-people";
import type { LiveWorld } from "../issue-2569/live-people";
import { boundSources } from "../issue-2569/people";
import { DONORS, grantImportsRun, OUTCOMES, STAGED, valueOf } from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const FILE = [
  "First name,Last name,Email,Phone",
  "Mary,Smith,mary@example.org,",
  "John,Smith,mary@example.org,",
  "Karl,Berg,karl@example.org,555 0003",
  "Eva,Berg,karl@example.org,",
  "Ana,Reyes,ana@example.org,555 0005",
  "Tom,Reyes,ana@example.org,",
  "Ana,Reyes,ana@example.org,555 0005",
  "Ana,Reyes,ana@example.org,555 0008",
  "Lea,Kim,,",
  "Bo,Lund,bo@example.org,",
].join("\n");

const COLUMNS = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
  { column: 4, field: "phone", rules: { country: "US" } },
];

const inTable = (row: number) => row - 1;
const inFile = (row: number) => row + 1;

const planRow = z.record(z.string(), z.json());

const field = z.enum(PERSON_FIELDS);

const given = ({
  field: key,
  value,
  country,
}: PersonValue): ImportedPersonValue =>
  country === undefined
    ? { field: field.parse(key), value }
    : { field: "phone", value, country };

describe.skipIf(!ADMIN_URL)(
  "#620 a file with people who share a mailbox, as figured out on paper",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    let live: LiveWorld;
    let s: Stage;
    let mary: string;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      live = await liveWorld(db);
      await grantImportsRun(db);
      await turnOn(live.world);
      mary = await addPerson(db, live.tenant, {
        name: "Mary Smith",
        email: "mary@example.org",
      });
      await addPerson(db, live.tenant, {
        name: "Karl Berg",
        email: "karl@example.org",
      });

      const client = clientWithin(db, live.world);

      const writes: Pick<ImportOwners, "addPerson" | "fillInPerson"> = {
        addPerson: async ({ actingPerson, origin, values, separateFrom }) => {
          if (origin.row === inFile(10)) {
            await addPerson(db, live.tenant, {
              name: "Bea Lund",
              email: "bo@example.org",
            });
          }

          const answer = await createImportedPerson({
            client,
            tenantId: actingPerson.tenantId,
            actingProfileId: actingPerson.personId,
            importId: origin.importId,
            row: origin.row,
            values: values.map(given),
            separateFrom,
          });

          if (answer.outcome !== "added" && answer.outcome !== "refused") {
            throw new Error(answer.outcome);
          }

          return answer;
        },
        fillInPerson: async ({ record, additions }) => {
          const phones = additions.flatMap((addition) =>
            addition.field === "phone" && "value" in addition
              ? [addition.value.value]
              : [],
          );

          await db.query(
            `update ${DONORS} set phone = $2 where party_id = $1`,
            [record.id, phones[0]],
          );

          return {
            outcome: "answered",
            fields: phones.map(() => ({ field: "phone", did: "added" })),
          };
        },
      };

      s = stage(live.world, undefined, boundSources());
      Object.assign(s.owners, live.owner, writes);
      s.answers.sight = (id) => ({ sight: "seen", label: id, now: [] });
    });

    afterEach(async () => {
      await live.end();
    });

    afterAll(async () => {
      await db.end();
    });

    const planned = async (importId: string) =>
      z
        .array(
          z.tuple([
            z.number(),
            z.string(),
            z.string().nullable(),
            z.string().nullable(),
          ]),
        )
        .parse(
          await valueOf(
            db,
            `select jsonb_agg(jsonb_build_array(r.row_number, r.planned, r.reason_code, d.name) order by r.row_number) as value
               from ${STAGED} r left join ${DONORS} d on d.party_id = r.record_id
              where r.import_id = $1 and r.plan_revision = (select max(plan_revision) from ${STAGED} where import_id = $1)`,
            [importId],
          ),
        )
        .map(([row, ...rest]) => [inTable(row), ...rest]);

    const decide = async (importId: string, row: number, choice: string) => {
      await expect(
        s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId,
          planRevision: 1,
          row: inFile(row),
          seenDecision: null,
          choice,
        }),
      ).resolves.not.toMatchObject({ outcome: "refused" });
    };

    const run = async (importId: string) => {
      const confirmed = await s.commands.confirm(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision: 1,
      });

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("The import did not start");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);
      await drain(
        live.world.work,
        createPeopleImportJob({
          owners: s.owners,
          access: s.ports.access,
          registry: REGISTRY,
        }),
        s.planBox,
      );
    };

    const outcomes = async (importId: string) =>
      z
        .array(z.tuple([z.number(), z.string(), z.json(), z.json()]))
        .parse(
          await valueOf(
            db,
            `select jsonb_agg(jsonb_build_array(row_number, outcome, reason_code, left_out_fields) order by row_number) as value
               from ${OUTCOMES} where import_id = $1`,
            [importId],
          ),
        )
        .map(([row, ...rest]) => [inTable(row), ...rest]);

    const people = async () =>
      await valueOf(
        db,
        `select jsonb_agg(jsonb_build_array(d.name, d.email, d.phone, m.email_normalized) order by d.name) as value
           from ${DONORS} d left join public.crm_shared_mailboxes m on m.party_id = d.party_id
          where d.tenant_id = $1`,
        [live.tenant],
      );

    it("adds each person once, also when the same file comes again", async () => {
      const first = await toReview(s, FILE, 1, COLUMNS);

      await expect(planned(first.id)).resolves.toEqual([
        [1, "no_change", null, "Mary Smith"],
        [2, "needs_decision", "first_name_differs", "Mary Smith"],
        [3, "fill_in", null, "Karl Berg"],
        [4, "needs_decision", "first_name_differs", "Karl Berg"],
        [5, "new", null, null],
        [6, "new", null, null],
        [7, "new", null, null],
        [8, "new", null, null],
        [9, "new", null, null],
        [10, "new", null, null],
      ]);

      await decide(first.id, 2, "add_as_new");
      await decide(first.id, 4, "leave_out");
      await run(first.id);

      await expect(outcomes(first.id)).resolves.toEqual([
        [2, "added", null, ["email"]],
        [3, "filled_in", null, null],
        [5, "added", null, null],
        [6, "not_added", "email_taken", null],
        [7, "not_added", "changed_since_check", null],
        [8, "not_added", "changed_since_check", null],
        [9, "added", null, null],
        [10, "not_added", "email_taken", null],
      ]);

      await expect(live.world.duplicates(first.id)).resolves.toMatchObject([
        {
          row_number: inFile(2),
          duplicate_kind: "likely_spouses",
          other_record_id: mary,
        },
      ]);

      const after = [
        ["Ana Reyes", "ana@example.org", "555 0005", null],
        ["Bea Lund", "bo@example.org", null, null],
        ["John Smith", null, null, "mary@example.org"],
        ["Karl Berg", "karl@example.org", "555 0003", null],
        ["Lea Kim", null, null, null],
        ["Mary Smith", "mary@example.org", null, null],
      ];

      await expect(people()).resolves.toEqual(after);

      const second = await toReview(s, FILE, 1, COLUMNS);

      await expect(planned(second.id)).resolves.toEqual([
        [1, "needs_decision", "shared_mailbox", "Mary Smith"],
        [2, "needs_decision", "shared_mailbox", "John Smith"],
        [3, "no_change", null, "Karl Berg"],
        [4, "needs_decision", "first_name_differs", "Karl Berg"],
        [5, "no_change", null, "Ana Reyes"],
        [6, "needs_decision", "first_name_differs", "Ana Reyes"],
        [7, "no_change", null, "Ana Reyes"],
        [8, "kept", null, "Ana Reyes"],
        [9, "new", null, null],
        [10, "needs_decision", "first_name_differs", "Bea Lund"],
      ]);
      await expect(people()).resolves.toEqual(after);
    });

    const checkWith = async (row: number, patch: JsonObject) => {
      const { work } = live.world;
      const codes: unknown[] = [];
      const mapped = await toColumns(s, FILE, 1);

      const confirmed = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(mapped),
          columns: COLUMNS,
        }),
      );

      const { id } = await startCheck(s, target(confirmed));

      await drain(
        {
          ...work,
          rpc: async (name, args) => {
            if (name !== "record_import_plan_rows") {
              return await work.rpc(name, args);
            }

            const rows = z.array(planRow).parse(args.p_rows);

            const answer = await work.rpc(name, {
              ...args,
              p_rows: rows.map((staged) =>
                staged.row_number === inFile(row)
                  ? { ...staged, ...patch }
                  : staged,
              ),
            });

            codes.push("code" in answer ? answer.code : "recorded");

            return answer;
          },
        },
        s.planJob,
        s.planBox,
      ).catch(() => []);

      return { id, codes };
    };

    const invalidPlans: readonly (readonly [string, number, JsonObject])[] = [
      ...[[], ["email", "email"], ["unknown"], [{}], ["email", "name"]].map(
        (fields) =>
          ["an invalid list", 2, { left_out_fields: fields }] as const,
      ),
      ["a new row", 5, { left_out_fields: ["email"] }],
      ["a matched row", 1, { left_out_fields: ["email"] }],
      ["something else than a list", 2, { left_out_fields: "email" }],
      [
        "a row that can't be added as new",
        2,
        {
          left_out_fields: ["email"],
          refused_choice: "add_as_new",
          refused_fields: ["phone"],
        },
      ],
    ];

    it.each(invalidPlans)(
      "stores nothing left out for %s",
      async (_, row, patch) => {
        await expect(checkWith(row, patch)).resolves.toMatchObject({
          codes: ["22023"],
        });
      },
    );

    it("never changes what the check said is left out", async () => {
      const { id, codes } = await checkWith(2, {});
      expect(codes).toEqual(["recorded"]);

      await expect(
        db.query(
          `update ${STAGED} set left_out_fields = null where import_id = $1 and row_number = $2`,
          [id, inFile(2)],
        ),
      ).rejects.toThrow("posted_fact_immutable");
    });
  },
);
