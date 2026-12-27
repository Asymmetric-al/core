import { afterAll, assert, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  addPaidGift,
  addStaffReader,
  createAnonymousGiverFixture,
  giverStrings,
} from "./anonymous-giver-fixture";
import type {
  AnonymousGiverFixture,
  FixtureGift,
  Giver,
  StaffReader,
  StaffRoleKind,
} from "./anonymous-giver-fixture";
import { collectStrings } from "./fixtures";
import { adminDatabase, dataApiClient, describeLive } from "./live-stack";
import { PENDING_LOCK_COLUMNS } from "./pending-lock-columns";

import type pg from "pg";

const relationRows = z.array(
  z.object({ relation: z.string(), columns: z.array(z.string()) }),
);

const functionNames = z.array(z.object({ name: z.string() }));

const answerRow = z.object({ answer: z.unknown() });

const INVOKER_FUNCTIONS_ON_THESE_TABLES = {
  crm_donor_rows: "crm_donor_rows($1, 'a')",
  crm_donors_list: "crm_donors_list($1)",
  crm_notes_page: "crm_notes_page($1, NULL, 'createdAt', true, 0, 100)",
  crm_relationships_page:
    "crm_relationships_page($1, NULL, NULL, 'displayName', false, 0, 100, now())",
  search_crm_donors: "search_crm_donors($1, 'a')",
  search_donor_ids: "search_donor_ids($1, 'a', 201)",
  staff_contributions_summary: "staff_contributions_summary()",
  staff_home_counts: "staff_home_counts($1)",
};

const nullableTexts = z.record(z.string(), z.string().nullable());

const RECORD_COLUMNS_OF_POSTED_GIFTS = new Map([
  ["posted_gifts", ["donor_id"]],
  ["gift_receipt_facts", ["donor_id", "donor_legal_name", "donor_address"]],
]);

const STAFF_WITHOUT_THE_GIVER = [
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

const TOKEN =
  /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\b[a-z]{2,5}_\w{8,}|\b[0-9a-f]{40,64}\b/g;

const PROCESSOR_ID = /\b(?:pi|ch|re|sub|cus|in|evt)_(?=\w*\d)\w{8,}/;

type SweptRow = { relation: string; text: string };

const without =
  (...lists: ReadonlyMap<string, readonly string[]>[]) =>
  (relation: string, column: string) =>
    !lists.some((list) => list.get(relation)?.includes(column));

const holds = ({ text }: SweptRow, needles: string[]) =>
  needles.some((needle) => text.includes(needle));

const relationsOf = (rows: SweptRow[]) =>
  [...new Set(rows.map(({ relation }) => relation))].sort();

const tokensOf = (rows: SweptRow[]) =>
  new Set(rows.flatMap(({ text }) => text.match(TOKEN) ?? []));

function sharedTokens(rows: SweptRow[], gift: string[], giver: string[]) {
  const ofGift = rows.filter((row) => holds(row, gift));
  const ofGiver = rows.filter((row) => holds(row, giver));

  const elsewhere = tokensOf(
    rows.filter((row) => !holds(row, gift) && !holds(row, giver)),
  );

  const fromGift = tokensOf(ofGift);

  return [...tokensOf(ofGiver)].filter(
    (token) => fromGift.has(token) && !elsewhere.has(token),
  );
}

describeLive(
  "FR-112: what staff may read outside the gated gift functions",
  (stack) => {
    let db: pg.Client;
    let f: AnonymousGiverFixture;
    let staff: Record<StaffRoleKind, StaffReader>;
    let relations: z.infer<typeof relationRows>;
    const anonymous: { name: string; gift: string[]; giver: string[] }[] = [];

    async function giftStrings(gift: FixtureGift) {
      const { rows } = await db.query(
        `SELECT d.id::text AS donation, sg.id::text AS staged, pg.id::text AS posted,
                facts.id::text AS facts, d.stripe_payment_intent_id AS intent
           FROM public.donations AS d
           LEFT JOIN public.staged_gifts AS sg ON sg.donation_id = d.id
           LEFT JOIN public.posted_gifts AS pg ON pg.donation_id = d.id
           LEFT JOIN public.gift_receipt_facts AS facts ON facts.posted_gift_id = pg.id
          WHERE d.id = $1`,
        [gift.donationId],
      );

      const ids = rows.flatMap((row) =>
        Object.values(nullableTexts.parse(row)).filter((id) => id !== null),
      );

      return [...new Set(ids)];
    }

    async function rowsReadBy(
      reader: StaffReader,
      readable: ReturnType<typeof without>,
    ) {
      const client = dataApiClient(stack, reader.token, reader.headers);
      const swept: SweptRow[] = [];

      const queue = relations.map(({ relation, columns }) => ({
        relation,
        columns: columns.filter((column) => readable(relation, column)),
      }));

      async function readNext() {
        for (let next = queue.pop(); next; next = queue.pop()) {
          const { relation, columns } = next;
          let read = 0;
          let total = columns.length > 0 ? 1 : 0;

          while (read < total) {
            const { data, error, count } = await client
              .from(z.custom<"donations">(() => true).parse(relation))
              .select(columns.join(","), { count: "exact" })
              .range(read, read + 999);

            expect(error, relation).toBeNull();

            const page = z.array(z.unknown()).parse(data);
            total = count ?? 0;
            expect(page.length > 0 || total === 0, relation).toBe(true);
            read += page.length;
            swept.push(
              ...page.map((row) => ({
                relation,
                text: [...collectStrings(row)].join("\n"),
              })),
            );
          }
        }
      }

      await Promise.all(Array.from({ length: 6 }, readNext));

      return swept;
    }

    async function relinkTo(gift: FixtureGift, giver: Giver) {
      const { rows } = await db.query(
        `SELECT id::text AS id, updated_at::text AS updated_at
           FROM public.staged_gifts WHERE donation_id = $1`,
        [gift.donationId],
      );

      const staged = z
        .object({ id: z.string(), updated_at: z.string() })
        .parse(rows[0]);

      const { error } = await dataApiClient(
        stack,
        staff.finance.token,
        staff.finance.headers,
      ).rpc("relink_staged_gift_donor", {
        p_tenant_id: f.fx.A.tenant,
        p_staged_gift_id: staged.id,
        p_donor_id: z.string().parse(giver.donorId),
        p_expected_updated_at: staged.updated_at,
        p_reason: "R50a fixture",
      });

      expect(error).toBeNull();
    }

    beforeAll(async () => {
      db = await adminDatabase(stack);
      f = await createAnonymousGiverFixture(stack, db);

      staff = {
        ...f.readers,
        development: await addStaffReader(stack, db, f.fx.A, "development"),
        hr: await addStaffReader(stack, db, f.fx.A, "hr"),
        member_care: await addStaffReader(stack, db, f.fx.A, "member_care"),
      };

      const { gifts } = f;

      const besideANamedGift = await addPaidGift(
        db,
        f.fx.A,
        gifts.named.giver,
        { anonymous: true, amount: 98_765 },
      );

      await relinkTo(gifts.anonStaged, gifts.correctedToNamed.giver);

      const pairs: [string, FixtureGift, Giver][] = [
        ["anonPosted", gifts.anonPosted, gifts.anonPosted.giver],
        ["relinkedFrom", gifts.anonStaged, gifts.anonStaged.giver],
        ["relinkedTo", gifts.anonStaged, gifts.correctedToNamed.giver],
        ["correctedToAnon", gifts.correctedToAnon, gifts.correctedToAnon.giver],
        ["besideANamedGift", besideANamedGift, gifts.named.giver],
      ];

      for (const [name, gift, giver] of pairs) {
        anonymous.push({
          name,
          gift: await giftStrings(gift),
          giver: giverStrings(giver),
        });
      }

      const { rows } = await db.query(
        `SELECT c.relname AS relation, array_agg(a.attname::text ORDER BY a.attnum) AS columns
           FROM pg_catalog.pg_class AS c
           JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
          WHERE c.relnamespace = 'public'::regnamespace
            AND c.relkind IN ('r', 'p', 'v', 'm')
            AND a.attnum > 0
            AND NOT a.attisdropped
            AND has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT')
          GROUP BY c.relname`,
      );

      relations = relationRows.parse(rows);
      assert.isAbove(relations.length, 100);
    });

    afterAll(async () => {
      await db?.end();
    });

    describe("tables, views and their JSON", () => {
      const closed = without(
        PENDING_LOCK_COLUMNS,
        RECORD_COLUMNS_OF_POSTED_GIFTS,
      );

      it.each(STAFF_WITHOUT_THE_GIVER)(
        "outside the columns that will close, nothing %s staff may read holds an anonymous gift beside its giver, in one row or through a key only those two share",
        async (kind) => {
          const rows = await rowsReadBy(staff[kind], closed);

          expect(
            anonymous.map(({ name, gift, giver }) => ({
              name,
              seen: rows.some((row) => holds(row, gift)),
              known: rows.some((row) => holds(row, giver)),
              together: relationsOf(
                rows.filter((row) => holds(row, gift) && holds(row, giver)),
              ),
              shared: sharedTokens(rows, gift, giver),
            })),
          ).toEqual(
            anonymous.map(({ name }) => ({
              name,
              seen: true,
              known: true,
              together: [],
              shared: [],
            })),
          );
        },
      );

      it("the columns that will close are the ones that hold them, so the sweep above can see", async () => {
        const rows = await rowsReadBy(staff.mobilizer, () => true);

        for (const { name, gift, giver } of anonymous) {
          const together = relationsOf(
            rows.filter((row) => holds(row, gift) && holds(row, giver)),
          );

          expect(together.includes("audit_logs"), name).toBe(
            name === "relinkedFrom" || name === "relinkedTo",
          );
          expect(together.includes("donations"), name).toBe(
            name !== "relinkedFrom",
          );
          expect(
            together.filter(
              (relation) =>
                !PENDING_LOCK_COLUMNS.has(relation) &&
                !RECORD_COLUMNS_OF_POSTED_GIFTS.has(relation),
            ),
            name,
          ).toEqual([]);
        }
      });

      it("outside those columns finance staff read no payment processor id", async () => {
        const naming = async (readable: ReturnType<typeof without>) => {
          const rows = await rowsReadBy(staff.finance, readable);

          return relationsOf(
            rows.filter(({ text }) => PROCESSOR_ID.test(text)),
          );
        };

        await expect(naming(closed)).resolves.toEqual([]);
        await expect(naming(() => true)).resolves.toContain("donations");
      });
    });

    describe("a rehearsal of closing the columns, rolled back", () => {
      async function closeColumns() {
        for (const [table, pending] of PENDING_LOCK_COLUMNS) {
          const open = relations
            .find(({ relation }) => relation === table)
            ?.columns.filter((column) => !pending.includes(column));

          if (!open) {
            throw new Error(`${table} is not readable`);
          }

          await db.query(
            `REVOKE SELECT ON public.${table} FROM authenticated;
             GRANT SELECT (${open.join(", ")}) ON public.${table} TO authenticated;`,
          );
        }
      }

      async function asReader<T>(reader: StaffReader, read: () => Promise<T>) {
        const claims = Buffer.from(
          z.string().parse(reader.token.split(".")[1]),
          "base64url",
        ).toString();

        await db.query(
          `SELECT set_config('request.jwt.claims', $1, true),
                  set_config('request.headers', $2, true)`,
          [claims, JSON.stringify(reader.headers)],
        );
        await db.query("SET LOCAL ROLE authenticated");

        const value = await read();
        await db.query("RESET ROLE");

        return value;
      }

      async function answers(reader: StaffReader) {
        return await asReader(reader, async () => {
          const found = new Map<string, unknown>();

          for (const [name, call] of Object.entries(
            INVOKER_FUNCTIONS_ON_THESE_TABLES,
          )) {
            const { rows } = await db.query(
              `SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) AS answer FROM public.${call} AS t
                WHERE $1::uuid IS NOT NULL`,
              [reader.tenant],
            );

            found.set(name, answerRow.parse(rows[0]).answer);
          }

          for (const { relation, columns } of relations) {
            const open = columns.filter(
              (column) => !PENDING_LOCK_COLUMNS.get(relation)?.includes(column),
            );

            const { rows } = await db.query(
              `SELECT count(*)::text || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') AS answer
                 FROM (SELECT ${open.map((column) => `"${column}"`).join(", ")} FROM public."${relation}") AS t`,
            );

            found.set(relation, answerRow.parse(rows[0]).answer);
          }

          return found;
        });
      }

      it("lists every function that reads these tables with the caller's own rights", async () => {
        const { rows } = await db.query(
          `SELECT p.proname::text AS name
             FROM pg_catalog.pg_proc AS p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.prokind = 'f'
              AND NOT p.prosecdef
              AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
              AND p.prosrc ~ $1
            ORDER BY p.proname`,
          [`\\m(${[...PENDING_LOCK_COLUMNS.keys()].join("|")})\\M`],
        );

        expect(functionNames.parse(rows).map(({ name }) => name)).toEqual(
          Object.keys(INVOKER_FUNCTIONS_ON_THESE_TABLES),
        );
      });

      it("plans the readers that answer two questions for the arguments of each call, so a worker with many gifts stays quick", async () => {
        const { rows } = await db.query(
          `SELECT p.proname::text AS name
             FROM pg_catalog.pg_proc AS p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname = ANY ($1)
              AND 'plan_cache_mode=force_custom_plan' = ANY (p.proconfig)
            ORDER BY p.proname`,
          [["staff_donor_intake_gifts", "staff_worker_legacy_gifts"]],
        );

        expect(functionNames.parse(rows).map(({ name }) => name)).toEqual([
          "staff_donor_intake_gifts",
          "staff_worker_legacy_gifts",
        ]);
      });

      async function readColumn(
        reader: StaffReader,
        table: string,
        column: string,
      ) {
        await db.query("SAVEPOINT one_column");

        try {
          return await asReader(reader, () =>
            db.query(`SELECT ${column} FROM public.${table} LIMIT 1`),
          );
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT one_column");
        }
      }

      it.each(["mobilizer", "finance", "admin"] as const)(
        "changes no other answer for %s staff: those functions and every remaining column read the same",
        async (kind) => {
          await db.query("BEGIN");

          try {
            const before = await answers(staff[kind]);
            await closeColumns();
            const after = await answers(staff[kind]);

            expect(before.get("staff_home_counts")).not.toBeNull();
            expect(before.get("crm_donors_list")).not.toBeNull();
            expect(after).toEqual(before);

            for (const [table, columns] of PENDING_LOCK_COLUMNS) {
              for (const column of columns) {
                await expect(
                  readColumn(staff[kind], table, column),
                  `${table}.${column}`,
                ).rejects.toMatchObject({ code: "42501" });
              }
            }
          } finally {
            await db.query("ROLLBACK");
          }
        },
      );
    });
  },
);
