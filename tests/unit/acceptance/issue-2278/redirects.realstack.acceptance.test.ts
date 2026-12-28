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
const redirectRule = "donor_merge_redirects_kind_check";

describe.skipIf(!ADMIN_URL)("AL-2278 donor redirect kinds", () => {
  const { db, rollback } = migrated();

  async function donor(kind: string | null) {
    const id = randomUUID();
    await db.query(
      "insert into public.donors(tenant_id,id,party_id) values ($1,$2,$3)",
      [A, id, await party(db, kind)],
    );

    return id;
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

  async function race(
    run: (
      other: Client,
      source: string,
      target: string,
      replacement: string,
    ) => Promise<void>,
  ) {
    const other = new Client({ connectionString: ADMIN_URL });
    await other.connect();
    const source = await donor("person");
    const target = await donor("person");
    const replacement = await party(db, "org");
    const ids = [source, target];

    const parties = await db.query<{ party_id: string }>(
      "select party_id from donors where id=any($1)",
      [ids],
    );

    try {
      await other.query("begin; set local statement_timeout='8s'");
      await db.query("begin; set local statement_timeout='8s'");
      await run(other, source, target, replacement);
    } finally {
      await db.query("rollback");
      await other.query("rollback");
      await other.end();
      await db.query(
        "delete from donor_merge_redirects where merged_donor_id=any($1)",
        [ids],
      );
      await db.query("delete from donors where id=any($1)", [ids]);
      await db.query("delete from parties where id=any($1)", [
        [replacement, ...parties.rows.map((r) => r.party_id)],
      ]);
    }
  }

  it.each([
    ["source", true],
    ["target", true],
    ["source", false],
    ["target", false],
  ] as const)("serializes a move at the %s, redirect first %s", (end, first) =>
    race(async (other, source, target, replacement) => {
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
      race(async (other, source, target, replacement) => {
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

  it("locks both endpoints against non-key changes without deadlocking opposite redirects", () =>
    race(async (other, source, target) => {
      const waiter = await backendPid(other);
      const holder = await backendPid(db);
      await db.query("select id from donors where id=$1 for no key update", [
        target,
      ]);
      const pending = other.query(redirect, [A, source, target]);
      const blocked = await blockedOrSettled(db, pending, waiter, holder);
      await db.query(redirect, [A, target, source]);
      await db.query("commit");
      await expect(pending).resolves.toMatchObject({ rowCount: 1 });
      expect(blocked).toBe(true);
    }));
});
