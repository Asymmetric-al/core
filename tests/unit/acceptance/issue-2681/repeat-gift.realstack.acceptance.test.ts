import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { attempt, claim } from "./wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  begin,
  beginArgs,
  begun,
  blockedBy,
  guestContact,
  inTx,
  intakeCounts,
  launch,
  paymentIntent,
  person,
  pidOf,
  recordReference,
  rest2aWorld,
  role,
  said,
  storeEvent,
  twoSessions,
  work,
  type GiftRequest,
  type Outcome,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type World = Awaited<ReturnType<typeof rest2aWorld>>;
type Side = World["A"];

const CHECK =
  "SELECT public.check_signed_in_repeat_gift($1, $2, $3, $4::jsonb, $5, $6::uuid, $7::jsonb) AS r";
const CHECKED =
  "SELECT public.begin_checked_line_gift($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::uuid, $12) AS r";

const AMOUNT = 5000;
const seconds = () => Math.floor(Date.now() / 1000);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 issue 2857 item 61: the signed-in repeat-gift check (real stack, every test rolled back unless it says two sessions)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    function signed(
      host: string,
      fund: string,
      login: { user: string; email: string },
      over: Partial<GiftRequest> = {},
    ): GiftRequest {
      return {
        host,
        surface: "donor_account",
        key: randomUUID(),
        lines: [{ fund, amount: AMOUNT }],
        contact: { email: login.email },
        actor: {
          user_id: login.user,
          email: login.email,
          email_confirmed: true,
        },
        ...over,
      };
    }

    async function asService(
      client: pg.Client,
      sql: string,
      params: unknown[],
    ) {
      await role(client, null);
      await client.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(client, "service_role");
      const a = await attempt(client, sql, params);
      await role(client, null);
      return a;
    }

    const checkArgs = (r: GiftRequest, provider: unknown = {}) => {
      const a = beginArgs(r);
      return [
        a[0],
        a[1],
        a[2],
        a[3],
        a[4],
        (r.actor as { user_id: string }).user_id,
        JSON.stringify(provider),
      ];
    };

    const answer = (a: Awaited<ReturnType<typeof asService>>) => {
      if (!a.ok) throw new Error(`refused: ${a.code} ${a.message}`);
      return a.rows[0]!.r as Outcome;
    };
    const refusal = (a: Awaited<ReturnType<typeof asService>>) =>
      a.ok ? "answered" : `${a.code} ${a.message}`;

    const check = async (
      client: pg.Client,
      r: GiftRequest,
      provider: unknown = {},
    ) => answer(await asService(client, CHECK, checkArgs(r, provider)));

    const checked = (client: pg.Client, r: GiftRequest, decision: string) =>
      asService(client, CHECKED, [...beginArgs(r), decision]);

    async function prior(
      client: pg.Client,
      side: Side,
      r: GiftRequest,
      effect: "succeeded" | "processing" | "payment_failed" | null,
      agoSeconds = 300,
    ) {
      const g = begun(await begin(client, { ...r, key: randomUUID() }));
      const pi = paymentIntent();
      await recordReference(client, g.donation_id, pi);
      if (effect)
        await work(
          client,
          (
            await storeEvent(client, side, {
              type: `payment_intent.${effect}`,
              pi,
              amount: g.amount,
              created: seconds() - agoSeconds,
            })
          ).id,
        );
      return { ...g, pi };
    }

    async function pauseRow(client: pg.Client, tenant: string) {
      await role(client, null);
      return (
        await client.query(
          "SELECT outcome, prior_donation_id, actor_user_id FROM public.signed_in_repeat_checks WHERE tenant_id = $1",
          [tenant],
        )
      ).rows as Array<Record<string, unknown>>;
    }

    async function repeatAudits(client: pg.Client, tenant: string) {
      await role(client, null);
      return (
        await client.query(
          `SELECT resource_id, user_id, details FROM public.audit_logs
            WHERE tenant_id = $1 AND action = 'gift_repeat_checked' ORDER BY created_at, id`,
          [tenant],
        )
      ).rows as Array<{
        resource_id: string;
        user_id: string;
        details: Record<string, unknown>;
      }>;
    }

    it("with no gift of this login the check is clear and stores nothing; a key that already began a gift answers existing", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await person(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        expect(await check(db, r)).toEqual({ state: "clear" });
        expect(await pauseRow(db, w.A.tenant)).toEqual([]);
        begun(await begin(db, r));
        expect(await check(db, r)).toEqual({ state: "existing" });
      }));

    it("a gift of this login paid five minutes ago with the same lines pauses: paid, its amount and age, and nothing that names a gift, a donor or a Party", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await person(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const paid = await prior(db, w.A, r, "succeeded", 300);
        const paused = await check(db, r);
        expect(paused).toMatchObject({
          state: "paused",
          outcome: "match_found",
          prior_state: "paid",
          prior_amount: AMOUNT,
          prior_currency: "usd",
          minutes_ago: 5,
        });
        expect(Object.keys(paused).sort()).toEqual(
          [
            "expires_at",
            "minutes_ago",
            "outcome",
            "prior_amount",
            "prior_currency",
            "prior_state",
            "state",
          ].sort(),
        );
        expect(await pauseRow(db, w.A.tenant)).toEqual([
          {
            outcome: "match_found",
            prior_donation_id: paid.donation_id,
            actor_user_id: login.user,
          },
        ]);
      }));

    it("the window is 15 minutes inclusive: paid 14:59 ago pauses, 15:01 ago is clear; a processing gift pauses as processing", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const inside = await person(db, w.A);
        const r1 = signed(w.hostsA.home, w.A.fund, inside);
        await prior(db, w.A, r1, "succeeded", 899);
        expect(await check(db, r1)).toMatchObject({ prior_state: "paid" });

        const outside = await person(db, w.A);
        const r2 = signed(w.hostsA.home, w.A.fund, outside);
        await prior(db, w.A, r2, "succeeded", 901);
        expect(await check(db, r2)).toEqual({ state: "clear" });

        const processing = await person(db, w.A);
        const r3 = signed(w.hostsA.home, w.A.fund, processing);
        await prior(db, w.A, r3, "processing", 60);
        expect(await check(db, r3)).toMatchObject({
          outcome: "match_found",
          prior_state: "processing",
        });
      }));

    it("other lines, another login, another organization and a guest who typed the same address are never matched", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await person(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        await prior(db, w.A, r, "succeeded", 60);
        expect(
          await check(db, {
            ...r,
            lines: [{ fund: w.A.fund, amount: AMOUNT + 1 }],
          }),
        ).toEqual({ state: "clear" });
        const other = await person(db, w.A);
        expect(await check(db, signed(w.hostsA.home, w.A.fund, other))).toEqual(
          {
            state: "clear",
          },
        );
        expect(await check(db, signed(w.hostsB.home, w.B.fund, login))).toEqual(
          {
            state: "clear",
          },
        );

        const typed = await person(db, w.A);
        const guest = begun(
          await begin(db, {
            host: w.hostsA.site,
            lines: [{ fund: w.A.fund, amount: AMOUNT }],
            contact: { ...guestContact(), email: typed.email },
          }),
        );
        const pi = paymentIntent();
        await recordReference(db, guest.donation_id, pi);
        await work(
          db,
          (
            await storeEvent(db, w.A, {
              type: "payment_intent.succeeded",
              pi,
              amount: guest.amount,
            })
          ).id,
        );
        expect(await check(db, signed(w.hostsA.home, w.A.fund, typed))).toEqual(
          {
            state: "clear",
          },
        );
      }));

    it("a linked login is matched by its one donor; two donors on its Party make the check uncertain", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const linked = await person(db, w.A, { link: true, donor: true });
        const r = signed(w.hostsA.home, w.A.fund, linked);
        await prior(db, w.A, r, "succeeded", 120);
        expect(await check(db, r)).toMatchObject({ prior_state: "paid" });

        await role(db, null);
        await db.query(
          "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Second Donor')",
          [w.A.tenant, linked.party],
        );
        expect(await check(db, { ...r, key: randomUUID() })).toMatchObject({
          state: "paused",
          outcome: "check_unavailable",
          reason: "multiple_donors",
        });
      }));

    it("ruling A: an unlinked login's settled gift is matched by the actor on its sealed contact row, for that login only", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const unlinked = await person(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, unlinked);
        const paid = await prior(db, w.A, r, "succeeded", 120);
        await role(db, null);
        const settled = (
          await db.query(
            "SELECT donor_id FROM public.donations WHERE id = $1",
            [paid.donation_id],
          )
        ).rows[0].donor_id;
        expect(settled).not.toBeNull();
        expect(await check(db, r)).toMatchObject({ prior_state: "paid" });
        const someoneElse = await person(db, w.A);
        expect(
          await check(db, signed(w.hostsA.home, w.A.fund, someoneElse)),
        ).toEqual({ state: "clear" });
      }));

    it("a PaymentIntent Core has not settled is read at the provider: the first call names it and writes nothing; the reading decides", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await person(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const open = await prior(db, w.A, r, null);
        const asked = await check(db, r);
        expect(asked).toEqual({
          state: "needs_provider",
          reads: [{ payment_intent: open.pi, account: w.A.account }],
        });
        expect(await pauseRow(db, w.A.tenant)).toEqual([]);
        const reading = (
          status: string,
          over: Record<string, unknown> = {},
        ) => ({
          [open.pi]: {
            id: open.pi,
            status,
            amount: AMOUNT,
            currency: "usd",
            livemode: false,
            ...over,
          },
        });
        expect(await check(db, r, reading("succeeded"))).toMatchObject({
          outcome: "match_found",
          prior_state: "paid",
        });
        for (const unclear of [
          reading("requires_action"),
          reading("requires_confirmation"),
          reading("succeeded", { amount: AMOUNT + 1 }),
          reading("succeeded", { livemode: true }),
          { [open.pi]: { fault: true } },
        ])
          expect(
            await check(db, { ...r, key: randomUUID() }, unclear),
          ).toMatchObject({ outcome: "check_unavailable" });
        for (const none of [
          reading("requires_payment_method"),
          reading("canceled"),
        ])
          expect(await check(db, { ...r, key: randomUUID() }, none)).toEqual({
            state: "clear",
          });
      }));

    it("a declined gift is read at the provider and, declined there too, never prompts; a gift whose first send's outcome is unknown is uncertain; a request never sent is not", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const declined = await person(db, w.A);
        const rd = signed(w.hostsA.home, w.A.fund, declined);
        const d = await prior(db, w.A, rd, "payment_failed", 60);
        expect(await check(db, rd)).toMatchObject({ state: "needs_provider" });
        expect(
          await check(db, rd, {
            [d.pi]: {
              id: d.pi,
              status: "requires_payment_method",
              amount: AMOUNT,
              currency: "usd",
              livemode: false,
            },
          }),
        ).toEqual({ state: "clear" });

        const queued = await person(db, w.A);
        const rq = signed(w.hostsA.home, w.A.fund, queued);
        const q = begun(await begin(db, { ...rq, key: randomUUID() }));
        expect(await check(db, rq)).toEqual({ state: "clear" });
        await claim(db, q.operation_id);
        expect(await check(db, rq)).toMatchObject({
          outcome: "check_unavailable",
          reason: "send_unknown",
        });
      }));

    it("Continue: confirmed_repeat begins the gift with one audit row naming the verified prior gift and removes the pause; clear audits clear; confirmed_unchecked answers an uncertain check", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await person(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const paid = await prior(db, w.A, r, "succeeded", 60);
        await check(db, r);
        const made = answer(await checked(db, r, "confirmed_repeat"));
        expect(made).toMatchObject({ outcome: "created" });
        expect(await pauseRow(db, w.A.tenant)).toEqual([]);

        const fresh = await person(db, w.A);
        const rc = signed(w.hostsA.home, w.A.fund, fresh);
        const clear = answer(await checked(db, rc, "clear"));

        const unsure = await person(db, w.A);
        const ru = signed(w.hostsA.home, w.A.fund, unsure);
        const u = begun(await begin(db, { ...ru, key: randomUUID() }));
        await claim(db, u.operation_id);
        expect(await check(db, ru)).toMatchObject({
          outcome: "check_unavailable",
        });
        const unchecked = answer(await checked(db, ru, "confirmed_unchecked"));

        const audits = await repeatAudits(db, w.A.tenant);
        expect(audits).toHaveLength(3);
        expect(audits).toEqual(
          expect.arrayContaining([
            {
              resource_id: made.donation_id,
              user_id: login.user,
              details: {
                repeat_check: "confirmed_repeat",
                prior_donation_id: paid.donation_id,
              },
            },
            {
              resource_id: clear.donation_id,
              user_id: fresh.user,
              details: { repeat_check: "clear", prior_donation_id: null },
            },
            {
              resource_id: unchecked.donation_id,
              user_id: unsure.user,
              details: {
                repeat_check: "confirmed_unchecked",
                prior_donation_id: null,
              },
            },
          ]),
        );
      }));

    it("a decision with no pause, another login, changed terms, the other outcome, an expired pause, or clear over a recorded match is refused with nothing written", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await person(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        await prior(db, w.A, r, "succeeded", 60);
        const counts = async () => intakeCounts(db, w.A.tenant);

        let before = await counts();
        expect(refusal(await checked(db, r, "confirmed_repeat"))).toBe(
          "22023 repeat_check_missing",
        );
        await check(db, r);
        const other = await person(db, w.A);
        for (const [decision, request, expected] of [
          [
            "confirmed_repeat",
            {
              ...r,
              actor: {
                user_id: other.user,
                email: other.email,
                email_confirmed: true,
              },
            },
            "22023 repeat_check_mismatch",
          ],
          [
            "confirmed_repeat",
            { ...r, lines: [{ fund: w.A.fund, amount: AMOUNT + 5 }] },
            "22023 repeat_check_mismatch",
          ],
          ["confirmed_unchecked", r, "22023 repeat_check_mismatch"],
          ["clear", r, "22023 repeat_check_stale"],
          ["anything", r, "22023 repeat_check_invalid"],
        ] as const)
          expect(
            refusal(await checked(db, request as GiftRequest, decision)),
          ).toBe(expected);
        expect(await counts()).toEqual(before);

        await role(db, null);
        await db.query(
          `UPDATE public.signed_in_repeat_checks
              SET checked_at = now() - interval '20 minutes', expires_at = now() - interval '11 minutes'
            WHERE tenant_id = $1`,
          [w.A.tenant],
        );
        before = await counts();
        expect(refusal(await checked(db, r, "confirmed_repeat"))).toBe(
          "22023 repeat_check_expired",
        );
        expect(await counts()).toEqual(before);
        expect(await repeatAudits(db, w.A.tenant)).toEqual([]);
      }));

    it("only service_role may call either command; no API role reads the pause table; the purge removes an expired pause", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await person(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        for (const name of ["anon", "authenticated"]) {
          await role(db, null);
          await role(db, name);
          for (const [sql, params] of [
            [CHECK, checkArgs(r)],
            [CHECKED, [...beginArgs(r), "clear"]],
            ["SELECT count(*) AS r FROM public.signed_in_repeat_checks", []],
          ] as const) {
            const a = await attempt(db, sql, [...params]);
            expect(a.ok ? "answered" : a.code).toBe("42501");
          }
          await role(db, null);
        }
        await role(db, "service_role");
        const read = await attempt(
          db,
          "SELECT count(*) AS r FROM public.signed_in_repeat_checks",
          [],
        );
        expect(read.ok ? "answered" : read.code).toBe("42501");
        await role(db, null);

        await prior(db, w.A, r, "succeeded", 60);
        await check(db, r);
        await db.query(
          `UPDATE public.signed_in_repeat_checks
              SET checked_at = now() - interval '20 minutes', expires_at = now() - interval '11 minutes'
            WHERE tenant_id = $1`,
          [w.A.tenant],
        );
        await role(db, "service_role");
        await db.query("SELECT public.purge_intake_attempts()");
        await role(db, null);
        expect(await pauseRow(db, w.A.tenant)).toEqual([]);
      }));

    const continueIn = async (
      s: pg.Client,
      r: GiftRequest,
      decision: string,
    ) => {
      await s.query("BEGIN");
      await s.query("SET LOCAL ROLE service_role");
      return launch(s, CHECKED, [...beginArgs(r), decision]);
    };

    it("two sessions, the same key in two tabs: two Continues at once begin one gift and write one audit row", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await person(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        await prior(db, fx.A, r, "succeeded", 60);
        await check(db, r);
        await role(db, null);
        await db.query("COMMIT");

        const pid2 = await pidOf(s2);
        const first = await continueIn(s1, r, "confirmed_repeat");
        const second = continueIn(s2, r, "confirmed_repeat");
        const waited = await blockedBy(db, pid2);
        await s1.query("COMMIT");
        const answer2 = await second;
        await s2.query("COMMIT");
        expect({ waited, first: said(first), second: said(answer2) }).toEqual({
          waited: true,
          first: "committed",
          second: "committed",
        });
        const outcomes = [first, answer2].map((a) =>
          a.ok ? (a.rows[0]!.r as Outcome).outcome : "refused",
        );
        expect(outcomes.sort()).toEqual(["created", "replayed"]);
        expect(await repeatAudits(db, fx.A.tenant)).toHaveLength(1);
      }));

    it("two sessions, a Continue racing a settlement: the Continue waits for the payment that settles a matching gift and then refuses repeat_check_stale", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await person(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        const pending = await prior(db, fx.A, r, null);
        const success = await storeEvent(db, fx.A, {
          type: "payment_intent.succeeded",
          pi: pending.pi,
          amount: pending.amount,
          created: seconds(),
        });
        await role(db, null);
        await db.query("COMMIT");

        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE tenant_guard");
        await s1.query("SELECT tenant_guard.enter($1::uuid)", [fx.A.tenant]);
        const settling = await launch(
          s1,
          "SELECT tenant_guard.money_apply_payment_event($1::uuid) AS r",
          [success.id],
        );
        const pid2 = await pidOf(s2);
        const racing = continueIn(s2, r, "clear");
        const waited = await blockedBy(db, pid2);
        await s1.query("COMMIT");
        const answer2 = await racing;
        await s2.query("ROLLBACK");
        expect({ waited, settled: said(settling) }).toEqual({
          waited: true,
          settled: "committed",
        });
        expect(
          answer2.ok ? "answered" : `${answer2.code} ${answer2.message}`,
        ).toBe("22023 repeat_check_stale");
      }));

    it("two sessions, the pause expiring between the check and Continue: Continue refuses repeat_check_expired, the same key checks again and then Continues once", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await person(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        await prior(db, fx.A, r, "succeeded", 60);
        await role(db, null);
        await db.query("COMMIT");

        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE service_role");
        const paused = (await s1.query(CHECK, checkArgs(r))).rows[0]
          .r as Outcome;
        await s1.query("COMMIT");
        expect(paused).toMatchObject({ outcome: "match_found" });

        await db.query(
          `UPDATE public.signed_in_repeat_checks
              SET checked_at = now() - interval '20 minutes', expires_at = now() - interval '11 minutes'
            WHERE tenant_id = $1`,
          [fx.A.tenant],
        );
        const late = await continueIn(s2, r, "confirmed_repeat");
        await s2.query("ROLLBACK");
        expect(late.ok ? "answered" : `${late.code} ${late.message}`).toBe(
          "22023 repeat_check_expired",
        );

        await s2.query("BEGIN");
        await s2.query("SET LOCAL ROLE service_role");
        await s2.query(CHECK, checkArgs(r));
        await s2.query("COMMIT");
        const again = await continueIn(s2, r, "confirmed_repeat");
        await s2.query("COMMIT");
        expect(again.ok && (again.rows[0]!.r as Outcome).outcome).toBe(
          "created",
        );
        expect(await repeatAudits(db, fx.A.tenant)).toHaveLength(1);
      }));
  },
);
