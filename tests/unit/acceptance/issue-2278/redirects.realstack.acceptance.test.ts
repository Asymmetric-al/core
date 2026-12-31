import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB, backendPid } from "../issue-2678/harness";
import { A, denied, migrated, party } from "../issue-570/harness";
import { blockedOrSettled } from "../shared/postgres";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const redirect =
  "insert into public.donor_merge_redirects(tenant_id,merged_donor_id,surviving_donor_id) values ($1,$2,$3)";

const move = "update public.donors set party_id=$2 where id=$1";
const survivorRule = "donor_merge_redirects_survivor_check";
const point = "update parties set merged_into_party_id=$2 where id=$1";
const redirectRule = "donor_merge_redirects_kind_check";

describe.skipIf(!ADMIN_URL)("AL-2278 donor redirect kinds", () => {
  const { db, rollback } = migrated();

  async function donorOnParty(partyId: string) {
    const id = randomUUID();
    await db.query(
      "insert into public.donors(tenant_id,id,party_id) values ($1,$2,$3)",
      [A, id, partyId],
    );

    return id;
  }

  async function donor(kind: string | null) {
    return await donorOnParty(await party(db, kind));
  }

  it.each([
    ["person", null],
    [null, "person"],
    [null, null],
    ["person", "org"],
    ["org", "person"],
  ])("rejects direct redirects from %s to %s", (from, to) =>
    rollback(async () => {
      expect.assertions(1);
      await denied(
        db,
        "23514",
        redirect,
        [A, await donor(from), await donor(to)],
        redirectRule,
      );
    }),
  );

  it.each(["person", "org"])(
    "checks either endpoint on redirect edits and donor moves for %s",
    (kind) =>
      rollback(async () => {
        const source = await donor(kind);
        const target = await donor(kind);
        await db.query(redirect, [A, source, target]);

        for (const incompatible of [
          kind === "person" ? "org" : "person",
          null,
        ]) {
          const other = await donor(incompatible);
          const replacement = await party(db, incompatible);

          for (const column of ["merged_donor_id", "surviving_donor_id"]) {
            await denied(
              db,
              "23514",
              `update public.donor_merge_redirects set ${column}=$2 where merged_donor_id=$1`,
              [source, other],
              redirectRule,
            );
          }

          for (const id of [source, target]) {
            await denied(db, "23514", move, [id, replacement], redirectRule);
          }
        }

        for (const id of [source, target]) {
          expect(
            (await db.query(move, [id, await party(db, kind)])).rowCount,
          ).toBe(1);
        }
      }),
  );

  it("rejects moving both ends to unknown kinds in one statement", () =>
    rollback(async () => {
      expect.assertions(1);
      const source = await donor("person");
      const target = await donor("person");
      await db.query(redirect, [A, source, target]);
      await denied(
        db,
        "23514",
        "update donors set party_id=case when id=$1 then $3::uuid else $4::uuid end where id in ($1,$2)",
        [source, target, await party(db), await party(db)],
        redirectRule,
      );
    }));

  it("rejects a redirect circle but resolves a chain to the last donor", () =>
    rollback(async () => {
      const a = await donor("person");
      const b = await donor("person");
      const c = await donor("person");
      await db.query(redirect, [A, a, b]);
      await denied(db, "23514", redirect, [A, b, a], survivorRule);
      await db.query(redirect, [A, b, c]);
      await denied(db, "23514", redirect, [A, c, a], survivorRule);
      await denied(
        db,
        "23514",
        "update donor_merge_redirects set surviving_donor_id=$2 where merged_donor_id=$1",
        [b, a],
        survivorRule,
      );
      expect(
        (
          await db.query(
            "select private.crm_surviving_donor($1,$2) as survivor",
            [A, a],
          )
        ).rows,
      ).toEqual([{ survivor: c }]);
    }));

  async function race(
    run: (fixture: {
      other: Client;
      source: string;
      target: string;
      replacement: string;
      spare: string;
      parties: [string, string, string];
    }) => Promise<void>,
  ) {
    const other = new Client({ connectionString: ADMIN_URL });
    await other.connect();

    const parties: [string, string, string] = [
      await party(db, "person"),
      await party(db, "person"),
      await party(db, "person"),
    ];

    const source = await donorOnParty(parties[0]);
    const target = await donorOnParty(parties[1]);
    const spare = await donorOnParty(parties[2]);
    const replacement = await party(db, "org");
    const ids = [source, target, spare];

    try {
      await other.query("begin; set local statement_timeout='8s'");
      await db.query("begin; set local statement_timeout='8s'");
      await run({
        other,
        source,
        target,
        replacement,
        spare,
        parties,
      });
    } finally {
      await db.query("rollback");
      await other.query("rollback");
      await other.end();
      await db.query(
        "delete from donor_merge_redirects where merged_donor_id=any($1)",
        [ids],
      );

      const removed = await db.query<{ party_id: string }>(
        "delete from donors where id=any($1) returning party_id",
        [ids],
      );

      await db.query("delete from parties where id=any($1)", [
        [replacement, ...parties, ...removed.rows.map((r) => r.party_id)],
      ]);
    }
  }

  it.each([
    ["source", true],
    ["target", true],
    ["source", false],
    ["target", false],
  ] as const)("serializes a move at the %s, redirect first %s", (end, first) =>
    race(async ({ other, source, target, replacement }) => {
      const write = (c: Client) => c.query(redirect, [A, source, target]);

      const change = (c: Client) =>
        c.query(move, [end === "source" ? source : target, replacement]);

      const waiter = await backendPid(other);
      const holder = await backendPid(db);
      await (first ? write : change)(db);
      const pending = (first ? change : write)(other);
      const blocked = await blockedOrSettled(db, pending, waiter, holder);
      await db.query("commit");
      await expect(pending).rejects.toMatchObject({
        code: "23514",
        constraint: redirectRule,
      });
      expect(blocked).toBe(true);
    }),
  );

  it.each(["repeatable read", "serializable"])(
    "refuses a change of kind when %s hides a newly committed redirect",
    (level) =>
      race(async ({ other, source, target, replacement }) => {
        await other.query(`set transaction isolation level ${level}`);
        await other.query("select pg_current_snapshot()");
        await db.query(redirect, [A, source, target]);
        await db.query("commit");
        await expect(
          other.query(move, [target, await party(other, "person")]),
        ).resolves.toMatchObject({ rowCount: 1 });
        await expect(
          other.query(move, [source, replacement]),
        ).rejects.toMatchObject({
          code: "25001",
        });
      }),
  );

  it.each(["repeatable read", "serializable"])(
    "refuses a redirect under %s",
    (level) =>
      race(async ({ other, source, target }) => {
        await other.query(`set transaction isolation level ${level}`);
        await other.query("select pg_current_snapshot()");
        await expect(
          other.query(redirect, [A, source, target]),
        ).rejects.toMatchObject({ code: "25001" });
      }),
  );

  it("locks a high-to-low redirect in ID order before foreign keys while both donors move", () =>
    race(async ({ other, source, target }) => {
      const [low, high] = [source, target].sort();
      const waiter = await backendPid(other);
      const holder = await backendPid(db);
      const lock = "select id from donors where id=$1 for update nowait";
      await db.query(lock, [low]);
      await db.query(move, [low, await party(db, "person")]);
      const pending = other.query(redirect, [A, high, low]);
      await expect(blockedOrSettled(db, pending, waiter, holder)).resolves.toBe(
        true,
      );
      await db.query(lock, [high]);
      await db.query(move, [high, await party(db, "person")]);
      await db.query("commit");
      await expect(pending).resolves.toMatchObject({ rowCount: 1 });
    }));

  it("stores only the first of two opposite redirects", () =>
    race(async ({ other, source, target }) => {
      const waiter = await backendPid(other);
      const holder = await backendPid(db);
      await db.query(redirect, [A, source, target]);
      const pending = other.query(redirect, [A, target, source]);
      const blocked = await blockedOrSettled(db, pending, waiter, holder);
      await db.query("commit");
      await expect(pending).rejects.toMatchObject({
        code: "23514",
        constraint: survivorRule,
      });
      expect(blocked).toBe(true);
    }));

  it("stores only the first of two opposite party pointers", () =>
    race(async ({ other, parties: [a, b] }) => {
      const waiter = await backendPid(other);
      const holder = await backendPid(db);
      await db.query(point, [a, b]);
      const pending = other.query(point, [b, a]);
      const blocked = await blockedOrSettled(db, pending, waiter, holder);
      await db.query("commit");
      await expect(pending).rejects.toMatchObject({
        code: "23514",
        constraint: "parties_merge_survivor_check",
      });
      expect(blocked).toBe(true);
      expect(
        (
          await db.query(
            "select id from parties where id in ($1,$2) and merged_into_party_id is not null",
            [a, b],
          )
        ).rows,
      ).toEqual([{ id: a }]);
    }));

  it.each(["party", "donor"])(
    "serializes two merges that each update the same %s survivor",
    (kind) =>
      race(async ({ other, source, target, spare, parties }) => {
        const [a, b, c] =
          kind === "party" ? parties : ([source, spare, target] as const);

        const merge = (client: Client, id: string) =>
          kind === "party"
            ? client.query(point, [id, c])
            : client.query(redirect, [A, id, c]);

        const update =
          kind === "party"
            ? "update parties set tags=array['kept'] where id=$1"
            : "update donors set status=status where id=$1";

        const waiter = await backendPid(other);
        const holder = await backendPid(db);
        await merge(db, a);
        const pending = merge(other, b);
        await expect(
          blockedOrSettled(db, pending, waiter, holder),
        ).resolves.toBe(true);
        await expect(db.query(update, [c])).resolves.toMatchObject({
          rowCount: 1,
        });
        await db.query("commit");
        await expect(pending).resolves.toMatchObject({ rowCount: 1 });
        await expect(other.query(update, [c])).resolves.toMatchObject({
          rowCount: 1,
        });
        await other.query("commit");
      }),
  );
});
