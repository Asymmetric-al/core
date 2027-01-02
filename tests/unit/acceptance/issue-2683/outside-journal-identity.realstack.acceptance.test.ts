import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { migrationBody } from "../issue-2674/harness";
import { readRowId } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import { rowsOf } from "../issue-2685/al813-skip-harness";
import {
  answered,
  asPerson,
  authServerBans,
  authServerDeletes,
  closeAccount,
  connect,
  donor,
  donorLoginZone,
  erase,
  issueCode,
  login,
  member,
  proveCode,
  session,
  setting,
} from "./identity-harness";
import {
  committed,
  connected,
  newGift,
  openJournalBench,
} from "./outside-journal-bench";
import type { Command, JournalBench } from "./outside-journal-bench";

const LONG = 240_000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const movePlan = z.tuple([
  z.object({ target_id: z.string(), address: z.string(), action: z.string() }),
]);

const decision = z.object({
  kind: z.string(),
  organization: z.string().nullable(),
  subject: z.string(),
  related: z.string().optional(),
});

async function operator(db: Client) {
  const person = await login(db);
  await db.query(
    "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'test', 'test')",
    [person.id],
  );

  return person.id;
}

async function invitation(db: Client, side: Side) {
  const { rows } = await db.query(
    `INSERT INTO public.membership_invitations
       (tenant_id, email, role, staff_role, purpose, delivery_mode, selector, reason, expires_at, verifier_digest)
     VALUES ($1, 'invited@example.test', 'staff', 'finance', 'member_invite', 'email',
             replace(gen_random_uuid()::text, '-', ''), 'Invite', now() + interval '1 day', sha256('invite'::bytea))
     RETURNING id`,
    [side.tenant],
  );

  return readRowId(rows[0]);
}

async function closesAccount(db: Client, user: string) {
  const own = await session(db, user);
  await issueCode(db, user, own, "123456");
  await proveCode(db, user, own, "123456");
  answered(await closeAccount(db, user, own));
}

async function preparesMove(db: Client, side: Side, from: string) {
  const [step] = movePlan.parse(
    await rowsOf(
      db,
      "SELECT * FROM private.prepare_donor_move($1, $2, false, 'Operator', 'Migration')",
      [side.tenant, from],
    ),
  );

  if (step.action === "create") {
    await db.query(
      "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
      [step.target_id, step.address],
    );
  }

  return step.target_id;
}

async function moves(db: Client, side: Side, from: string) {
  const target = await preparesMove(db, side, from);
  await db.query(
    "SELECT private.move_donor_account($1, $2, $3, 'Operator', 'Migration')",
    [side.tenant, from, target],
  );

  return target;
}

async function movesBack(db: Client, side: Side, from: string) {
  await db.query(
    "SELECT * FROM private.prepare_donor_move($1, $2, true, 'Operator', 'Migration')",
    [side.tenant, from],
  );
  await db.query(
    "SELECT private.move_donor_account_back($1, $2, 'Operator', 'Migration')",
    [side.tenant, from],
  );
}

const oldPledge = (db: Client, side: Side, donorId: string) =>
  db.query(
    `INSERT INTO public.donor_pledges
       (tenant_id, donor_id, amount, frequency, status, start_date, next_charge_at, stripe_subscription_id)
     VALUES ($1, $2, 25, 'monthly', 'active', current_date, now(), 'sub_' || gen_random_uuid())`,
    [side.tenant, donorId],
  );

const pledges = (db: Client, donorId: string) =>
  rowsOf(
    db,
    "SELECT status, next_charge_at IS NOT NULL AS charges FROM public.donor_pledges WHERE donor_id = $1",
    [donorId],
  );

const owedStops = (db: Client, side: Side) =>
  rowsOf(
    db,
    `SELECT kind, cause, cause_id, done_at FROM private.identity_obligations
      WHERE tenant_id = $1 AND kind IN ('stop_gift', 'stop_old_gift') ORDER BY kind`,
    [side.tenant],
  );

const endsAccess = (db: Client, side: Side, user: string) =>
  db.query(
    `UPDATE authz.memberships SET is_active = false, revoked_at = now(), updated_at = now()
      WHERE tenant_id = $1 AND user_id = $2 AND is_active`,
    [side.tenant, user],
  );

const grantsAccess = (db: Client, side: Side, user: string) =>
  db.query(
    `UPDATE authz.memberships SET is_active = true, revoked_at = NULL
      WHERE tenant_id = $1 AND user_id = $2 AND role = 'donor'`,
    [side.tenant, user],
  );

async function changesAddress(db: Client, side: Side, user: string) {
  const [step] = movePlan.parse(
    await rowsOf(
      db,
      "SELECT * FROM private.prepare_donor_move($1, $2, false, 'Operator', 'Migration')",
      [side.tenant, user],
    ),
  );

  expect(step).toMatchObject({ target_id: user, action: "change" });
  await db.query("UPDATE auth.users SET email = $2 WHERE id = $1", [
    user,
    step.address,
  ]);
}

const links = (db: Client, user: string) =>
  rowsOf(
    db,
    "SELECT tenant_id, party_id FROM public.account_links WHERE user_id = $1",
    [user],
  );

const locks = (db: Client, user: string) =>
  rowsOf(db, "SELECT locked_at FROM private.login_locks WHERE user_id = $1", [
    user,
  ]);

async function becomesWorker(db: Client, side: Side, user: string) {
  const { party } = await donor(db, side);
  await db.query(
    `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
     SELECT $1, id, $2 FROM public.legal_entities WHERE tenant_id = $1 LIMIT 1`,
    [side.tenant, party],
  );
  await connect(db, side, party, user, "missionary");
}

const access = (db: Client, user: string) =>
  rowsOf(
    db,
    `SELECT tenant_id, role::text, is_active, is_tenant_admin
       FROM authz.memberships WHERE user_id = $1 ORDER BY tenant_id`,
    [user],
  );

const seat = (
  side: Side,
  role: string,
  more: { is_active?: boolean } = {},
) => ({
  tenant_id: side.tenant,
  role,
  is_active: true,
  is_tenant_admin: false,
  ...more,
});

describe.skipIf(!ADMIN_URL)(
  "AL-2683: a restore keeps the identity and access decisions of the outside journal",
  { timeout: LONG },
  () => {
    let bench: JournalBench;

    beforeEach(async () => {
      bench = await openJournalBench();
    }, LONG);
    afterEach(() => bench?.close(), LONG);

    async function expectRun(
      command: Command,
      status: number | "refused",
      ...lines: string[]
    ) {
      const run = await bench.run(command);
      expect(run.status, run.output).toBe(status);

      for (const line of lines) {
        expect(run.output).toContain(line);
      }

      return run;
    }

    const stored = () =>
      [...bench.store.held]
        .filter(([key]) => key.startsWith("records/"))
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, text]) => decision.parse(JSON.parse(text)));

    async function inCopy<T>(url: string, work: (db: Client) => Promise<T>) {
      const db = await connected(url);

      try {
        return await committed(db, () => work(db));
      } finally {
        await db.end();
      }
    }

    it("applies every ended login and every ended access again, and nothing else", async () => {
      const { url } = bench;
      await expectRun([url, "start"], 0, "Receipt: 0:");

      const world = await committed(bench.db, async () => {
        const { A, B, admin } = await setting(bench.db);

        const people = {
          erased: await login(bench.db),
          closed: await login(bench.db),
          locked: await login(bench.db),
          neighbour: await login(bench.db),
        };

        return {
          A,
          B,
          admin,
          people,
          party: await donor(bench.db, A, { user: people.erased.id }),
          closed: await donor(bench.db, A, { user: people.closed.id }),
          locked: await donor(bench.db, A, { user: people.locked.id }),
          neighbour: await donor(bench.db, B, { user: people.neighbour.id }),
          revoked: await staff(bench.db, A, "finance"),
          demoted: await staff(bench.db, A, "admin"),
          invitation: await invitation(bench.db, A),
          former: await operator(bench.db),
          operator: await operator(bench.db),
        };
      });

      const { A, B, people } = world;
      const backup = await bench.copy();

      await committed(bench.db, async () => {
        answered(await erase(bench.db, world.admin, world.party.party));
        await closesAccount(bench.db, people.closed.id);
        answered(
          await asPerson(
            bench.db,
            {
              sub: world.operator,
              session_id: await session(bench.db, world.operator),
              aal: "aal2",
            },
            "SELECT public.lock_login($1, 'Stolen password') AS r",
            [people.locked.id],
          ),
        );
        await bench.db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [world.revoked.assignment],
        );
        await bench.db.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [world.demoted.assignment],
        );
        await bench.db.query(
          "UPDATE public.membership_invitations SET status = 'revoked', revoked_at = now() WHERE id = $1",
          [world.invitation],
        );
        await bench.db.query(
          "DELETE FROM authz.platform_operators WHERE user_id = $1",
          [world.former],
        );
      });
      await expectRun([url, "write"], 0);

      expect(new Set(stored().map(({ kind }) => kind))).toEqual(
        new Set([
          "person_erased",
          "login_closed",
          "login_locked",
          "access_revoked",
          "admin_ended",
          "invitation_revoked",
          "operator_removed",
        ]),
      );
      expect(stored()).toContainEqual(
        expect.objectContaining({
          kind: "person_erased",
          organization: A.tenant,
          subject: world.party.party,
          related: world.admin.user,
        }),
      );
      expect([...bench.store.held.values()].join("\n")).not.toMatch(
        /Robin|example\.test|Stolen|asked us/,
      );

      await expectRun([url, "expect-restore"], 0);
      await expectRun([backup, "replay"], 1);
      await expect(
        inCopy(backup, (db) => access(db, world.revoked.user)),
      ).resolves.toEqual([seat(A, "staff")]);

      await expectRun(
        [backup, "replay", "--apply"],
        1,
        "the auth server still lets the login in",
        `login ${people.closed.id}`,
        `login ${people.locked.id}`,
        "Not complete.",
      );
      await expectRun([backup, "write", "--take-over"], "refused");

      await inCopy(backup, async (db) => {
        await expect(
          rowsOf(
            db,
            `SELECT private.party_is_erased($1, $2) AS erased,
                    (SELECT coalesce(name, '') LIKE '%Robin%' FROM public.donors WHERE party_id = $2) AS named,
                    (SELECT closed_at IS NOT NULL FROM public.profiles WHERE user_id = $3) AS closed,
                    (SELECT count(*)::int FROM private.login_locks WHERE user_id = $4) AS locks,
                    (SELECT status FROM public.membership_invitations WHERE id = $5) AS invitation,
                    ARRAY(SELECT user_id FROM authz.platform_operators WHERE user_id IN ($6, $7)) AS operators`,
            [
              A.tenant,
              world.party.party,
              people.closed.id,
              people.locked.id,
              world.invitation,
              world.former,
              world.operator,
            ],
          ),
        ).resolves.toEqual([
          {
            erased: true,
            named: false,
            closed: true,
            locks: 1,
            invitation: "revoked",
            operators: [world.operator],
          },
        ]);
        await expect(access(db, world.revoked.user)).resolves.toEqual([
          seat(A, "staff", { is_active: false }),
        ]);
        await expect(access(db, world.demoted.user)).resolves.toEqual([
          seat(A, "staff"),
        ]);
        await expect(access(db, people.neighbour.id)).resolves.toEqual([
          seat(B, "donor"),
        ]);
        await expect(
          rowsOf(
            db,
            "SELECT count(*)::int AS left FROM public.account_links WHERE user_id = $1",
            [people.closed.id],
          ),
        ).resolves.toEqual([{ left: 0 }]);

        for (const { subject } of stored().filter(
          ({ kind }) => kind === "login_closed",
        )) {
          await authServerDeletes(db, subject);
        }

        await authServerBans(db, people.locked.id);
      });

      await expectRun(
        [backup, "replay", "--apply"],
        0,
        "Applied again: 0",
        "Complete for generation 2.",
      );
      await expectRun([backup, "write", "--take-over"], 0, "Written: 0");

      await inCopy(backup, (db) =>
        db.query(
          "UPDATE authz.memberships SET is_active = true, revoked_at = NULL WHERE id = $1",
          [world.revoked.assignment],
        ),
      );
      await expectRun([backup, "expect-restore"], 0);
      await expectRun([backup, "replay", "--apply"], 0, "Applied again: 0");
      await expect(
        inCopy(backup, (db) => access(db, world.revoked.user)),
      ).resolves.toEqual([seat(A, "staff")]);
      await expectRun([backup, "write"], 0, `Written: 0`);
    });

    it("keeps an organization open until an administrator has erased a person again", async () => {
      const { url } = bench;
      await expectRun([url, "start"], 0);

      const { A, admin, party } = await committed(bench.db, async () => {
        const world = await setting(bench.db);

        return { ...world, party: (await donor(bench.db, world.A)).party };
      });

      const backup = await bench.copy();
      await committed(bench.db, async () => {
        const newcomer = await staff(bench.db, A, "admin");
        answered(await erase(bench.db, newcomer, party));
        await bench.db.query(
          "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
          [A.tenant],
        );
      });
      await expectRun([url, "write"], 0, "Written: 2");
      await expectRun([url, "expect-restore"], 0);
      await expectRun(
        [backup, "replay", "--apply", "--leave-out", "1"],
        "refused",
        "Position 1 can't be left out.",
      );

      const status = () =>
        inCopy(backup, (db) =>
          rowsOf(db, "SELECT status FROM public.tenants WHERE id = $1", [
            A.tenant,
          ]),
        );

      await expectRun(
        [backup, "replay", "--apply"],
        1,
        "Can't be applied yet: 2",
        "An administrator who can erase people must erase this person again",
        "An erasure from before this closing is not settled",
      );
      await expect(status()).resolves.toEqual([{ status: "active" }]);

      await inCopy(backup, async (db) => {
        answered(await erase(db, admin, party));
      });
      await expectRun(
        [backup, "replay", "--apply"],
        0,
        "Already held: 1",
        "Applied again: 1",
      );
      await expect(status()).resolves.toEqual([{ status: "closed" }]);
      await expectRun([backup, "write", "--take-over"], 0, "Written: 0");
    });

    it.each([
      { closing: "after the move", apart: true },
      { closing: "with an earlier time than the move", apart: false },
    ])(
      "waits for a donor account move, and ends the account whose new login was closed $closing",
      async ({ apart }) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);

        const world = await committed(bench.db, async () => {
          const { A, B } = await setting(bench.db);
          await donorLoginZone(bench.db);

          const people = {
            moved: await login(bench.db),
            returned: await login(bench.db),
            closed: await login(bench.db),
          };

          for (const { id } of Object.values(people)) {
            await donor(bench.db, A, { user: id });
            await member(bench.db, B, id, "donor");
          }

          return { A, B, people };
        });

        const { A, B, people } = world;
        const backup = await bench.copy();

        const target = await committed(bench.db, async () => {
          await moves(bench.db, A, people.moved.id);
          await movesBack(
            bench.db,
            A,
            await moves(bench.db, A, people.returned.id),
          );
          const own = await moves(bench.db, A, people.closed.id);

          if (!apart) {
            await closesAccount(bench.db, own);
          }

          return own;
        });

        if (apart) {
          await committed(bench.db, () => closesAccount(bench.db, target));
        }

        await expectRun([url, "write"], 0);
        const kinds = stored().map(({ kind }) => kind);
        expect(
          kinds.indexOf("login_closed") > kinds.lastIndexOf("account_moved"),
        ).toBe(apart);
        expect(kinds.filter((kind) => kind === "account_moved")).toHaveLength(
          3,
        );
        expect(
          kinds.filter((kind) => kind === "account_moved_back"),
        ).toHaveLength(1);
        expect(
          stored().filter(
            ({ kind, related }) =>
              kind === "access_revoked" && related !== target,
          ),
        ).toEqual([]);

        await expectRun([url, "expect-restore"], 0);

        const first = await expectRun(
          [backup, "replay", "--apply"],
          1,
          "Applied again: 2",
          "Can't be applied yet: 1",
          `donor account of login ${people.moved.id}. Move this donor account again with the operator's script`,
        );

        expect(first.output).not.toContain("still lets the login in: 1");

        const both = [seat(A, "donor"), seat(B, "donor")].sort((a, b) =>
          a.tenant_id.localeCompare(b.tenant_id),
        );

        await inCopy(backup, async (db) => {
          await expect(access(db, people.returned.id)).resolves.toEqual(both);
          await expect(access(db, people.closed.id)).resolves.toEqual(
            both.map((held) => ({
              ...held,
              is_active: held.tenant_id === B.tenant,
            })),
          );
          await moves(db, A, people.moved.id);
        });
        await expectRun(
          [backup, "replay", "--apply"],
          0,
          "Complete for generation 2.",
        );
        await expectRun([backup, "write", "--take-over"], 0);
      },
    );

    async function givingDonor() {
      const world = await committed(bench.db, async () => {
        const sides = await setting(bench.db);
        await donorLoginZone(bench.db);

        return sides;
      });

      const { A, B } = world;

      const gift = await newGift(bench.db, { sides: { A, B } });

      const elsewhere = await committed(bench.db, async () => {
        await bench.db.query(
          "UPDATE public.recurring_cohorts SET ctrl_state = 'quarantined' WHERE group_id = $1",
          [gift.group],
        );
        const held = await donor(bench.db, B, { user: gift.donor.user });
        await oldPledge(bench.db, A, gift.donorId);
        await oldPledge(bench.db, B, held.donor);

        return held.donor;
      });

      return { A, B, user: gift.donor.user, donorId: gift.donorId, elsewhere };
    }

    it.each([
      { name: "moved, then closed", moved: true, before: "nothing" },
      {
        name: "moved, and its access ended in an earlier transaction",
        moved: true,
        before: "revoked",
      },
      {
        name: "moved, and its access ended and was replayed before it closed",
        moved: true,
        before: "replayed",
      },
      { name: "moved, and locked before", moved: true, before: "locked" },
      {
        name: "not moved, and its access ended in an earlier transaction",
        moved: false,
        before: "revoked",
      },
    ])(
      "stops the gifts of a closed donor account: $name",
      async ({ moved, before }) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);
        const { A, B, user, donorId, elsewhere } = await givingDonor();
        const backup = await bench.copy();

        const own = moved
          ? await committed(bench.db, () => moves(bench.db, A, user))
          : user;

        if (before === "locked") {
          await bench.db.query(
            "INSERT INTO private.login_locks (user_id, operator_id, reason) VALUES ($1, $2, 'test')",
            [own, await operator(bench.db)],
          );
        } else if (before !== "nothing") {
          await committed(bench.db, () => endsAccess(bench.db, A, own));
        }

        if (before === "replayed") {
          await expectRun([url, "write"], 0);
          await expectRun([url, "expect-restore"], 0);
          await expectRun([backup, "replay", "--apply"], 0, "Applied again: 1");
          await expectRun([url, "replay", "--apply"], 0);
        }

        await committed(bench.db, () => closesAccount(bench.db, own));

        const stopped = [{ status: "cancelled", charges: false }];
        const owed = stopsFor(own);

        await expect(pledges(bench.db, donorId)).resolves.toEqual(stopped);
        await expect(owedStops(bench.db, A)).resolves.toEqual(owed);

        await expectRun([url, "write"], 0);

        const kinds = stored().map(({ kind }) => kind);
        expect(
          kinds.indexOf(
            before === "locked" ? "login_locked" : "access_revoked",
          ),
        ).toBeLessThan(kinds.indexOf("login_closed"));

        await expectRun([url, "expect-restore"], 0);
        await expectRun([backup, "replay", "--apply"], moved ? 0 : 1);

        await inCopy(backup, async (db) => {
          await expect(pledges(db, donorId)).resolves.toEqual(stopped);
          await expect(owedStops(db, A)).resolves.toEqual(owed);
          await expect(pledges(db, elsewhere)).resolves.toEqual(
            moved ? [{ status: "active", charges: true }] : stopped,
          );
          await expect(owedStops(db, B)).resolves.toHaveLength(moved ? 0 : 1);
        });
      },
    );

    const going = [{ status: "active", charges: true }];
    const ended = [{ status: "cancelled", charges: false }];

    const stopsFor = (cause: string) =>
      ["stop_gift", "stop_old_gift"].map((kind) => ({
        kind,
        cause: "closure",
        cause_id: cause,
        done_at: null,
      }));

    async function replaysClosing(backup: string, closed: string) {
      await expectRun(
        [backup, "replay", "--apply"],
        1,
        "the auth server still lets the login in",
      );
      await inCopy(backup, (db) => authServerDeletes(db, closed));
      await expectRun(
        [backup, "replay", "--apply"],
        0,
        "Complete for generation 2.",
      );
    }

    it.each([
      { closing: "after the move", apart: true, accessEnded: false },
      {
        closing: "with an earlier time than the move",
        apart: false,
        accessEnded: false,
      },
      {
        closing: "after the new login lost its access",
        apart: true,
        accessEnded: true,
      },
    ])(
      "keeps the gifts of a moved donor account when its old login closed $closing",
      async ({ apart, accessEnded }) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);
        const { A, B, user, donorId, elsewhere } = await givingDonor();
        const backup = await bench.copy();

        await committed(bench.db, async () => {
          const own = await moves(bench.db, A, user);

          if (accessEnded) {
            await endsAccess(bench.db, A, own);
          }

          if (!apart) {
            await closesAccount(bench.db, user);
          }
        });

        if (apart) {
          await committed(bench.db, () => closesAccount(bench.db, user));
        }

        await expect(pledges(bench.db, donorId)).resolves.toEqual(going);
        await expect(owedStops(bench.db, A)).resolves.toEqual([]);
        await expect(pledges(bench.db, elsewhere)).resolves.toEqual(ended);

        await expectRun([url, "write"], 0);
        const kinds = stored().map(({ kind }) => kind);
        expect(
          kinds.indexOf("login_closed") > kinds.indexOf("account_moved"),
        ).toBe(apart);
        await expectRun([url, "expect-restore"], 0);

        for (const _run of ["first", "second"]) {
          const run = await expectRun([backup, "replay", "--apply"], 1);
          await inCopy(backup, async (db) => {
            await expect(pledges(db, donorId)).resolves.toEqual(going);
            await expect(owedStops(db, A)).resolves.toEqual([]);
            await expect(pledges(db, elsewhere)).resolves.toEqual(going);
            await expect(
              rowsOf(
                db,
                "SELECT count(*)::int AS links FROM public.account_links WHERE user_id = $1",
                [user],
              ),
            ).resolves.toEqual([{ links: 2 }]);
          });
          expect(run.output).toContain(`login ${user}. `);
          expect(run.output).toContain("Not complete.");
        }

        const target = await inCopy(backup, async (db) => {
          if (accessEnded) {
            await db.query(
              `UPDATE authz.memberships SET is_active = true, revoked_at = NULL
                WHERE tenant_id = $1 AND user_id = $2 AND role = 'donor'`,
              [A.tenant, user],
            );
          }

          return await moves(db, A, user);
        });

        await replaysClosing(backup, user);
        await inCopy(backup, async (db) => {
          await expect(pledges(db, donorId)).resolves.toEqual(going);
          await expect(owedStops(db, A)).resolves.toEqual([]);
          await expect(access(db, target)).resolves.toEqual([seat(A, "donor")]);
          await expect(pledges(db, elsewhere)).resolves.toEqual(ended);
          await expect(owedStops(db, B)).resolves.toEqual([
            expect.objectContaining({ kind: "stop_old_gift", cause_id: user }),
          ]);
        });
        await expectRun([backup, "write", "--take-over"], 0);
      },
    );

    it.each([
      { after: "moved back", closesNew: false, erased: false },
      { after: "closed at its new login", closesNew: true, erased: false },
      { after: "erased", closesNew: false, erased: true },
    ])(
      "closes the old login without a wait when the moved donor account was $after",
      async ({ closesNew, erased }) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);
        const { A, B, user, donorId, elsewhere } = await givingDonor();

        const admin = await committed(bench.db, () =>
          staff(bench.db, A, "admin"),
        );

        const backup = await bench.copy();

        const own = await committed(bench.db, () => moves(bench.db, A, user));

        if (erased) {
          await committed(bench.db, async () => {
            const [{ party }] = z
              .tuple([z.object({ party: z.string() })])
              .parse(
                await rowsOf(
                  bench.db,
                  "SELECT party_id AS party FROM public.donors WHERE id = $1",
                  [donorId],
                ),
              );

            answered(await erase(bench.db, admin, party));
          });
        } else if (!closesNew) {
          await committed(bench.db, () => movesBack(bench.db, A, own));
        }

        await committed(bench.db, () => closesAccount(bench.db, user));

        if (closesNew) {
          await committed(bench.db, () => closesAccount(bench.db, own));
        }

        await expectRun([url, "write"], 0);
        await expectRun([url, "expect-restore"], 0);
        await replaysClosing(backup, user);

        const cause = erased
          ? { cause: "erasure" }
          : { cause: "closure", cause_id: closesNew ? own : user };

        await inCopy(backup, async (db) => {
          await expect(pledges(db, donorId)).resolves.toEqual(ended);
          await expect(pledges(db, elsewhere)).resolves.toEqual(ended);
          await expect(owedStops(db, B)).resolves.toHaveLength(1);
          await expect(owedStops(db, A)).resolves.toMatchObject([
            { kind: "stop_gift", ...cause },
            { kind: "stop_old_gift", ...cause },
          ]);
        });
      },
    );

    it.each([
      { login: "old", closesOld: true },
      { login: "new", closesOld: false },
    ])(
      "waits with the closing of the $login login until a donor account has moved back",
      async ({ closesOld }) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);
        const { A, user, donorId, elsewhere } = await givingDonor();
        const own = await committed(bench.db, () => moves(bench.db, A, user));
        const backup = await bench.copy();
        const closed = closesOld ? user : own;

        await committed(bench.db, () => movesBack(bench.db, A, own));
        await committed(bench.db, () => closesAccount(bench.db, closed));
        await expectRun([url, "write"], 0);
        await expectRun([url, "expect-restore"], 0);
        await expectRun(
          [backup, "replay", "--apply"],
          1,
          `Can't be applied yet: ${closesOld ? 3 : 2}`,
        );

        await inCopy(backup, async (db) => {
          await expect(pledges(db, donorId)).resolves.toEqual(going);
          await expect(pledges(db, elsewhere)).resolves.toEqual(going);
          await movesBack(db, A, own);
        });
        await replaysClosing(backup, closed);

        await inCopy(backup, async (db) => {
          await expect(pledges(db, donorId)).resolves.toEqual(
            closesOld ? ended : going,
          );
          await expect(owedStops(db, A)).resolves.toEqual(
            closesOld ? stopsFor(user) : [],
          );
          await expect(pledges(db, elsewhere)).resolves.toEqual(
            closesOld ? ended : going,
          );
        });
      },
    );

    it.each(
      ["reserved", "moved back"].flatMap((state) =>
        ["closed", "locked", "revoked"].map((ending) => ({ state, ending })),
      ),
    )(
      "ends the account at the old login when its new login was $state in the backup and then $ending",
      async ({ state, ending }) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);
        const { A, B, user, donorId, elsewhere } = await givingDonor();

        const own = await committed(bench.db, () =>
          state === "reserved"
            ? preparesMove(bench.db, A, user)
            : moves(bench.db, A, user),
        );

        if (state === "moved back") {
          await committed(bench.db, () => movesBack(bench.db, A, own));
        }

        const backup = await bench.copy();
        await expect(
          committed(bench.db, () => moves(bench.db, A, user)),
        ).resolves.toBe(own);

        if (ending === "closed") {
          await committed(bench.db, () => closesAccount(bench.db, own));
        } else if (ending === "locked") {
          await bench.db.query(
            "INSERT INTO private.login_locks (user_id, operator_id, reason) VALUES ($1, $2, 'test')",
            [own, await operator(bench.db)],
          );
        } else {
          await committed(bench.db, () => endsAccess(bench.db, A, own));
        }

        await expectRun([url, "write"], 0);
        await expectRun([url, "expect-restore"], 0);
        await expectRun(
          [backup, "replay", "--apply"],
          ending === "revoked" ? 0 : 1,
          "Applied again: ",
          "Can't be applied yet: 0",
        );

        await inCopy(backup, async (db) => {
          const held = await access(db, user);
          expect(held).toContainEqual(seat(A, "donor", { is_active: false }));
          expect(held).toContainEqual(seat(B, "donor"));
          await expect(pledges(db, donorId)).resolves.toEqual(
            ending === "closed" ? ended : going,
          );
          await expect(owedStops(db, A)).resolves.toEqual(
            ending === "closed" ? stopsFor(own) : [],
          );
          await expect(pledges(db, elsewhere)).resolves.toEqual(going);
          await expect(owedStops(db, B)).resolves.toEqual([]);

          if (ending === "closed") {
            await authServerDeletes(db, own);
          } else if (ending === "locked") {
            await authServerBans(db, own);
          }
        });

        if (ending !== "revoked") {
          await expectRun(
            [backup, "replay", "--apply"],
            0,
            "Complete for generation 2.",
          );
        }
      },
    );

    it.each(["a worker", "a new donor account"])(
      "closes an old login that became %s after its moved account was closed and deleted, all before the backup",
      async (became) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);
        const { A, user, donorId } = await givingDonor();
        const own = await committed(bench.db, () => moves(bench.db, A, user));
        await committed(bench.db, () => closesAccount(bench.db, own));
        await committed(bench.db, () => authServerDeletes(bench.db, own));

        const later = await committed(bench.db, async () => {
          if (became === "a worker") {
            await becomesWorker(bench.db, A, user);

            return [];
          }

          const held = await donor(bench.db, A);
          await bench.db.query(
            "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
            [A.tenant, user, held.party],
          );
          await grantsAccess(bench.db, A, user);
          await oldPledge(bench.db, A, held.donor);

          return [held.donor];
        });

        await expectRun([url, "write"], 0);
        const backup = await bench.copy();
        await committed(bench.db, () => closesAccount(bench.db, user));
        await expectRun([url, "write"], 0);
        await expectRun([url, "expect-restore"], 0);

        await replaysClosing(backup, user);
        await inCopy(backup, async (db) => {
          await expect(links(db, user)).resolves.toEqual([]);

          for (const held of [donorId, ...later]) {
            await expect(pledges(db, held)).resolves.toEqual(ended);
          }
        });
        await expectRun([backup, "write", "--take-over"], 0);
      },
    );

    it("does not wait for a move of the worker that the old login was in the backup", async () => {
      const { url } = bench;
      await expectRun([url, "start"], 0);

      const { A, user } = await committed(bench.db, async () => {
        const world = await setting(bench.db);
        await donorLoginZone(bench.db);
        const person = await login(bench.db);
        await becomesWorker(bench.db, world.A, person.id);

        return { A: world.A, user: person.id };
      });

      const backup = await bench.copy();
      await committed(bench.db, async () => {
        await endsAccess(bench.db, A, user);
        await bench.db.query(
          "DELETE FROM public.account_links WHERE user_id = $1",
          [user],
        );
        await donor(bench.db, A, { user });
        await moves(bench.db, A, user);
      });
      await committed(bench.db, () => closesAccount(bench.db, user));
      await expectRun([url, "write"], 0);
      await expectRun([url, "expect-restore"], 0);

      await replaysClosing(backup, user);
      await expect(inCopy(backup, (db) => links(db, user))).resolves.toEqual(
        [],
      );
    });

    it("closes the old login when the restored database took over and closed it there itself", async () => {
      const { url } = bench;
      await expectRun([url, "start"], 0);
      const { A, user, donorId } = await givingDonor();
      const backup = await bench.copy();

      const own = await committed(bench.db, () => moves(bench.db, A, user));
      await committed(bench.db, () => endsAccess(bench.db, A, own));
      await expectRun([url, "write"], 0);
      await expectRun([url, "expect-restore"], 0);
      await expectRun([backup, "replay", "--apply"], 0);
      await expectRun([backup, "write", "--take-over"], 0);
      await inCopy(backup, (db) => grantsAccess(db, A, user));
      const next = await bench.copy(backup);

      await inCopy(backup, (db) => closesAccount(db, user));
      await expect(
        inCopy(backup, (db) => pledges(db, donorId)),
      ).resolves.toEqual(ended);
      await expectRun([backup, "write"], 0);
      await expectRun([backup, "expect-restore"], 0);

      await expectRun(
        [next, "replay", "--apply"],
        1,
        "the auth server still lets the login in",
        "Can't be applied yet: 0",
      );
      await expect(inCopy(next, (db) => pledges(db, donorId))).resolves.toEqual(
        ended,
      );
    });

    const MOVES_FIRST = "or its ended access would come back with the move";

    it.each([
      { ending: "revoked", when: "after the move back" },
      { ending: "revoked", when: "with an earlier time than the move back" },
      { ending: "locked", when: "after the move back" },
      { ending: "revoked at its new login", when: "before the move back" },
    ])(
      "leaves a donor account that moved back as it was when it was $ending $when",
      async ({ ending, when }) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);
        const { A, user, donorId } = await givingDonor();
        const own = await committed(bench.db, () => moves(bench.db, A, user));
        const backup = await bench.copy();

        if (ending === "revoked at its new login") {
          await committed(bench.db, () => endsAccess(bench.db, A, own));
          await committed(bench.db, () => grantsAccess(bench.db, A, own));
        }

        await committed(bench.db, async () => {
          await movesBack(bench.db, A, own);

          if (when.startsWith("with an earlier time")) {
            await endsAccess(bench.db, A, user);
          }
        });

        if (ending === "locked") {
          await bench.db.query(
            "INSERT INTO private.login_locks (user_id, operator_id, reason) VALUES ($1, $2, 'test')",
            [user, await operator(bench.db)],
          );
        } else if (ending === "revoked" && when === "after the move back") {
          await committed(bench.db, () => endsAccess(bench.db, A, user));
        }

        await expectRun([url, "write"], 0);
        await expectRun([url, "expect-restore"], 0);

        const first = await expectRun(
          [backup, "replay", "--apply"],
          1,
          "Move this donor account back with the operator's script",
        );

        await inCopy(backup, async (db) => {
          await movesBack(db, A, own);

          if (ending === "locked") {
            await authServerBans(db, user);
          }
        });
        await expectRun(
          [backup, "replay", "--apply"],
          0,
          "Complete for generation 2.",
        );

        await inCopy(backup, async (db) => {
          for (const person of [user, own]) {
            await expect(access(db, person)).resolves.toEqual(
              await access(bench.db, person),
            );
          }

          await expect(access(db, user)).resolves.toContainEqual(
            seat(A, "donor", { is_active: ending !== "revoked" }),
          );
          await expect(locks(db, user)).resolves.toEqual(
            await locks(bench.db, user),
          );
          await expect(pledges(db, donorId)).resolves.toEqual(going);
        });
        expect(first.output.includes(MOVES_FIRST)).toBe(ending !== "locked");
      },
    );

    it("ends the access of a login that moved by a new address only after it has moved again", async () => {
      const { url } = bench;
      await expectRun([url, "start"], 0);

      const { A, user } = await committed(bench.db, async () => {
        const world = await setting(bench.db);
        await donorLoginZone(bench.db);
        const person = await login(bench.db);
        await donor(bench.db, world.A, { user: person.id });

        return { A: world.A, user: person.id };
      });

      const backup = await bench.copy();
      await committed(bench.db, () => changesAddress(bench.db, A, user));
      await committed(bench.db, () => endsAccess(bench.db, A, user));
      await expectRun([url, "write"], 0);
      await expectRun([url, "expect-restore"], 0);
      await expectRun(
        [backup, "replay", "--apply"],
        1,
        "Can't be applied yet: 2",
        MOVES_FIRST,
      );

      await inCopy(backup, (db) => changesAddress(db, A, user));
      await expectRun(
        [backup, "replay", "--apply"],
        0,
        "Applied again: 1",
        "Complete for generation 2.",
      );
      await expect(inCopy(backup, (db) => access(db, user))).resolves.toEqual([
        seat(A, "donor", { is_active: false }),
      ]);
    });

    it.each(["ended", "deleted"])(
      "records that the access of a moved donor account was %s while its old login is a worker",
      async (change) => {
        const { url } = bench;
        await expectRun([url, "start"], 0);
        const { A, user } = await givingDonor();

        const own = await committed(bench.db, async () => {
          const target = await moves(bench.db, A, user);
          await becomesWorker(bench.db, A, user);

          return target;
        });

        await expectRun([url, "write"], 0);
        const backup = await bench.copy();

        await committed(bench.db, () =>
          change === "ended"
            ? endsAccess(bench.db, A, own)
            : bench.db.query(
                "DELETE FROM authz.memberships WHERE tenant_id = $1 AND user_id = $2",
                [A.tenant, own],
              ),
        );
        await expectRun([url, "write"], 0, "Written: 1");
        expect(stored()).toContainEqual(
          expect.objectContaining({
            kind: "access_revoked",
            organization: A.tenant,
            related: own,
          }),
        );

        await expectRun([url, "expect-restore"], 0);
        await expectRun(
          [backup, "replay", "--apply"],
          0,
          "Applied again: 1",
          "Complete for generation 2.",
        );
        await inCopy(backup, async (db) => {
          await expect(access(db, own)).resolves.toEqual([
            seat(A, "donor", { is_active: false }),
          ]);
          await expect(access(db, user)).resolves.toContainEqual(
            seat(A, "missionary"),
          );
        });
      },
    );

    it("keeps the gifts of a moved donor account whose access ended, and access granted after the replay", async () => {
      const { url } = bench;
      await expectRun([url, "start"], 0);
      const { A, B, user, donorId } = await givingDonor();
      const backup = await bench.copy();

      const own = await committed(bench.db, () => moves(bench.db, A, user));
      await committed(bench.db, () => endsAccess(bench.db, A, own));
      await expectRun([url, "write"], 0);
      await expectRun([url, "expect-restore"], 0);
      await expectRun(
        [backup, "replay", "--apply"],
        0,
        "Applied again: 1",
        "Complete for generation 2.",
      );

      const expectDonor = (active: boolean) =>
        inCopy(backup, async (db) => {
          const held = await access(db, user);
          expect(held).toContainEqual(seat(A, "donor", { is_active: active }));
          expect(held).toContainEqual(seat(B, "donor"));
          await expect(pledges(db, donorId)).resolves.toEqual([
            { status: "active", charges: true },
          ]);
          await expect(owedStops(db, A)).resolves.toEqual([]);
        });

      await expectDonor(false);

      await inCopy(backup, (db) =>
        db.query(
          `UPDATE authz.memberships SET is_active = true, revoked_at = NULL
            WHERE tenant_id = $1 AND user_id = $2 AND role = 'donor'`,
          [A.tenant, user],
        ),
      );
      await expectRun([url, "expect-restore"], 0);
      await expectRun([backup, "replay", "--apply"], 0, "Applied again: 0");
      await expectDonor(true);
    });

    it("refuses a changed decision, an old copy of the store and a receipt of another chain", async () => {
      const { url, store } = bench;
      await expectRun([url, "start"], 0);

      const { A, revoked } = await committed(bench.db, async () => {
        const world = await setting(bench.db);

        return {
          A: world.A,
          revoked: [
            await staff(bench.db, world.A, "finance"),
            await staff(bench.db, world.A, "finance"),
          ],
        };
      });

      const backup = await bench.copy();

      const revoke = async (index: number) => {
        await bench.db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [revoked[index]?.assignment],
        );

        return await expectRun([url, "write"], 0, "Written: 1");
      };

      const older = await revoke(0);
      const oldStore = new Map(store.held);
      const newest = await revoke(1);
      await expectRun([url, "expect-restore"], 0);
      const current = new Map(store.held);

      const use = (files: Map<string, string>) => {
        store.held.clear();

        for (const [key, text] of files) {
          store.held.set(key, text);
        }
      };

      const replay = (receipt: string, ...more: string[]) =>
        [backup, "replay", ...more, "--receipt", receipt] satisfies Command;

      use(oldStore);
      await expectRun([url, "expect-restore"], 0);
      await expectRun(
        replay(newest.receipt, "--apply"),
        "refused",
        "It is an old copy.",
      );
      await expectRun([url, "replay"], "refused", "It is an old copy.");

      use(current);
      const second = "records/000000000002.json";
      store.held.set(
        second,
        (current.get(second) ?? "").replace(
          revoked[1]?.assignment ?? "",
          revoked[0]?.assignment ?? "",
        ),
      );
      await expectRun(
        [backup, "replay"],
        "refused",
        "is not the one that was written",
      );

      use(current);
      await expectRun(
        replay(`2:${older.receipt.slice(2)}`),
        "refused",
        "are not the ones of the receipt",
      );
      await expectRun([backup, "replay"], 0, "Would apply again: 2");
      await expectRun(replay(older.receipt, "--apply"), 0, "Applied again: 2");

      for (const { user } of revoked) {
        await expect(inCopy(backup, (db) => access(db, user))).resolves.toEqual(
          [seat(A, "staff", { is_active: false })],
        );
      }
    });

    it("lets nothing expire from a damaged store", async () => {
      const { url, store } = bench;
      await expectRun([url, "start"], 0);

      const members = await committed(bench.db, async () => {
        const { A } = await setting(bench.db);

        return [
          await staff(bench.db, A, "finance"),
          await staff(bench.db, A, "finance"),
        ];
      });

      await bench.db.query(
        "UPDATE authz.memberships SET is_active = false, revoked_at = now() - interval '40 days' WHERE id = $1",
        [members[0]?.assignment],
      );
      await bench.db.query(
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
        [members[1]?.assignment],
      );
      await expectRun([url, "write"], 0, "Written: 2");
      const key = "records/000000000001.json";
      const intact = store.held.get(key) ?? "";
      store.held.set(key, intact.replace("access_revoked", "admin_ended"));
      await expectRun(
        [url, "write", "--keep-days", "30"],
        "refused",
        "is not the one that was written",
      );
      expect(store.held.has(key)).toBe(true);
      await expectRun([url, "write"], 0);

      store.held.set(key, intact);
      await expectRun(
        [url, "write", "--keep-days", "30"],
        0,
        "Holds positions 2 to 2",
      );
      expect(store.held.has(key)).toBe(false);
      await expectRun([url, "expect-restore"], 0);
      await expectRun([url, "replay", "--apply"], 0, "Already held: 1");
    });

    it("rolls back an unused installation and refuses to discard decisions", async () => {
      const { url, db } = bench;

      const files = [
        "20270357366953_al2683_journal_identity_replay.sql",
        "20270357366952_al2683_journal_identity_records.sql",
      ];

      const down = (file: string | undefined) =>
        migrationBody(`supabase/migrations/rollback_${file}`);

      const installed = () =>
        rowsOf(
          db,
          `SELECT to_regclass('private.outside_journal_proofs') IS NOT NULL AS proofs,
                  to_regprocedure('private.outside_journal_record_identity()') IS NOT NULL AS records`,
        );

      await db.query("BEGIN");

      try {
        for (const file of files) {
          await db.query(down(file));
        }

        await expect(installed()).resolves.toEqual([
          { proofs: false, records: false },
        ]);

        for (const file of files.toReversed()) {
          await db.query(migrationBody(`supabase/migrations/${file}`));
        }

        await expect(installed()).resolves.toEqual([
          { proofs: true, records: true },
        ]);
      } finally {
        await db.query("ROLLBACK");
      }

      await expectRun([url, "start"], 0);

      for (const file of files) {
        await db.query("BEGIN");
        await expect(db.query(down(file))).rejects.toMatchObject({
          code: "55000",
        });
        await db.query("ROLLBACK");
      }
    });
  },
);
