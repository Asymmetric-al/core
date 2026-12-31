import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";

import { createAnonymousGiverFixture } from "./anonymous-giver-fixture";
import type {
  AnonymousGiverFixture,
  StaffKind,
  StaffReader,
} from "./anonymous-giver-fixture";
import { adminDatabase, dataApiClient, describeLive } from "./live-stack";
import {
  GUARD_TEST_REVOKES,
  asCaller,
  enterAs,
  insertLines,
  role,
} from "../../unit/acceptance/issue-2681/wp8a-rest1-harness";

import type pg from "pg";

const SORTS = [
  "gift_date",
  "amount",
  "created_at",
  "status",
  "payment_method",
  "source",
] as const;

type Sort = (typeof SORTS)[number];

const PAGE = 2;

const pageRow = z.looseObject({
  id: z.string(),
  amount: z.number(),
  gift_date: z.string(),
  created_at: z.string().nullable(),
  status: z.string().nullable(),
  payment_method: z.string().nullable(),
  source: z.string().nullable(),
  donor_id: z.string().nullable(),
  is_anonymous: z.boolean(),
  giver_withheld: z.boolean(),
});

type PageRow = z.infer<typeof pageRow>;

const callCount = z.object({ calls: z.coerce.number() });

const READERS: StaffKind[] = ["mobilizer", "finance", "admin"];

type ContributionListArgs = {
  p_anonymous_only?: boolean;
  p_receipt_statuses?: string[];
  p_sort?: Sort;
  p_descending?: boolean;
  p_limit?: number;
  p_after_id?: string;
  p_after_value?: string;
};

const FILTERS = {
  "every gift": {},
  "Anonymous only": { p_anonymous_only: true },
} as const satisfies Record<string, ContributionListArgs>;

type FilterName = keyof typeof FILTERS;

const FILTER_NAMES: readonly FilterName[] = ["every gift", "Anonymous only"];

function sortValue(row: PageRow, sort: Sort) {
  switch (sort) {
    case "amount": {
      return row.amount;
    }

    case "created_at": {
      return row.created_at;
    }

    case "status": {
      return row.status;
    }

    case "payment_method": {
      return row.payment_method;
    }

    case "source": {
      return row.source;
    }

    case "gift_date": {
      return row.gift_date;
    }

    default: {
      return row.gift_date;
    }
  }
}

describeLive(
  "FR-101 follow-up: the Contributions reader picks one page before it reads anonymity, and its pages keep the list's order, filters and masking",
  (stack) => {
    let db: pg.Client;
    let f: AnonymousGiverFixture;

    beforeAll(async () => {
      db = await adminDatabase(stack);
      f = await createAnonymousGiverFixture(stack, db);

      await db.query("BEGIN");

      try {
        const anonCardId = randomUUID();
        const namedAchId = randomUUID();

        await enterAs(db, "tenant_guard", f.fx.A.tenant);
        await db.query(
          `INSERT INTO public.donations
             (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
              amount, currency, payment_method, is_anonymous)
           VALUES
             ($1, $3, $4, $5, $6, false, 1500, 'usd', 'card', true),
             ($2, $3, $4, $5, $6, false, 2500, 'usd', 'ach', false)`,
          [
            anonCardId,
            namedAchId,
            f.fx.A.tenant,
            f.fx.A.entity,
            f.fx.A.binding,
            f.fx.A.account,
          ],
        );
        await insertLines(db, f.fx.A, anonCardId, [{ amount: 1500 }]);
        await insertLines(db, f.fx.A, namedAchId, [{ amount: 2500 }]);
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query(
          `UPDATE public.donations
              SET status = 'failed'
            WHERE id = ANY($1::uuid[])`,
          [[anonCardId, namedAchId]],
        );

        await db.query(
          `UPDATE public.donations
              SET created_at = NULL
            WHERE id = ANY($1::uuid[])`,
          [
            [
              f.gifts.anonStaged.donationId,
              f.gifts.declined.donationId,
              f.gifts.declinedAnon.donationId,
            ],
          ],
        );
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    });

    afterAll(async () => {
      await db?.end();
    });

    const clientOf = (reader: StaffReader) =>
      dataApiClient(stack, reader.token, reader.headers);

    async function read(reader: StaffReader, args: ContributionListArgs) {
      const answer = await clientOf(reader)
        .rpc("staff_contribution_list", args)
        .select("*");

      expect(answer.error, `${reader.kind} ${JSON.stringify(args)}`).toBeNull();

      return z.array(pageRow).parse(answer.data);
    }

    async function readInPostgrestOrder(
      reader: StaffReader,
      args: ContributionListArgs,
      sort: Sort,
      descending: boolean,
    ) {
      const answer = await clientOf(reader)
        .rpc("staff_contribution_list", args)
        .select("*")
        .order(sort, { ascending: !descending, nullsFirst: false })
        .order("id", { ascending: !descending });

      expect(answer.error).toBeNull();

      return z.array(pageRow).parse(answer.data);
    }

    async function walk(
      reader: StaffReader,
      args: ContributionListArgs,
      sort: Sort,
    ) {
      const walked: PageRow[] = [];
      let after: PageRow | undefined;

      for (let pages = 0; pages < 50; pages += 1) {
        const cursor =
          after === undefined
            ? {}
            : {
                p_after_id: after.id,
                p_after_value:
                  sortValue(after, sort) === null
                    ? undefined
                    : String(sortValue(after, sort)),
              };

        const page = await read(reader, { ...args, ...cursor, p_limit: PAGE });

        expect(page.length).toBeLessThanOrEqual(PAGE);
        walked.push(...page);
        after = page.at(-1);

        if (page.length < PAGE) {
          return walked;
        }
      }

      throw new Error("the walk did not end");
    }

    test.each(
      READERS.flatMap((kind) =>
        FILTER_NAMES.flatMap((filter) =>
          SORTS.flatMap((sort) =>
            [true, false].map((descending) => ({
              kind,
              filter,
              sort,
              descending,
            })),
          ),
        ),
      ),
    )(
      "$kind, $filter, by $sort (descending: $descending): the pages, walked by their cursor, are the whole list in the order PostgREST gives it, empty values last and ties by id",
      async ({ kind, filter, sort, descending }) => {
        const reader = f.readers[kind];

        const args: ContributionListArgs = {
          ...FILTERS[filter],
          p_sort: sort,
          p_descending: descending,
        };

        const whole = await read(reader, args);

        const ordered = await readInPostgrestOrder(
          reader,
          args,
          sort,
          descending,
        );

        expect(whole.length).toBeGreaterThan(PAGE);
        expect(whole.map((row) => row.id)).toEqual(
          ordered.map((row) => row.id),
        );

        const walked = await walk(reader, args, sort);

        expect(walked).toEqual(whole);

        const firstEmpty = whole.findIndex(
          (row) => sortValue(row, sort) === null,
        );

        const expectsMixedEmpty =
          sort === "created_at" || sort === "payment_method";

        expect(
          !expectsMixedEmpty || (firstEmpty > 0 && firstEmpty < whole.length),
        ).toBe(true);

        const trailing = firstEmpty === -1 ? [] : whole.slice(firstEmpty);

        expect(trailing.every((row) => sortValue(row, sort) === null)).toBe(
          true,
        );

        const tiedPairs = whole.flatMap((row, index) => {
          const next = whole[index + 1];

          return next !== undefined &&
            sortValue(next, sort) === sortValue(row, sort)
            ? [{ row, next }]
            : [];
        });

        expect(
          tiedPairs.every(({ row, next }) =>
            descending ? row.id > next.id : row.id < next.id,
          ),
        ).toBe(true);
      },
    );

    test.each(READERS)(
      "%s: an Anonymous only page holds anonymous gifts only, and staff without finance get no giver on any page",
      async (kind) => {
        const reader = f.readers[kind];

        const walked = await walk(
          reader,
          { p_anonymous_only: true, p_sort: "gift_date", p_descending: true },
          "gift_date",
        );

        expect(walked.length).toBeGreaterThan(PAGE);

        for (const row of walked) {
          expect(row.is_anonymous).toBe(true);
          expect(row.giver_withheld).toBe(kind === "mobilizer");
          expect(kind !== "mobilizer" || row.donor_id === null).toBe(true);
        }
      },
    );

    async function anonymityReads(
      reader: StaffReader,
      sql: string,
      params: unknown[] = [],
    ) {
      await db.query("BEGIN");

      try {
        await db.query("SET LOCAL track_functions = 'all'");

        const count = async () =>
          callCount.parse(
            (
              await db.query(
                "SELECT COALESCE(sum(calls), 0) AS calls FROM pg_catalog.pg_stat_xact_user_functions WHERE schemaname = 'private' AND funcname = 'contribution_is_anonymous'",
              )
            ).rows[0],
          ).calls;

        const before = await count();
        const answer = await asCaller(db, reader, sql, params);
        const after = await count();

        expect(answer.ok, answer.message).toBe(true);

        return { rows: answer.rows.length, reads: after - before };
      } finally {
        await db.query("ROLLBACK");
      }
    }

    test.each(READERS)(
      "%s: a sorted page, a page after a cursor and a transaction search read anonymity for the page's gifts only, never for the organization's history",
      async (kind) => {
        const reader = f.readers[kind];

        const whole = await read(reader, {
          p_sort: "gift_date",
          p_descending: true,
        });

        expect(whole.length).toBeGreaterThan(PAGE * 2);

        for (const sort of SORTS) {
          const page = await anonymityReads(
            reader,
            "SELECT id FROM public.staff_contribution_list(p_sort => $1, p_descending => true, p_limit => $2)",
            [sort, PAGE],
          );

          expect(page, sort).toEqual({ rows: PAGE, reads: PAGE });
        }

        const cursor = whole[PAGE];

        if (cursor === undefined) {
          throw new Error("no cursor row");
        }

        await expect(
          anonymityReads(
            reader,
            "SELECT id FROM public.staff_contribution_list(p_sort => 'gift_date', p_descending => true, p_after_value => $1, p_after_id => $2, p_limit => $3)",
            [cursor.gift_date, cursor.id, PAGE],
          ),
        ).resolves.toEqual({ rows: PAGE, reads: PAGE });

        await expect(
          anonymityReads(
            reader,
            "SELECT id FROM public.staff_contribution_list(p_search_pattern => $1, p_limit => $2)",
            [String.raw`%pi\_fr101nomatch%`, PAGE],
          ),
        ).resolves.toEqual({ rows: 0, reads: 0 });

        const named = f.gifts.named.giver.donorId;

        const byDonor = await anonymityReads(
          reader,
          "SELECT id FROM public.staff_contribution_list(p_search_pattern => $1, p_search_donor_ids => $2::uuid[], p_limit => $3)",
          [String.raw`%fr101nomatch%`, [named], PAGE],
        );

        expect(byDonor.rows).toBe(1);
        expect(byDonor.reads).toBeLessThanOrEqual(2);
      },
    );

    test.each(READERS)(
      "%s: a receipt status filter returns the gifts whose current receipt status it names, read through a helper that keeps the default plan cache inside the reader's forced custom planning",
      async (kind) => {
        const reader = f.readers[kind];

        const reference = z
          .array(z.object({ id: z.string(), receipt_status: z.string() }))
          .parse(
            (
              await db.query(
                `SELECT d.id::text AS id,
                        (SELECT CASE WHEN rs.state IS NULL AND rs.reason IS NOT NULL
                                     THEN 'unavailable' ELSE rs.receipt_status END
                           FROM private.staff_receipt_delivery_state(d.tenant_id, d.id) AS rs) AS receipt_status
                   FROM public.donations AS d
                  WHERE d.tenant_id = $1
                    AND (d.intake_format = 'legacy_header'
                         OR d.status IN ('processing', 'completed', 'failed', 'refunded'))`,
                [reader.tenant],
              )
            ).rows,
          );

        const statuses = [
          ...new Set(reference.map((row) => row.receipt_status)),
        ].toSorted();

        expect(statuses.length).toBeGreaterThan(0);

        for (const status of statuses) {
          const rows = await read(reader, {
            p_receipt_statuses: [status],
            p_sort: "gift_date",
            p_descending: true,
          });

          expect(rows.map((row) => row.id).toSorted(), status).toEqual(
            reference
              .filter((row) => row.receipt_status === status)
              .map((row) => row.id)
              .toSorted(),
          );
        }

        const settings = z
          .object({
            reader: z.string(),
            reader_config: z.array(z.string()),
            helper_config: z.array(z.string()),
          })
          .parse(
            (
              await db.query(
                `SELECT pg_catalog.pg_get_functiondef(r.oid) AS reader,
                        r.proconfig AS reader_config,
                        h.proconfig AS helper_config
                   FROM pg_catalog.pg_proc AS r,
                        pg_catalog.pg_proc AS h
                  WHERE r.oid = 'public.staff_contribution_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer)'::regprocedure
                    AND h.oid = 'private.contribution_receipt_status(uuid, uuid)'::regprocedure`,
              )
            ).rows[0],
          );

        expect(settings.reader_config).toContain(
          "plan_cache_mode=force_custom_plan",
        );
        expect(settings.helper_config).toContain("plan_cache_mode=auto");
        expect(settings.reader).toContain(
          "private.contribution_receipt_status(d.tenant_id, d.id)",
        );
        expect(settings.reader).not.toContain(
          "private.staff_receipt_delivery_state",
        );
      },
    );
  },
);
