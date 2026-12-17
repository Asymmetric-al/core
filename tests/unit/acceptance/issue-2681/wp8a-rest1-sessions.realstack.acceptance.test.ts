import { createProviderSession } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  readFailure,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  accountClosedEvent,
  ageIntake,
  claim,
  enqueue,
  giftIntake,
  giftOf,
  holdsOf,
  identityRows,
  intakeRow,
  makeDue,
  pay,
  paymentIntent,
  person,
  recordReference,
  removeTwoTenants,
  report,
  requestRow,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  worker,
} from "./wp8a-rest1-harness";
import type { Fixture } from "./wp8a-rest1-harness";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Settled = { value: unknown } | { error: unknown };

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8a part 2 rest, PR 1: two sessions at once (identity serialized, resolution against promotion, revocation, two sweeps, two reviewers, and the fix round's F3, F4 and F9: the sweep, the apply, the disconnect and the worker in one order, the first threshold audited; real stack; each test commits two tenants, closes its sessions, then removes the tenants in its finally)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sessions: Client[] = [];
    beforeAll(() => db.connect());

    afterAll(async () => {
      for (const s of sessions) {
        await s.end().catch(() => {});
      }

      await db.end();
    });

    async function openSession() {
      const s = new Client({ connectionString: ADMIN_URL });
      s.on("error", () => {});
      await s.connect();
      sessions.push(s);

      return s;
    }

    const backend = new WeakMap<Client, number>();

    async function pid(s: Client) {
      return readInteger(
        readRow((await s.query("SELECT pg_backend_pid() AS p")).rows[0]).p,
      );
    }

    async function opened() {
      const s = await openSession();
      backend.set(s, await pid(s));

      return s;
    }

    const pidOf = (s: Client) => {
      const backendPid = backend.get(s);
      assert.isDefined(backendPid);

      return backendPid;
    };

    async function waitsOn(waiter: number, holder: number) {
      for (let i = 0; i < 400; i += 1) {
        const r = await db.query(
          "SELECT $2 = ANY(pg_blocking_pids($1)) AS blocked",
          [waiter, holder],
        );

        if (readBoolean(readRow(r.rows[0]).blocked)) {
          return;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }

      throw new Error(`backend ${waiter} never waited on ${holder}`);
    }

    async function settle(p: Promise<unknown>): Promise<Settled> {
      try {
        return { value: await p };
      } catch (error) {
        return { error };
      }
    }

    function refusalDetails(error: unknown) {
      const { code, message } = readFailure(error);

      return [code, message];
    }

    async function settledOrWaiting(p: Promise<Settled>, waiter: number) {
      let done = false;

      const observe = async () => {
        await p;
        done = true;
      };

      const completion = observe();

      for (let i = 0; i < 400; i += 1) {
        if (done) {
          await completion;

          return;
        }

        const r = await db.query(
          "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked",
          [waiter],
        );

        if (readBoolean(readRow(r.rows[0]).blocked)) {
          return;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }

      throw new Error(`backend ${waiter} neither finished nor waited`);
    }

    async function finish(s: Client, result: Settled) {
      await s.query("value" in result ? "COMMIT" : "ROLLBACK");
    }

    async function sweepIn(s: Client, donationId: string) {
      await s.query("BEGIN");
      await s.query("SELECT set_config('app.current_tenant_id', '', true)");
      await s.query("SET LOCAL ROLE service_role");

      return readCommand(
        (
          await s.query("SELECT public.abandon_unpaid_intake($1) AS r", [
            donationId,
          ])
        ).rows[0],
      );
    }

    async function closeIn(s: Client, eventId: string) {
      await s.query("BEGIN");
      await s.query("SELECT set_config('app.current_tenant_id', '', true)");
      await s.query("SET LOCAL ROLE service_role");

      return readCommand(
        (
          await s.query("SELECT public.apply_account_event($1, 1, NULL) AS r", [
            eventId,
          ])
        ).rows[0],
      );
    }

    type SessionFixture = Fixture & {
      newLogin: (
        options?: Parameters<typeof person>[2],
      ) => ReturnType<typeof person>;
      newStaff: (kind: Parameters<typeof staff>[2]) => ReturnType<typeof staff>;
    };

    async function committed(body: (fx: SessionFixture) => Promise<void>) {
      await db.query("BEGIN");
      const fx = await seedTwoTenants(db);
      await db.query("COMMIT");

      const users = new Set<string>();

      async function remember<T extends { user: string }>(
        creation: Promise<T>,
      ) {
        const result = await creation;
        users.add(result.user);

        return result;
      }

      try {
        await body({
          ...fx,
          newLogin: (options) => remember(person(db, fx.A, options)),
          newStaff: (kind) => remember(staff(db, fx.A, kind)),
        });
      } finally {
        for (const s of sessions.splice(0)) {
          await s.end().catch(() => {});
        }

        await role(db, null);
        await db.query("ROLLBACK").catch(() => {});

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await removeTwoTenants(db, fx);

        if (users.size > 0) {
          await db.query(
            "DELETE FROM auth.users WHERE id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = $2)",
            [[...users], fx.A.tenant],
          );
        }
      }
    }

    async function commit<T>(step: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const value = await step();
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");

        return value;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function storedPayment(
      fx: Fixture,
      intake: Awaited<ReturnType<typeof giftIntake>>,
    ) {
      const pi = paymentIntent();
      await recordReference(db, intake.donationId, pi);

      return await storeEvent(db, fx.A, { pi, amount: intake.amount });
    }

    async function coreIn(s: Client, tenant: string, eventId: string) {
      await s.query("BEGIN");
      await s.query("SET LOCAL ROLE tenant_guard");
      await s.query("SELECT tenant_guard.enter($1)", [tenant]);

      return readCommand(
        (
          await s.query(
            "SELECT tenant_guard.money_apply_payment_event($1) AS r",
            [eventId],
          )
        ).rows[0],
      );
    }

    it("two success events with one new email at once: one Party and one donor, the second attributed to it (the email lock and the re-select on the winner)", () =>
      committed(async (fx) => {
        const email = uniqueEmail();

        const [e1, e2] = await commit(async () => {
          const a = await giftIntake(db, fx.A, {
            contact: { email, first: "Ann", last: "Lee" },
          });

          const b = await giftIntake(db, fx.A, {
            contact: { email, first: "Ann", last: "Lee" },
          });

          return [await storedPayment(fx, a), await storedPayment(fx, b)];
        });

        const s1 = await openSession();
        const s2 = await openSession();
        const first = await coreIn(s1, fx.A.tenant, e1.id);
        const second = settle(coreIn(s2, fx.A.tenant, e2.id));
        await waitsOn(await pid(s2), await pid(s1));
        await s1.query("COMMIT");
        const done = await second;
        await s2.query("COMMIT");
        expect("value" in done && readRow(done.value).donor_id).toBe(
          first.donor_id,
        );
        const rows = await identityRows(db, fx.A.tenant);
        expect(rows.donors.filter((d) => d.email === email)).toHaveLength(1);
        expect(rows.parties).toHaveLength(1);
      }));

    it("removes its own temporary login but preserves another test's login with the same email prefix", async () => {
      const other = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [other, uniqueEmail("staff")],
      );

      try {
        let mine: string | undefined;
        await committed(async (fx) => {
          mine = (await commit(() => fx.newLogin())).user;
        });
        expect(mine).toBeTruthy();

        const remaining = await db.query<{ id: string }>(
          "SELECT id FROM auth.users WHERE id = ANY($1::uuid[])",
          [[mine, other]],
        );

        expect(remaining.rows).toEqual([{ id: other }]);
      } finally {
        await db.query("DELETE FROM auth.users WHERE id = $1", [other]);
      }
    });

    it("two gifts at once for one linked Party without a donor: one donor relationship and one donor membership", () =>
      committed(async (fx) => {
        const { login, e1, e2 } = await commit(async () => {
          const l = await fx.newLogin({
            link: true,
            partyName: "Linked Party",
          });

          const a = await giftIntake(db, fx.A, {
            actor: { user: l.user, email: l.email, confirmed: true },
          });

          const b = await giftIntake(db, fx.A, {
            actor: { user: l.user, email: l.email, confirmed: true },
          });

          return {
            login: l,
            e1: await storedPayment(fx, a),
            e2: await storedPayment(fx, b),
          };
        });

        const s1 = await openSession();
        const s2 = await openSession();
        const first = await coreIn(s1, fx.A.tenant, e1.id);
        const second = settle(coreIn(s2, fx.A.tenant, e2.id));
        await waitsOn(await pid(s2), await pid(s1));
        await s1.query("COMMIT");
        const done = await second;
        await s2.query("COMMIT");
        expect("value" in done && readRow(done.value).donor_id).toBe(
          first.donor_id,
        );
        const rows = await identityRows(db, fx.A.tenant);
        expect(
          rows.donors.filter((d) => d.party_id === login.party),
        ).toHaveLength(1);
        expect(
          rows.memberships.filter(
            (m) => m.user_id === login.user && m.role === "donor",
          ),
        ).toHaveLength(1);
      }));

    async function heldGiftCommitted(fx: SessionFixture, reasons = 1) {
      return await commit(async () => {
        const lines = [];

        for (let i = 0; i < reasons; i += 1) {
          lines.push({
            missionary: await worker(db, fx.A, "restricted"),
            amount: 5000,
          });
        }

        if (reasons > 1) {
          await role(db, null);
          await db.query(
            "INSERT INTO public.contribution_approval_policies (tenant_id, large_gift_threshold_cents) VALUES ($1, 1) ON CONFLICT (tenant_id) DO UPDATE SET large_gift_threshold_cents = 1",
            [fx.A.tenant],
          );
        }

        const intake = await giftIntake(db, fx.A, { lines });
        await pay(db, intake);
        const gift = readStagedGift(await giftOf(db, intake.donationId));

        return {
          gift,
          holds: await holdsOf(db, gift.id),
          finance: await fx.newStaff("finance"),
        };
      });
    }

    async function resolveIn(
      s: Client,
      fx: Fixture,
      who: Awaited<ReturnType<typeof staff>>,
      holdId: string,
    ) {
      await s.query("BEGIN");
      await s.query(
        `SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)`,
        [
          JSON.stringify({
            sub: who.user,
            role: "authenticated",
            session_id: await createProviderSession(s, who.user),
          }),
          JSON.stringify({
            "x-asym-tenant": fx.A.tenant,
            "x-asym-assignment": who.assignment,
          }),
        ],
      );
      await s.query("SET LOCAL ROLE authenticated");

      return readCommand(
        (
          await s.query(
            "SELECT public.resolve_gift_hold($1, $2, 'Reviewed the gift') AS r",
            [fx.A.tenant, holdId],
          )
        ).rows[0],
      );
    }

    async function promoteIn(s: Client, giftId: string) {
      await s.query("BEGIN");
      await s.query(
        "UPDATE public.staged_gifts SET status = 'posted' WHERE id = $1",
        [giftId],
      );
    }

    it("AL-2681 WP8b fix round R8: two first gifts of one unlinked login at once, each session holding its own intake before either takes the Party writer's lock: one Party and one donor, the second waits on the writer and is given the first's donor", () =>
      committed(async (fx) => {
        const { login, a, b, e1, e2 } = await commit(async () => {
          const l = await fx.newLogin();

          const x = await giftIntake(db, fx.A, {
            actor: { user: l.user, email: l.email, confirmed: true },
          });

          const y = await giftIntake(db, fx.A, {
            actor: { user: l.user, email: l.email, confirmed: true },
          });

          return {
            login: l,
            a: x,
            b: y,
            e1: await storedPayment(fx, x),
            e2: await storedPayment(fx, y),
          };
        });

        const holdOwnIntake = async (s: Client, donationId: string) => {
          await s.query("BEGIN");
          await s.query("SET LOCAL lock_timeout = '10s'");
          await s.query("SET LOCAL statement_timeout = '20s'");
          await s.query(
            "SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE",
            [donationId],
          );
        };

        const applyHeld = async (s: Client, eventId: string) => {
          await s.query("SET LOCAL ROLE tenant_guard");
          await s.query("SELECT tenant_guard.enter($1)", [fx.A.tenant]);

          return readCommand(
            (
              await s.query(
                "SELECT tenant_guard.money_apply_payment_event($1) AS r",
                [eventId],
              )
            ).rows[0],
          );
        };

        const s1 = await openSession();
        const s2 = await openSession();
        await holdOwnIntake(s1, a.donationId);
        await holdOwnIntake(s2, b.donationId);
        const first = await applyHeld(s1, e1.id);
        const second = settle(applyHeld(s2, e2.id));
        await waitsOn(await pid(s2), await pid(s1));
        await s1.query("COMMIT");
        const done = await second;
        await s2.query("COMMIT");
        expect("value" in done && readRow(done.value).donor_id).toBe(
          first.donor_id,
        );
        await role(db, null);

        const gifts = readRows(
          (
            await db.query(
              "SELECT id, donor_id FROM public.donations WHERE id = ANY($1::uuid[]) ORDER BY id",
              [[a.donationId, b.donationId]],
            )
          ).rows,
        );

        expect(gifts).toHaveLength(2);
        const [giftA, giftB] = gifts;
        assert.isDefined(giftA);
        assert.isDefined(giftB);
        expect(giftA.donor_id).not.toBeNull();
        expect(giftB.donor_id).toBe(giftA.donor_id);

        const parties = readRows(
          (
            await db.query(
              "SELECT DISTINCT party_id FROM public.donors WHERE tenant_id = $1 AND id IN (SELECT donor_id FROM public.donations WHERE id = ANY($2::uuid[]))",
              [fx.A.tenant, [a.donationId, b.donationId]],
            )
          ).rows,
        );

        expect(parties).toHaveLength(1);
        const [sharedParty] = parties;
        assert.isDefined(sharedParty);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.donors WHERE tenant_id = $1 AND party_id = $2",
                  [fx.A.tenant, sharedParty.party_id],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(1);
        expect(login.user).toBeTruthy();
      }));

    it("addendum C6 a: two Party writers of one login at once, neither holding a lock of its own: donor_party_for_insert's own lock makes the second wait and name the first's Party, so the login has one Party and one donor (D-18, AL-2678 WP5-Expand: the first writer ties the login to its Party with an account link, never donors.profile_id, and the second names that linked Party)", () =>
      committed(async (fx) => {
        const login = await commit(() => fx.newLogin());
        const s1 = await opened();
        const s2 = await opened();

        const limited = async (s: Client) => {
          await s.query("BEGIN");
          await s.query("SET LOCAL lock_timeout = '10s'");
          await s.query("SET LOCAL statement_timeout = '20s'");
        };

        const partyFor = (s: Client) =>
          s
            .query(
              "SELECT public.donor_party_for_insert($1, $2, 'Dana Writer', $3) AS party",
              [fx.A.tenant, login.user, login.email],
            )
            .then((r) => readText(readRow(r.rows[0]).party));

        await limited(s1);
        await limited(s2);
        const first = await partyFor(s1);
        await s1.query(
          "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Dana Writer')",
          [fx.A.tenant, first],
        );
        await s1.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [fx.A.tenant, login.user, first],
        );
        const second = settle(partyFor(s2));
        await waitsOn(pidOf(s2), pidOf(s1));
        await s1.query("COMMIT");
        const named = await second;
        await s2.query("value" in named ? "COMMIT" : "ROLLBACK");
        expect("value" in named ? named.value : named.error).toBe(first);
        await role(db, null);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.donors d JOIN public.account_links al ON al.tenant_id = d.tenant_id AND al.party_id = d.party_id WHERE d.tenant_id = $1 AND al.user_id = $2",
                  [fx.A.tenant, login.user],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(1);
      }));

    it("resolution against promotion: a promotion that waits on a resolution in flight is refused while another hold stays open, and refused again when the resolution rolls back", () =>
      committed(async (fx) => {
        const { gift, holds, finance } = await heldGiftCommitted(fx, 2);
        expect(holds).toHaveLength(2);
        const s1 = await openSession();
        const s2 = await openSession();
        await resolveIn(s1, fx, finance, readRowId(holds[0]));
        const promotion = settle(promoteIn(s2, readStagedGift(gift).id));
        await waitsOn(await pid(s2), await pid(s1));
        await s1.query("COMMIT");
        const refused = await promotion;
        await s2.query("ROLLBACK");
        expect("error" in refused && refusalDetails(refused.error)).toEqual([
          "23514",
          "staged_gift_held",
        ]);
        await resolveIn(s1, fx, finance, readRowId(holds[1]));
        const second = settle(promoteIn(s2, readStagedGift(gift).id));
        await waitsOn(await pid(s2), await pid(s1));
        await s1.query("ROLLBACK");
        const again = await second;
        await s2.query("ROLLBACK");
        expect("error" in again && refusalDetails(again.error)).toEqual([
          "23514",
          "staged_gift_held",
        ]);
        expect(
          (await holdsOf(db, readStagedGift(gift).id)).filter(
            (h) => h.resolved_at === null,
          ),
        ).toHaveLength(1);
      }));

    it("a resolution waits on a revocation of the caller's assignment in another session and is then refused 42501", () =>
      committed(async (fx) => {
        const { holds, finance } = await heldGiftCommitted(fx);
        const s1 = await openSession();
        const s2 = await openSession();
        await s1.query("BEGIN");
        await s1.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [finance.assignment],
        );

        const resolution = settle(
          resolveIn(s2, fx, finance, readRowId(holds[0])),
        );

        await waitsOn(await pid(s2), await pid(s1));
        await s1.query("COMMIT");
        const refused = await resolution;
        await s2.query("ROLLBACK");
        expect("error" in refused && readFailure(refused.error).code).toBe(
          "42501",
        );
      }));

    it("two sweeps at once abandon the intake once and write one cancel request", () =>
      committed(async (fx) => {
        const intake = await commit(async () => {
          const i = await giftIntake(db, fx.A);
          await recordReference(db, i.donationId, paymentIntent());
          await ageIntake(db, i.donationId, 8);

          return i;
        });

        const s1 = await openSession();
        const s2 = await openSession();

        const claimSweep = async (s: Client) => {
          await s.query("BEGIN");
          await s.query("SET LOCAL ROLE service_role");

          return readCommand(
            (
              await s.query("SELECT public.abandon_unpaid_intake($1) AS r", [
                intake.donationId,
              ])
            ).rows[0],
          );
        };

        const first = await claimSweep(s1);
        const second = settle(claimSweep(s2));
        await waitsOn(await pid(s2), await pid(s1));
        await s1.query("COMMIT");
        const done = await second;
        await s2.query("COMMIT");
        expect(first).toMatchObject({ outcome: "abandoned" });
        expect("value" in done && done.value).toMatchObject({
          outcome: "closed",
          status: "abandoned",
        });
        await role(db, null);

        const requests = await db.query(
          "SELECT request_kind FROM public.donation_saga_outbox WHERE donation_id = $1",
          [intake.donationId],
        );

        expect(requests.rows).toEqual([{ request_kind: "cancel_payment" }]);
      }));

    it("of two reviewers with one expected status, the second is refused 40001 once the first has moved the gift (D-18, AL-2681 WP8b PR 2a: ready_to_post is retired on line-based gifts and posted requires a posted_gifts row, so session 1 posts through approve_and_post_staged_gift while session 2 races replace_staged_gift_allocations expecting needs_review)", () =>
      committed(async (fx) => {
        const { giftId, rev, finance } = await commit(async () => {
          const intake = await giftIntake(db, fx.A, {
            lines: [{ amount: 6000 }, { amount: 4000 }],
          });

          await pay(db, intake);
          const gift = readStagedGift(await giftOf(db, intake.donationId));

          const revRow = readRow(
            (
              await db.query(
                "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                [gift.id],
              )
            ).rows[0],
          );

          const financeUser = await fx.newStaff("finance");

          return {
            giftId: gift.id,
            rev: readText(revRow.updated_at),
            finance: financeUser,
          };
        });

        const s1 = await openSession();
        const s2 = await openSession();
        const split = JSON.stringify([{ fund_id: fx.A.fund, amount: 10_000 }]);
        await s1.query("BEGIN");
        await s1.query(
          `SELECT set_config('request.jwt.claims', $1, true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              sub: finance.user,
              role: "authenticated",
              session_id: await createProviderSession(s1, finance.user),
            }),
            JSON.stringify({
              "x-asym-tenant": fx.A.tenant,
              "x-asym-assignment": finance.assignment,
            }),
          ],
        );
        await s1.query("SET LOCAL ROLE authenticated");
        await s1.query(
          "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, 'Approving staged gift before second reviewer')",
          [fx.A.tenant, giftId, rev, randomUUID()],
        );

        const second = settle(
          (async () => {
            await s2.query("BEGIN");
            await s2.query(
              "SELECT public.replace_staged_gift_allocations($1, $2, $3::jsonb, 'needs_review')",
              [fx.A.tenant, giftId, split],
            );
          })(),
        );

        await waitsOn(await pid(s2), await pid(s1));
        await s1.query("COMMIT");
        const refused = await second;
        await s2.query("ROLLBACK");
        expect("error" in refused && readFailure(refused.error).code).toBe(
          "40001",
        );
      }));

    async function cancelsOf(donationId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT id, status, park_reason, request_params ->> 'payment_intent' AS pi
             FROM public.donation_saga_outbox
            WHERE donation_id = $1 AND request_kind = 'cancel_payment'`,
            [donationId],
          )
        ).rows,
      );
    }

    it("F3: the sweep and an apply naming the intake's queued create request take the request before the intake, so neither waits on the other in a cycle (40P01 before); the sweep waits on the intake's holder and the apply on the sweep (D-18, AL-2681 issue 2857 item 12: who waits on whom is asserted)", () =>
      committed(async (fx) => {
        const { intake, event } = await commit(async () => {
          const i = await giftIntake(db, fx.A);

          const op = readRowId((await enqueue(db, fx.A, i.donationId)).rows[0]);

          await ageIntake(db, i.donationId, 8);

          const e = await storeEvent(db, fx.A, {
            pi: paymentIntent(),
            amount: i.amount,
            metadata: { asym_operation: op, asym_intake: i.donationId },
          });

          return { intake: i, event: e };
        });

        const holder = await opened();
        const sweeper = await opened();
        const applier = await opened();
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE",
          [intake.donationId],
        );
        const swept = settle(sweepIn(sweeper, intake.donationId));
        await waitsOn(pidOf(sweeper), pidOf(holder));
        const applied = settle(coreIn(applier, fx.A.tenant, event.id));
        await waitsOn(pidOf(applier), pidOf(sweeper));
        await holder.query("ROLLBACK");
        const sweptResult = await swept;
        await finish(sweeper, sweptResult);
        const appliedResult = await applied;
        await finish(applier, appliedResult);

        const abandoned: unknown = expect.objectContaining({
          outcome: "abandoned",
        });

        const appliedValue: unknown = expect.any(Object);

        expect([sweptResult, appliedResult]).toEqual([
          { value: abandoned },
          { value: appliedValue },
        ]);
      }));

    it("F3 and F4: a worker's claim of the queued create request between the sweep's read and its write: the sweep waits for the request, then answers in_flight and closes nothing (23514 provider_request_bad_move before)", () =>
      committed(async (fx) => {
        const { intake, op } = await commit(async () => {
          const i = await giftIntake(db, fx.A);

          const o = readRowId((await enqueue(db, fx.A, i.donationId)).rows[0]);

          await ageIntake(db, i.donationId, 8);

          return { intake: i, op: o };
        });

        const claimer = await opened();
        const sweeper = await opened();
        await claimer.query("BEGIN");
        await expect(claim(claimer, op)).resolves.toMatchObject({
          outcome: "claimed",
        });
        const swept = settle(sweepIn(sweeper, intake.donationId));
        await waitsOn(pidOf(sweeper), pidOf(claimer));
        await claimer.query("COMMIT");
        const done = await swept;
        await finish(sweeper, done);

        const inFlight: unknown = expect.objectContaining({
          outcome: "in_flight",
          donation_id: intake.donationId,
        });

        expect(done).toEqual({
          value: inFlight,
        });
        await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject({
          status: "pending",
          abandoned_by: null,
        });
        await expect(requestRow(db, op)).resolves.toMatchObject({
          status: "sending",
        });
      }));

    it("F4: the sweep and the create request's result at once: an intake the sweep closes never holds a PaymentIntent without a cancel request for it", () =>
      committed(async (fx) => {
        const { intake, op } = await commit(async () => {
          const i = await giftIntake(db, fx.A);

          const o = readRowId((await enqueue(db, fx.A, i.donationId)).rows[0]);

          await claim(db, o);
          await ageIntake(db, i.donationId, 8);

          return { intake: i, op: o };
        });

        const sweeper = await opened();
        const recorder = await opened();
        const first = await sweepIn(sweeper, intake.donationId);
        const pi = paymentIntent();

        const recorded = settle(
          (async () => {
            await recorder.query("BEGIN");

            return await report(recorder, op, 1, {
              result: "succeeded",
              provider_object_id: pi,
            });
          })(),
        );

        await settledOrWaiting(recorded, pidOf(recorder));
        await sweeper.query("COMMIT");
        const done = await recorded;
        await finish(recorder, done);

        const second = await commit(async () => {
          await db.query(
            "SELECT set_config('app.current_tenant_id', '', true)",
          );
          await role(db, "service_role");

          const r = readCommand(
            (
              await db.query("SELECT public.abandon_unpaid_intake($1) AS r", [
                intake.donationId,
              ])
            ).rows[0],
          );

          await role(db, null);

          return r;
        });

        expect(first).toMatchObject({ outcome: "in_flight" });
        expect(second).toMatchObject({ outcome: "abandoned" });
        const row = await intakeRow(db, intake.donationId);
        expect(row).toMatchObject({
          status: "abandoned",
          stripe_payment_intent_id: pi,
        });
        await expect(cancelsOf(intake.donationId)).resolves.toEqual([
          expect.objectContaining({ status: "queued", pi }),
        ]);
      }));

    it("F3: a worker's claim of the queued cancel between the paid apply's read and its write: the apply waits for the request, then completes and leaves the claimed cancel alone (23514 provider_request_bad_move before)", () =>
      committed(async (fx) => {
        const { intake, cancel, event } = await commit(async () => {
          const i = await giftIntake(db, fx.A);
          const pi = paymentIntent();
          await recordReference(db, i.donationId, pi);
          await ageIntake(db, i.donationId, 8);
          await db.query(
            "SELECT set_config('app.current_tenant_id', '', true)",
          );
          await role(db, "service_role");

          const swept = readCommand(
            (
              await db.query("SELECT public.abandon_unpaid_intake($1) AS r", [
                i.donationId,
              ])
            ).rows[0],
          );

          await role(db, null);
          const e = await storeEvent(db, fx.A, { pi, amount: i.amount });

          return {
            intake: i,
            cancel: readText(swept.cancel_operation_id),
            event: e,
          };
        });

        const claimer = await opened();
        const applier = await opened();
        await claimer.query("BEGIN");
        await expect(claim(claimer, cancel)).resolves.toMatchObject({
          outcome: "claimed",
        });
        const applied = settle(coreIn(applier, fx.A.tenant, event.id));
        await waitsOn(pidOf(applier), pidOf(claimer));
        await claimer.query("COMMIT");
        const done = await applied;
        await finish(applier, done);

        const completed: unknown = expect.objectContaining({
          outcome: "applied",
          status: "completed",
        });

        expect(done).toEqual({
          value: completed,
        });
        await expect(requestRow(db, cancel)).resolves.toMatchObject({
          status: "sending",
        });
        await expect(giftOf(db, intake.donationId)).resolves.toBeDefined();
      }));

    it("F3: the paid apply on a swept intake and the cancel's result at once both finish (a guard of the order: the apply takes the cancel before the intake, the result takes it first too)", () =>
      committed(async (fx) => {
        const { intake, cancel, event } = await commit(async () => {
          const i = await giftIntake(db, fx.A);
          const pi = paymentIntent();
          await recordReference(db, i.donationId, pi);
          await ageIntake(db, i.donationId, 8);
          await db.query(
            "SELECT set_config('app.current_tenant_id', '', true)",
          );
          await role(db, "service_role");

          const swept = readCommand(
            (
              await db.query("SELECT public.abandon_unpaid_intake($1) AS r", [
                i.donationId,
              ])
            ).rows[0],
          );

          await role(db, null);
          await claim(db, readText(swept.cancel_operation_id));
          const e = await storeEvent(db, fx.A, { pi, amount: i.amount });

          return {
            intake: i,
            cancel: readText(swept.cancel_operation_id),
            event: e,
          };
        });

        const recorder = await opened();
        const applier = await opened();
        await recorder.query("BEGIN");

        const recorded = await report(recorder, cancel, 1, {
          result: "refused",
          error_code: "payment_intent_unexpected_state",
        });

        const applied = settle(coreIn(applier, fx.A.tenant, event.id));
        await settledOrWaiting(applied, pidOf(applier));
        await recorder.query("COMMIT");
        const done = await applied;
        await finish(applier, done);
        const recordedOutcome: unknown = expect.any(String);

        expect(recorded).toMatchObject({ outcome: recordedOutcome });

        const appliedOutcome: unknown = expect.objectContaining({
          outcome: "applied",
        });

        expect(done).toEqual({
          value: appliedOutcome,
        });
        await expect(giftOf(db, intake.donationId)).resolves.toBeDefined();
      }));

    it("F3: a worker's claim landing between the disconnect's read of its waiting requests and its parking of them: the disconnect parks only the requests it locked and commits (23514 provider_request_bad_move before) (D-18, AL-2681 PR 2b, issue 2857 item 18: the claim takes the binding FOR SHARE, so it waits for the disconnect and is refused binding_inactive; the disconnect parks the request it locked, and the claimed one, reported after the disconnect read, stays retry_wait and is never sent on the closed account)", () =>
      committed(async (fx) => {
        const { queued, known, eventId } = await commit(async () => {
          const x = await giftIntake(db, fx.A);

          const q = readRowId((await enqueue(db, fx.A, x.donationId)).rows[0]);

          const y = await giftIntake(db, fx.A);

          const k = readRowId((await enqueue(db, fx.A, y.donationId)).rows[0]);

          await claim(db, k);

          return {
            queued: q,
            known: k,
            eventId: await accountClosedEvent(db, fx.A),
          };
        });

        const holder = await opened();
        const closer = await opened();
        const claimer = await opened();
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM public.donation_saga_outbox WHERE id = $1 FOR NO KEY UPDATE",
          [queued],
        );
        const closing = settle(closeIn(closer, eventId));
        await waitsOn(pidOf(closer), pidOf(holder));
        await commit(async () => {
          await report(db, known, 1, {
            result: "not_performed",
            retry_delay_seconds: 30,
            error_code: "stripe_rate_limited",
          });
          await makeDue(db, known);
        });
        await claimer.query("BEGIN");
        const claiming = settle(claim(claimer, known));
        await waitsOn(pidOf(claimer), pidOf(closer));
        await holder.query("ROLLBACK");
        const done = await closing;
        await finish(closer, done);
        const claimed = await claiming;
        await claimer.query("COMMIT");

        const disconnected: unknown = expect.objectContaining({
          outcome: "applied",
          status: "disconnected",
        });

        expect(done).toEqual({
          value: disconnected,
        });

        const inactiveBinding: unknown = expect.objectContaining({
          outcome: "binding_inactive",
        });

        expect(claimed).toEqual({
          value: inactiveBinding,
        });
        await expect(requestRow(db, queued)).resolves.toMatchObject({
          status: "parked",
          park_reason: "binding_disconnected",
        });
        await expect(requestRow(db, known)).resolves.toMatchObject({
          status: "retry_wait",
          park_reason: null,
        });
      }));

    it("F3: a sweep's cancel and a disconnect at once: the cancel ends parked and linked to the disconnect task, never left queued on a closed account", () =>
      committed(async (fx) => {
        const { intake, eventId } = await commit(async () => {
          const i = await giftIntake(db, fx.A);
          await recordReference(db, i.donationId, paymentIntent());
          await ageIntake(db, i.donationId, 8);

          return { intake: i, eventId: await accountClosedEvent(db, fx.A) };
        });

        const sweeper = await opened();
        const closer = await opened();
        const swept = await sweepIn(sweeper, intake.donationId);
        const closing = settle(closeIn(closer, eventId));
        await settledOrWaiting(closing, pidOf(closer));
        await sweeper.query("COMMIT");
        const done = await closing;
        await finish(closer, done);
        expect(swept).toMatchObject({ outcome: "abandoned" });

        const disconnectedAfterSweep: unknown = expect.objectContaining({
          outcome: "applied",
          status: "disconnected",
        });

        expect(done).toEqual({
          value: disconnectedAfterSweep,
        });
        const cancels = await cancelsOf(intake.donationId);
        expect(cancels).toEqual([
          expect.objectContaining({
            status: "parked",
            park_reason: "binding_disconnected",
          }),
        ]);

        const links = await db.query(
          `SELECT t.issue_type, l.relationship
             FROM public.mission_control_task_links AS l
             JOIN public.mission_control_tasks AS t ON t.id = l.task_id AND t.tenant_id = l.tenant_id
            WHERE l.record_type = 'donation_saga_outbox' AND l.record_id = $1`,
          [readRowId(cancels[0])],
        );

        expect(links.rows).toEqual([
          {
            issue_type: "payment_account_disconnected",
            relationship: "provider_request_parked_disconnected",
          },
        ]);
      }));

    it("issue 2857 item 15: the enqueue takes the intake's binding before the intake: while another session holds the binding, the waiting enqueue holds no lock on the intake", () =>
      committed(async (fx) => {
        const intake = await commit(() => giftIntake(db, fx.A));
        const holder = await opened();
        const enqueuer = await opened();
        const prober = await opened();
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM public.payment_account_bindings WHERE id = $1 FOR NO KEY UPDATE",
          [fx.A.binding],
        );

        const enqueued = settle(
          (async () => {
            await enqueuer.query("BEGIN");
            await enqueuer.query("SET LOCAL ROLE tenant_guard");
            await enqueuer.query("SELECT tenant_guard.enter($1)", [
              fx.A.tenant,
            ]);

            return readRow(
              (
                await enqueuer.query(
                  "SELECT tenant_guard.money_enqueue_payment_request($1) AS r",
                  [intake.donationId],
                )
              ).rows[0],
            ).r;
          })(),
        );

        await waitsOn(pidOf(enqueuer), pidOf(holder));
        await prober.query("BEGIN");

        let probe: unknown;

        try {
          const res = await prober.query(
            "SELECT id FROM public.donations WHERE id = $1 FOR UPDATE NOWAIT",
            [intake.donationId],
          );

          probe =
            readRows(res.rows)[0]?.id === intake.donationId ? "free" : "no row";
        } catch (error) {
          probe = readRow(error).code;
        }

        await prober.query("ROLLBACK");
        await holder.query("ROLLBACK");
        const done = await enqueued;
        await finish(enqueuer, done);
        expect(probe).toBe("free");
        expect("value" in done).toBe(true);
      }));

    it("F9: two first writes of the large-gift threshold at once: the second records the first's value as the one it replaced", () =>
      committed(async (fx) => {
        const admin = await commit(async () => {
          await db.query(
            "DELETE FROM public.contribution_approval_policies WHERE tenant_id = $1",
            [fx.A.tenant],
          );

          return await fx.newStaff("admin");
        });

        const setIn = async (s: Client, cents: number) => {
          await s.query("BEGIN");
          await s.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true),
                    set_config('app.current_tenant_id', '', true)`,
            [
              JSON.stringify({
                sub: admin.user,
                role: "authenticated",
                session_id: await createProviderSession(s, admin.user),
              }),
              JSON.stringify({
                "x-asym-tenant": admin.tenant,
                "x-asym-assignment": admin.assignment,
              }),
            ],
          );
          await s.query("SET LOCAL ROLE authenticated");

          return readCommand(
            (
              await s.query(
                "SELECT public.set_large_gift_threshold($1, $2, 'the first threshold') AS r",
                [fx.A.tenant, cents],
              )
            ).rows[0],
          );
        };

        const s1 = await opened();
        const s2 = await opened();
        await setIn(s1, 10_000);
        const second = settle(setIn(s2, 25_000));
        await waitsOn(pidOf(s2), pidOf(s1));
        await s1.query("COMMIT");
        const done = await second;
        await finish(s2, done);
        expect("value" in done).toBe(true);
        await role(db, null);

        const audits = await db.query(
          `SELECT details ->> 'before' AS before, details ->> 'after' AS after
             FROM public.audit_logs
            WHERE tenant_id = $1 AND action = 'large_gift_threshold_set'
            ORDER BY created_at, id`,
          [fx.A.tenant],
        );

        expect(audits.rows).toEqual([
          { before: null, after: "10000" },
          { before: "10000", after: "25000" },
        ]);
      }));
  },
);
