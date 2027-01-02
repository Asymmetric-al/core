import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  DESTINATIONS,
  connectionClientFor,
  connectionServiceFor,
  letBooksConnect,
  signIn,
} from "../issue-1047/connection-harness";
import { dayIn, giftOn, noonOf, refunded } from "../issue-1091/refunds-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  launch,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "../issue-3702/books-files";
import { addFund } from "../issue-3702/chart-of-accounts-harness";
import { insertOutsideBooks, rowsOf } from "../issue-3702/native-books-harness";
import { save } from "../issue-3702/openings-harness";
import { sqlOf } from "../issue-3702/posted-gifts-harness";
import {
  CHANGE_MIGRATION,
  REASON,
  changed,
  companyIn,
  connected,
  givingWorld,
  reviewedChange,
  signedInAt,
  startedWorld,
} from "./change-harness";
import type { ChangeWorld } from "./change-harness";

const refused = (reason: string) => ({ outcome: "refused", reason });

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "AL-1051: what the database proves of a change of books",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await letBooksConnect(db, "yes");
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    });

    describe("the migration", () => {
      const catalog = async () =>
        readRows(
          (
            await db.query(
              `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body,
                      p.proowner::regrole::text AS owner, obj_description(p.oid) AS said,
                      ARRAY(SELECT a::text FROM unnest(p.proacl) AS a ORDER BY a::text COLLATE "C") AS acl
                 FROM pg_proc AS p
                WHERE p.pronamespace::regnamespace::text IN ('private', 'tenant_guard', 'public')
                  AND p.proname ~ 'native_|accounting|outside_|books|gift_change'
               UNION ALL
               SELECT c.conrelid::regclass || '.' || c.conname, pg_get_constraintdef(c.oid), NULL,
                      obj_description(c.conrelid, 'pg_class'), NULL
                 FROM pg_constraint AS c
                WHERE c.conrelid::regclass::text ~ '^private.(accounting_|gift_change)'
               UNION ALL
               SELECT a.attrelid::regclass || '.' || a.attname,
                      format_type(a.atttypid, a.atttypmod) || a.attnotnull, NULL,
                      col_description(a.attrelid, a.attnum), NULL
                 FROM pg_attribute AS a
                WHERE a.attnum > 0 AND NOT a.attisdropped
                  AND a.attrelid::regclass::text ~ '^private.(accounting_|gift_change)'
               UNION ALL
               SELECT t.tgrelid::regclass || '.' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text,
                      NULL, NULL, NULL
                 FROM pg_trigger AS t
                WHERE NOT t.tgisinternal
                  AND t.tgrelid::regclass::text ~ 'accounting_|gift_change|posted_gift'
                ORDER BY 1, 2`,
            )
          ).rows,
        );

      const files = filesFrom(CHANGE_MIGRATION);
      const up = files.map(sqlOf).join("\n");
      const down = undoing(files).map(sqlOf).join("\n");

      it("goes back and forward while no books were changed", async () => {
        await role(db, null);
        await db.query("SET LOCAL search_path = ''");
        const now = await catalog();
        await db.query(down);
        const before = JSON.stringify(await catalog());
        expect(before).toContain("begin_accounting_connection");
        expect(before).not.toMatch(
          /AL-1051|replaces_sequence bigint|books_line|gift_change_days/u,
        );
        await db.query(up);
        await expect(catalog()).resolves.toStrictEqual(now);
      });

      it("goes back over the first connection of an organization", async () => {
        const world = await startedWorld(db);
        await connected(world, companyIn(world, "xero", "Hope Mission"));
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(attempt(db, down)).resolves.toMatchObject({ ok: true });
      });

      it("refuses to go back once somebody changes the books, and when only signed in for it", async () => {
        const world = await startedWorld(db);
        await connected(world, companyIn(world, "xero", "Hope Mission"));
        const next = companyIn(world, "xero", "Hope 2027");
        await signedInAt(world, world.service, next, { replacesSequence: 1 });
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(attempt(db, down)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
        await changed(world, next);
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(attempt(db, down)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      });
    });

    const bookLines = async () => {
      const world = await startedWorld(db);
      await insertOutsideBooks(db, world, "xero");
      await role(db, null);

      return (sequence: number, given: Record<string, string | null> = {}) => {
        const line = {
          first_day: `2027-0${sequence}-01`,
          time_zone: "Pacific/Kiritimati",
          change_reason: REASON,
          moved: "0",
          ...given,
        };

        return attempt(
          db,
          `INSERT INTO ${DESTINATIONS}
             (tenant_id, legal_entity_id, sequence, kind, effective_from, replaces_sequence,
              replaces_effective_from, first_day, time_zone, change_reason)
           SELECT tenant_id, legal_entity_id, $2::bigint, 'quickbooks_online',
                  COALESCE($3::date, '2027-02-01')::timestamp
                    AT TIME ZONE COALESCE($4::text, 'UTC') + $6::interval,
                  sequence, effective_from, $3::date, $4::text, $5
             FROM ${DESTINATIONS} WHERE tenant_id = $1 AND sequence = $2::bigint - 1`,
          [
            world.tenant,
            sequence,
            line.first_day,
            line.time_zone,
            line.change_reason,
            line.moved,
          ],
        );
      };
    };

    it.each([
      ["no first day", { first_day: null }],
      ["no time zone", { time_zone: null }],
      ["no reason", { change_reason: null }],
      ["an empty reason", { change_reason: "" }],
    ])("keeps no later outside books with %s", async (_label, missing) => {
      const line = await bookLines();
      await expect(line(2, missing)).resolves.toMatchObject({
        ok: false,
        code: "23514",
      });
      await expect(line(2)).resolves.toMatchObject({ ok: true });
    });

    it.each([
      [
        "that start at another moment than their first day",
        { moved: "1 hour" },
      ],
      [
        "with the first day of the books before them",
        { first_day: "2027-02-01", time_zone: "America/New_York" },
      ],
      [
        "with an earlier first day than the books before them",
        { first_day: "2027-01-31", time_zone: "Pacific/Pago_Pago" },
      ],
    ])("commits no books %s", async (_label, wrong) => {
      const line = await bookLines();
      await expect(line(2)).resolves.toMatchObject({ ok: true });
      await expect(line(3, wrong)).resolves.toMatchObject({ ok: true });
      await expect(
        attempt(db, "SET CONSTRAINTS ALL IMMEDIATE"),
      ).resolves.toMatchObject({ ok: false, code: "23514" });
    });

    it("commits books of which each begins after the one before", async () => {
      const line = await bookLines();
      await line(2);
      await line(3);
      await expect(
        attempt(db, "SET CONSTRAINTS ALL IMMEDIATE"),
      ).resolves.toMatchObject({ ok: true });
    });

    describe("two at the same moment", () => {
      interface Sessions {
        world: Awaited<ReturnType<typeof givingWorld>>;
        s1: Client;
        s2: Client;
        pid: number;
      }

      const raced = async (run: (sessions: Sessions) => Promise<void>) => {
        const s1 = new Client({ connectionString: copy.url });
        const s2 = new Client({ connectionString: copy.url });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          const world = await givingWorld(db);
          await connected(world, companyIn(world, "xero", "Hope Mission"));
          await run({ world, s1, s2, pid: await pidOf(s2) });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
          await db.query("ROLLBACK");
          await db.query("BEGIN");
        }
      };

      const settled = async () => {
        await role(db, null);
        await db.query("COMMIT");
        await db.query("BEGIN");
      };

      const serviceIn = (
        session: Client,
        { intuit, xero }: ChangeWorld,
        signedIn: ChangeWorld["signedIn"],
      ) => connectionServiceFor(session, signedIn, intuit, xero);

      it("plans the change of the one who confirms first", async () => {
        await raced(async ({ world, s1, s2, pid }) => {
          const theirSignIn = await signIn(
            db,
            await staff(db, world, "finance"),
          );

          const mine = await reviewedChange(
            world,
            companyIn(world, "xero", "Hope 2027"),
          );

          const theirs = await reviewedChange(
            world,
            companyIn(world, "quickbooks_online", "Hope East"),
            {},
            world.serviceOf(theirSignIn),
          );

          await settled();
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await expect(
            serviceIn(s1, world, world.signedIn).confirmConnection(mine),
          ).resolves.toMatchObject({ outcome: "applied" });

          const second = serviceIn(s2, world, theirSignIn).confirmConnection(
            theirs,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(second).resolves.toEqual(refused("change_scheduled"));
          await s2.query("COMMIT");
          await expect(
            rowsOf(db, DESTINATIONS, [world.tenant]),
          ).resolves.toHaveLength(2);
        });
      });

      it("lets books in Asym be prepared only when the change is not there yet", async () => {
        await raced(async ({ world, s1, s2, pid }) => {
          const mine = await reviewedChange(
            world,
            companyIn(world, "xero", "Hope 2027"),
          );

          await settled();
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await expect(
            serviceIn(s1, world, world.signedIn).confirmConnection(mine),
          ).resolves.toMatchObject({ outcome: "applied" });
          const second = save(s2, world, []);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(second).resolves.toMatchObject({
            data: { outcome: "refused", reason: "books_change_scheduled" },
          });
          await s2.query("ROLLBACK");
        });
      });

      it("holds the time zone still, and no gift", async () => {
        await raced(async ({ world, s1, s2, pid }) => {
          const mine = await reviewedChange(
            world,
            companyIn(world, "xero", "Hope 2027"),
          );

          await settled();
          await s1.query("BEGIN");
          await expect(
            serviceIn(s1, world, world.signedIn).confirmConnection(mine),
          ).resolves.toMatchObject({ outcome: "applied" });
          await s2.query("BEGIN");
          await expect(
            giftOn(s2, world, new Date().toISOString().slice(0, 10)),
          ).resolves.toHaveProperty("gift");
          await role(s2, null);
          await s2.query("COMMIT");
          await s2.query("BEGIN");

          const zoned = s2.query(
            "UPDATE public.legal_entities SET tax_time_zone = 'Asia/Tokyo' WHERE id = $1",
            [world.entity],
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await zoned;
          await s2.query("COMMIT");
        });
      });
    });

    it("keeps one day for a refund of several Funds, that nobody reads or changes", async () => {
      const world = await givingWorld(db);
      const day = dayIn(-1, 20);

      const gift = await giftOn(db, world, day, [
        { amount: 700, fund: world.fund },
        { amount: 300, fund: await addFund(db, world) },
      ]);

      await refunded(db, world, gift, 1000, day);
      await role(db, null);

      const { rows } = await db.query(
        `SELECT entry_kind, happened_at,
                (SELECT count(*)::int FROM public.posted_gift_entries AS e
                  WHERE e.posted_gift_id = k.posted_gift_id) AS entries
           FROM private.gift_change_days AS k WHERE tenant_id = $1`,
        [world.tenant],
      );

      expect(rows).toEqual([
        {
          entry_kind: "refund_reversal",
          happened_at: new Date(noonOf(day)),
          entries: 2,
        },
      ]);

      for (const change of [
        "UPDATE private.gift_change_days SET happened_at = now()",
        "DELETE FROM private.gift_change_days",
        "TRUNCATE private.gift_change_days",
      ]) {
        await expect(attempt(db, change)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      }

      for (const reader of ["tenant_guard", "authenticated", "service_role"]) {
        await db.query(`SET LOCAL ROLE ${reader}`);
        await expect(
          attempt(db, "SELECT * FROM private.gift_change_days"),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await role(db, null);
      }
    });

    it("shows nothing of the owner rule outside a tenant that was entered", async () => {
      const world = await startedWorld(db);
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      await expect(
        attempt(
          db,
          "SELECT * FROM private.accounting_books_occurrences($1, $2)",
          [world.tenant, world.entity],
        ),
      ).resolves.toMatchObject({ ok: false, code: "42501" });

      const { error } = await connectionClientFor(db, world.signedIn).rpc(
        "read_accounting_book_changes",
        { p_tenant_id: world.tenant, p_legal_entity_id: null },
      );

      expect(error).toBeNull();
    });
  },
);
