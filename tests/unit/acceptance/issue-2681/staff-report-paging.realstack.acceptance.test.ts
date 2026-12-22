import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import { readRow, readText } from "./postgres-result";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { buildAdminCrmReport } from "../../../../packages/api/src/admin/crm/reports/service";
import { ApiHttpError } from "../../../../packages/api/src/shared/http-errors";
import { loadPostedEffectiveLinesForTenant } from "../../../../packages/api/src/shared/line-based-gifts";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const SERVER_MAX_ROWS = 1000;

const POSTED_READERS = new Set([
  "posted_gift_effective_lines_for_staff",
  "staff_posted_lines_page",
  "posted_gift_effective_lines_for_tenant",
]);

const TABLES = new Set(["donations", "contribution_adjustments", "funds"]);

const IDENT = /^[a-z_][a-z0-9_]*$/;

const GIFT_CURSOR =
  /^\(gift_date\.lt\.(\d{4}-\d{2}-\d{2}),and\(gift_date\.eq\.(\d{4}-\d{2}-\d{2}),posted_gift_id\.gt\.([0-9a-f-]{36})\)\)$/;

function ident(name: string) {
  if (!IDENT.test(name)) {
    throw new Error(`Unexpected identifier ${name}`);
  }

  return name;
}

const rpcArgs = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

function windowOf(searchParams: URLSearchParams) {
  const limit = Math.min(
    Number(searchParams.get("limit") ?? SERVER_MAX_ROWS),
    SERVER_MAX_ROWS,
  );

  const offset = Number(searchParams.get("offset") ?? "0");

  if (!Number.isInteger(limit) || !Number.isInteger(offset)) {
    throw new TypeError(`Unexpected window ${searchParams.toString()}`);
  }

  return `LIMIT ${limit} OFFSET ${offset}`;
}

function nullsOf(part: string, nulls: string | undefined) {
  if (nulls === undefined) {
    return "";
  }

  if (nulls === "nullslast") {
    return " NULLS LAST";
  }

  throw new Error(`Unexpected order ${part}`);
}

function orderOf(term: string) {
  return `ORDER BY ${term
    .split(",")
    .map((part) => {
      const [column = "", direction = "asc", nulls] = part.split(".");

      if (direction !== "asc" && direction !== "desc") {
        throw new Error(`Unexpected order ${part}`);
      }

      return `${ident(column)} ${direction}${nullsOf(part, nulls)}`;
    })
    .join(", ")}`;
}

function tableQuery(table: string, searchParams: URLSearchParams) {
  const values: unknown[] = [];
  const where: string[] = [];
  let columns = "*";
  let order = "";

  for (const [key, term] of searchParams) {
    if (key === "limit" || key === "offset") {
      continue;
    }

    if (key === "select") {
      columns = term.split(",").map(ident).join(", ");
    } else if (key === "order") {
      order = orderOf(term);
    } else if (term.startsWith("eq.")) {
      values.push(term.slice(3));
      where.push(`${ident(key)}::text = $${values.length}`);
    } else if (term.startsWith("neq.")) {
      values.push(term.slice(4));
      where.push(`${ident(key)}::text <> $${values.length}`);
    } else if (term.startsWith("in.(") && term.endsWith(")")) {
      values.push(term.slice(4, -1).split(","));
      where.push(`${ident(key)}::text = ANY($${values.length}::text[])`);
    } else {
      throw new Error(`Unexpected filter ${key}=${term}`);
    }
  }

  const filter = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  return {
    sql: `SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text AS body
            FROM (SELECT ${columns} FROM public.${ident(table)} ${filter} ${order} ${windowOf(searchParams)}) AS r`,
    values,
  };
}

function rpcQuery(
  name: string,
  args: z.infer<typeof rpcArgs>,
  searchParams: URLSearchParams,
) {
  const entries = Object.entries(args);
  const values: unknown[] = entries.map(([, value]) => value);

  const named = entries
    .map(([key], index) => `${ident(key)} => $${index + 1}`)
    .join(", ");

  const where: string[] = [];
  let order = "";

  for (const [key, term] of searchParams) {
    if (key === "limit" || key === "offset") {
      continue;
    }

    if (key === "order") {
      order = orderOf(term);
    } else if (key === "or") {
      const match = GIFT_CURSOR.exec(term);

      if (!match || match[1] !== match[2]) {
        throw new Error(`Unexpected gift cursor ${term}`);
      }

      values.push(match[1], match[3]);
      where.push(
        `(gift_date < $${values.length - 1}::date OR (gift_date = $${values.length - 1}::date AND posted_gift_id > $${values.length}::uuid))`,
      );
    } else {
      throw new Error(`Unexpected reader query ${key}=${term}`);
    }
  }

  const filter = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  return {
    sql: `SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text AS body
            FROM (SELECT * FROM public.${ident(name)}(${named}) AS t ${filter} ${order} ${windowOf(searchParams)}) AS r`,
    values,
  };
}

type Caller = { kind: "staff"; staff: Staff } | { kind: "service" };

type ReadEvent = { route: string; posted: number; tableReads: number };

async function asService(db: Client, sql: string, values: unknown[]) {
  await role(db, null);
  await db.query("SAVEPOINT fr03_service_read");

  try {
    await role(db, "service_role");
    const result = await db.query(sql, values);
    await role(db, null);
    await db.query("RELEASE SAVEPOINT fr03_service_read");

    return { ok: true as const, rows: result.rows };
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT fr03_service_read");
    throw error;
  }
}

function sessionOver(
  db: Client,
  who: Caller,
  onRead: ((event: ReadEvent) => Promise<void>) | null,
) {
  const reads = { posted: 0, rowsServed: 0, tables: new Map<string, number>() };
  let queue: Promise<unknown> = Promise.resolve();

  async function serve(input: RequestInfo | URL, init?: RequestInit) {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const route = pathname.slice("/rest/v1/".length);
    const name = route.startsWith("rpc/") ? route.slice(4) : null;

    let query: { sql: string; values: unknown[] };

    if (name !== null && POSTED_READERS.has(name)) {
      query = rpcQuery(
        name,
        await parsePostgrestJsonBody(init, rpcArgs),
        searchParams,
      );
    } else if (name === null && TABLES.has(route)) {
      query = tableQuery(route, searchParams);
    } else {
      throw new Error(`Unexpected request ${route}`);
    }

    const answer =
      who.kind === "staff"
        ? await asCaller(db, who.staff, query.sql, query.values)
        : await asService(db, query.sql, query.values);

    if (!answer.ok) {
      return Response.json(
        { code: answer.code, message: answer.message },
        { status: 400 },
      );
    }

    const body = readText(readRow(answer.rows[0]).body);

    if (name === null) {
      reads.tables.set(route, (reads.tables.get(route) ?? 0) + 1);
    } else {
      reads.posted += 1;
      reads.rowsServed += z.array(z.unknown()).parse(JSON.parse(body)).length;
    }

    await onRead?.({
      route,
      posted: reads.posted,
      tableReads: reads.tables.get(route) ?? 0,
    });

    return new Response(body, {
      headers: { "content-type": "application/json" },
    });
  }

  const handler: typeof fetch = (input, init) => {
    const next = queue.then(() => serve(input, init));
    queue = next.catch(() => null);

    return next;
  };

  return { client: createFakeSupabaseClient(handler), reads };
}

type Instant = { cents: number; gifts: number };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "FR-03 staff money report against the real posted ledger while gifts are posted and corrected between its page reads",
  { timeout: 480_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function postGifts(
      side: Side,
      donor: string,
      count: number,
      firstCents: number,
      dateSql: string,
      linesPerGift = 1,
    ) {
      await role(db, null);

      const posted = await db.query(
        `WITH gifts AS (
           INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
             amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
           SELECT $1,gen_random_uuid()::text,'manual',$2,$3,($5::bigint + n * 3) * $7::int,'usd',${dateSql},
             'issuer_tax_id_missing','issuer_tax_id_missing','human'
             FROM generate_series(0,$6::int - 1) AS n RETURNING id, amount
         ), lines AS (
           INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
           SELECT $1,id,$3,'usd',k,$4,amount / $7::int FROM gifts, generate_series(1,$7::int) AS k
           RETURNING posted_gift_id
         )
         SELECT id::text AS id FROM gifts`,
        [
          side.tenant,
          donor,
          side.entity,
          side.fund,
          firstCents,
          count,
          linesPerGift,
        ],
      );

      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return posted.rows.map((row) => readText(readRow(row).id));
    }

    async function refund(giftId: string, cents: number) {
      await role(db, null);

      const refunded = await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,
           legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
         SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,'refund_reversal',$2,
                gen_random_uuid()::text
           FROM public.posted_gift_lines AS l
          WHERE l.posted_gift_id = $1 AND NOT l.is_fee_cover
          ORDER BY l.line_number
          LIMIT 1`,
        [giftId, -Math.abs(cents)],
      );

      expect(refunded.rowCount).toBe(1);
    }

    async function giftAt(side: Side, end: "newest" | "oldest") {
      await role(db, null);
      const direction = end === "newest" ? "DESC" : "ASC";

      const found = await db.query(
        `SELECT id::text AS id FROM public.posted_gifts
          WHERE tenant_id = $1
          ORDER BY gift_date ${direction}, id ${direction}
          LIMIT 1`,
        [side.tenant],
      );

      return readText(readRow(found.rows[0]).id);
    }

    async function ledger(side: Side): Promise<Instant> {
      await role(db, null);

      const row = readRow(
        (
          await db.query(
            `SELECT (coalesce(posted.cents, 0) + coalesce(legacy.cents, 0))::text AS cents,
                    (coalesce(posted.gifts, 0) + coalesce(legacy.gifts, 0))::int AS gifts
               FROM (SELECT sum(effective_amount_cents) AS cents,
                            count(DISTINCT posted_gift_id) FILTER (WHERE effective_amount_cents > 0) AS gifts
                       FROM private.posted_gift_current_lines
                      WHERE tenant_id = $1) AS posted,
                    (SELECT sum(amount - refund_amount) AS cents,
                            count(*) FILTER (WHERE amount - refund_amount > 0) AS gifts
                       FROM public.donations
                      WHERE tenant_id = $1
                        AND intake_format = 'legacy_header'
                        AND status = 'completed') AS legacy`,
            [side.tenant],
          )
        ).rows[0],
      );

      return { cents: Number(readText(row.cents)), gifts: Number(row.gifts) };
    }

    async function world() {
      const { A, B } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const donorA = readText((await person(db, A, { donor: true })).donor);
      const donorB = readText((await person(db, B, { donor: true })).donor);
      await postGifts(A, donorA, 2100, 1000, "DATE '2026-01-01' + (n % 90)");
      await postGifts(B, donorB, 1200, 500_000, "DATE '2026-01-01' + (n % 45)");

      return { A, B, finance, donorA };
    }

    async function report(
      who: Staff,
      side: Side,
      onRead: ((event: ReadEvent) => Promise<void>) | null,
      maxDonations?: number,
    ) {
      const session = sessionOver(db, { kind: "staff", staff: who }, onRead);

      const answer = await buildAdminCrmReport({
        maxDonations,
        params: {
          filters: { dateFrom: null, dateTo: null, search: null },
          slice: "funds",
        },
        sessionClient: session.client,
        tenantId: side.tenant,
      });

      return { answer, reads: session.reads };
    }

    function afterPostedRead(
      schedule: Record<number, () => Promise<void>>,
    ): (event: ReadEvent) => Promise<void> {
      const done = new Set<number>();

      return async (event) => {
        const action = schedule[event.posted];

        if (
          event.route.startsWith("rpc/") &&
          action &&
          !done.has(event.posted)
        ) {
          done.add(event.posted);
          await action();
        }
      };
    }

    async function settledOutcome(
      run: () => Promise<Awaited<ReturnType<typeof report>>>,
    ) {
      try {
        const { answer } = await run();

        return {
          kind: "report" as const,
          instant: {
            cents: answer.totals.amountCents,
            gifts: answer.totals.giftCount,
          },
          complete: answer.completeness.complete,
        };
      } catch (error) {
        if (error instanceof ApiHttpError && error.status === 409) {
          return { kind: "changed" as const, message: error.message };
        }

        throw error;
      }
    }

    const HELD = "complete at a total and gift count the ledger held";
    const RETRY = "Giving changed while this report was read. Try again.";

    function verdictOf(
      outcome: Awaited<ReturnType<typeof settledOutcome>>,
      history: Instant[],
    ) {
      if (outcome.kind === "changed") {
        return outcome.message;
      }

      const held = history.some(
        (instant) =>
          instant.cents === outcome.instant.cents &&
          instant.gifts === outcome.instant.gifts,
      );

      return outcome.complete && held
        ? HELD
        : `complete ${String(outcome.complete)} at ${outcome.instant.cents} cents and ${outcome.instant.gifts} gifts; the ledger held ${JSON.stringify(history)}`;
    }

    function expectAnInstantOrARetry(
      outcome: Awaited<ReturnType<typeof settledOutcome>>,
      history: Instant[],
    ) {
      expect(
        [HELD, RETRY],
        "a report that says complete holds a total and a gift count the organization's ledger held at one instant, or it asks staff to try again",
      ).toContain(verdictOf(outcome, history));
    }

    it("counts every posted line once at the ledger's own total when a gift is posted after the first page", () =>
      inTx(db, async () => {
        const { A, B, finance, donorA } = await world();
        const otherBefore = await ledger(B);

        const { answer, reads } = await report(
          finance,
          A,
          afterPostedRead({
            1: async () => {
              await postGifts(A, donorA, 1, 777_777, "DATE '2026-06-30'");
            },
          }),
        );

        const own = await ledger(A);

        expect(own.gifts, "the posting landed in the ledger").toBe(2101);
        expect(reads.posted).toBeGreaterThanOrEqual(3);
        expect(
          {
            amountCents: answer.totals.amountCents,
            complete: answer.completeness.complete,
            giftCount: answer.totals.giftCount,
          },
          "a complete report equals SELECT sum(effective_amount_cents) for the organization after the posting",
        ).toEqual({
          amountCents: own.cents,
          complete: true,
          giftCount: own.gifts,
        });
        await expect(
          ledger(B),
          "the other organization is untouched",
        ).resolves.toEqual(otherBefore);
      }));

    it("counts the corrected amount, not the one first read, when a refund corrects a gift already read", () =>
      inTx(db, async () => {
        const { A, finance } = await world();
        const before = await ledger(A);
        const newest = await giftAt(A, "newest");

        const { answer } = await report(
          finance,
          A,
          afterPostedRead({ 1: () => refund(newest, 300) }),
        );

        const own = await ledger(A);

        expect(own.cents, "the refund landed in the ledger").toBe(
          before.cents - 300,
        );
        expect(
          {
            amountCents: answer.totals.amountCents,
            complete: answer.completeness.complete,
            giftCount: answer.totals.giftCount,
          },
          "a complete report equals SELECT sum(effective_amount_cents) for the organization after the refund",
        ).toEqual({
          amountCents: own.cents,
          complete: true,
          giftCount: own.gifts,
        });
      }));

    it("never says complete at a total the ledger never held when four writes are timed across the two passes (a gift posted and fully refunded among refunds)", () =>
      inTx(db, async () => {
        const { A, finance, donorA } = await world();
        const history = [await ledger(A)];
        const newest = await giftAt(A, "newest");
        const oldest = await giftAt(A, "oldest");
        let late = "";

        const outcome = await settledOutcome(() =>
          report(
            finance,
            A,
            afterPostedRead({
              2: async () => {
                [late = ""] = await postGifts(
                  A,
                  donorA,
                  1,
                  777_777,
                  "DATE '2026-02-01'",
                );
                history.push(await ledger(A));
                await refund(oldest, 300);
                history.push(await ledger(A));
              },
              4: async () => {
                await refund(newest, 300);
                history.push(await ledger(A));
                await refund(late, 777_777);
                history.push(await ledger(A));
              },
            }),
          ),
        );

        expect(history, "all four writes landed").toHaveLength(5);
        expectAnInstantOrARetry(outcome, history);
      }));

    it("never says complete at a total the ledger never held when a legacy gift is refunded after its read and a posted gift is refunded before its read", () =>
      inTx(db, async () => {
        const { A, finance, donorA } = await world();
        await role(db, null);

        const legacy = await db.query(
          `INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, refund_amount, currency, status, intake_format, gift_date)
           SELECT $1, $2, $3, 50000 + n, 0, 'usd', 'completed', 'legacy_header', DATE '2025-06-01' + n
             FROM generate_series(0, 2) AS n
           RETURNING id::text AS id`,
          [A.tenant, donorA, A.fund],
        );

        const [refundedLegacy = ""] = legacy.rows.map((row) =>
          readText(readRow(row).id),
        );

        const oldest = await giftAt(A, "oldest");
        const history = [await ledger(A)];
        let fired = false;

        const outcome = await settledOutcome(() =>
          report(finance, A, async (event) => {
            if (fired || event.route !== "donations" || event.tableReads < 2) {
              return;
            }

            fired = true;
            await role(db, null);

            const updated = await db.query(
              `UPDATE public.donations
                  SET refund_amount = 400, refunded_at = now(), updated_at = now()
                WHERE tenant_id = $1 AND id = $2`,
              [A.tenant, refundedLegacy],
            );

            expect(updated.rowCount).toBe(1);
            history.push(await ledger(A));
            await refund(oldest, 300);
            history.push(await ledger(A));
          }),
        );

        expect(fired, "the legacy refund landed during the read").toBe(true);
        expect(history.map((instant) => instant.cents)).toEqual([
          history[0]?.cents,
          (history[0]?.cents ?? 0) - 400,
          (history[0]?.cents ?? 0) - 700,
        ]);
        expectAnInstantOrARetry(outcome, history);
      }));

    it("compares amounts between passes: two refunds during the second pass, one behind its cursor and one ahead, give a total the ledger held", () =>
      inTx(db, async () => {
        const { A, finance } = await world();
        const history = [await ledger(A)];
        const newest = await giftAt(A, "newest");
        const oldest = await giftAt(A, "oldest");

        const outcome = await settledOutcome(() =>
          report(
            finance,
            A,
            afterPostedRead({
              4: async () => {
                await refund(newest, 300);
                history.push(await ledger(A));
                await refund(oldest, 700);
                history.push(await ledger(A));
              },
            }),
          ),
        );

        expect(outcome.kind).toBe("report");
        expectAnInstantOrARetry(outcome, history);
      }));

    it("keeps every line of three-line gifts that straddle every page end of the gift-paged reader", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const donorA = readText((await person(db, A, { donor: true })).donor);
        await postGifts(A, donorA, 700, 300, "DATE '2026-05-05'", 3);
        const session = sessionOver(db, { kind: "service" }, null);

        const rows = await loadPostedEffectiveLinesForTenant(session.client, {
          tenantId: A.tenant,
        });

        const linesPerGift = new Map<string, number>();

        for (const row of rows) {
          linesPerGift.set(
            row.posted_gift_id,
            (linesPerGift.get(row.posted_gift_id) ?? 0) + 1,
          );
        }

        expect(session.reads.posted, "the read crossed page ends").toBe(3);
        expect({
          gifts: linesPerGift.size,
          lines: rows.length,
          notThree: [...linesPerGift.values()].filter((count) => count !== 3)
            .length,
        }).toEqual({ gifts: 700, lines: 2100, notThree: 0 });
      }));

    it("bounds the posted read by the gift limit when the newest gifts net to nothing, and says the result was cut", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donorA = readText((await person(db, A, { donor: true })).donor);
        await postGifts(A, donorA, 100, 1000, "DATE '2026-01-01' + (n % 30)");

        const voided = await postGifts(
          A,
          donorA,
          5000,
          1000,
          "DATE '2026-06-01'",
        );

        await role(db, null);
        await db.query(
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,
             legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
           SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,'refund_reversal',-l.amount,
                  gen_random_uuid()::text
             FROM public.posted_gift_lines AS l
            WHERE l.posted_gift_id = ANY($1::uuid[])`,
          [voided],
        );

        const { answer, reads } = await report(finance, A, null, 5);

        expect(
          { posted: reads.posted, rowsServed: reads.rowsServed },
          "each of the two agreeing passes reads one page, whatever the organization's history",
        ).toEqual({ posted: 2, rowsServed: 2 * SERVER_MAX_ROWS });
        expect(answer.completeness).toMatchObject({
          complete: false,
          donationLimit: 5,
        });
      }));
  },
);
