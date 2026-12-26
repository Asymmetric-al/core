import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { attempt, claim } from "./wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  compareText,
  IN_MIGRATE_JOB,
  accountClosedEvent,
  ageIntake,
  begin as beginOnHost,
  begun,
  blockedBy,
  guestContact,
  inTx,
  intakeCounts,
  launch,
  paymentIntent,
  person,
  pidOf,
  staff,
  asCaller,
  recordReference,
  rest2aWorld,
  role,
  said,
  signedInRequest,
  signedInStep,
  storeEvent,
  twoSessions,
  work,
} from "./wp8a-rest2a-harness";
import type { GiftRequest } from "./wp8a-rest2a-harness";
import { expectSecondDonorRefused } from "../shared/donor-party";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type World = Awaited<ReturnType<typeof rest2aWorld>>;

type Side = World["A"];

const CHECK =
  "SELECT public.signed_in_gift_for_fund($1::uuid, 'check', $2::jsonb) AS r";

const CHECKED =
  "SELECT public.signed_in_gift_for_fund($1::uuid, 'checked_begin', $2::jsonb) AS r";

const begin = (client: Client, r: GiftRequest) =>
  r.surface === "donor_account"
    ? signedInStep(client, r, "begin")
    : beginOnHost(client, r);

const AMOUNT = 5000;

async function eventTime(client: Client, agoSeconds = 0) {
  const clock = await client.query<{ seconds: string }>(
    "SELECT floor(extract(epoch FROM clock_timestamp()))::bigint AS seconds",
  );

  return Number(readRow(clock.rows[0]).seconds) - agoSeconds;
}

describe.skipIf(!ADMIN_URL)(
  "AL-2681 issue 2857 item 61: the signed-in repeat-gift check (real stack, every test rolled back unless it says two sessions)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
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

    async function asService(client: Client, sql: string, params: unknown[]) {
      await role(client, null);
      await client.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(client, "service_role");
      const a = await attempt(client, sql, params);
      await role(client, null);

      return a;
    }

    const checkArgs = (r: GiftRequest, provider: JsonObject = {}) => [
      r.lines[0]?.fund ?? null,
      JSON.stringify(signedInRequest(r, { provider })),
    ];

    const checkedArgs = (r: GiftRequest, decision: string) => [
      r.lines[0]?.fund ?? null,
      JSON.stringify(signedInRequest(r, { repeat_check: decision })),
    ];

    async function donorLogin(
      client: Client,
      side: Parameters<typeof person>[1],
      options: Parameters<typeof person>[2] = {},
    ) {
      const login = await person(client, side, options);
      await role(client, null);
      await client.query(
        "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true)",
        [login.user, side.tenant],
      );

      return login;
    }

    const answer = (a: Awaited<ReturnType<typeof asService>>) => {
      if (!a.ok) {
        throw new Error(`refused: ${a.code} ${a.message}`);
      }

      return readCommand(a.rows[0]);
    };

    const refusal = (a: Awaited<ReturnType<typeof asService>>) =>
      a.ok ? "answered" : `${a.code} ${a.message}`;

    const check = async (
      client: Client,
      r: GiftRequest,
      provider: JsonObject = {},
    ) => answer(await signedInStep(client, r, "check", { provider }));

    const checked = (client: Client, r: GiftRequest, decision: string) =>
      signedInStep(client, r, "checked_begin", { repeat_check: decision });

    async function prior(
      client: Client,
      side: Side,
      r: GiftRequest,
      effect: "succeeded" | "processing" | "payment_failed" | null,
      agoSeconds = 300,
    ) {
      const g = begun(await begin(client, { ...r, key: randomUUID() }));
      const pi = paymentIntent();
      await recordReference(client, g.donation_id, pi);

      if (effect) {
        await work(
          client,
          (
            await storeEvent(client, side, {
              type: `payment_intent.${effect}`,
              pi,
              amount: g.amount,
              created: await eventTime(client, agoSeconds),
            })
          ).id,
        );
      }

      return { ...g, pi };
    }

    async function pauseRow(client: Client, tenant: string) {
      await role(client, null);

      return readRows(
        (
          await client.query(
            "SELECT outcome, prior_donation_id, actor_user_id FROM public.signed_in_repeat_checks WHERE tenant_id = $1",
            [tenant],
          )
        ).rows,
      );
    }

    async function repeatAudits(client: Client, tenant: string) {
      await role(client, null);

      return readRows(
        (
          await client.query(
            `SELECT resource_id, user_id, details FROM public.audit_logs
            WHERE tenant_id = $1 AND action = 'gift_repeat_checked' ORDER BY created_at, id`,
            [tenant],
          )
        ).rows,
      ).map((row) => ({
        ...row,
        resource_id: readText(row.resource_id),
        user_id: readText(row.user_id),
        details: readRow(row.details),
      }));
    }

    it("with no gift of this login the check is clear and stores nothing; a key that already began a gift answers existing", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        await expect(check(db, r)).resolves.toEqual({ state: "clear" });
        await expect(pauseRow(db, w.A.tenant)).resolves.toEqual([]);
        begun(await begin(db, r));
        await expect(check(db, r)).resolves.toEqual({ state: "existing" });
      }));

    it("a gift of this login paid five minutes ago with the same lines pauses: paid, its amount and age, and nothing that names a gift, a donor or a Party", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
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
        await expect(pauseRow(db, w.A.tenant)).resolves.toEqual([
          {
            outcome: "match_found",
            prior_donation_id: paid.donation_id,
            actor_user_id: login.user,
          },
        ]);
      }));

    it("the window is 15 minutes, judged by the database's clock: paid 14:50 ago pauses, 15:10 ago is clear; a processing gift pauses as processing (bot round B5: each boundary case is ten seconds from the cutoff by the database's clock)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const inside = await donorLogin(db, w.A);
        const r1 = signed(w.hostsA.home, w.A.fund, inside);
        await prior(db, w.A, r1, "succeeded", 890);
        await expect(check(db, r1)).resolves.toMatchObject({
          prior_state: "paid",
          minutes_ago: 14,
        });

        const outside = await donorLogin(db, w.A);
        const r2 = signed(w.hostsA.home, w.A.fund, outside);
        await prior(db, w.A, r2, "succeeded", 910);
        await expect(check(db, r2)).resolves.toEqual({ state: "clear" });

        const processing = await donorLogin(db, w.A);
        const r3 = signed(w.hostsA.home, w.A.fund, processing);
        await prior(db, w.A, r3, "processing", 60);
        await expect(check(db, r3)).resolves.toMatchObject({
          outcome: "match_found",
          prior_state: "processing",
        });
      }));

    it("other lines, another login, another organization and a guest who typed the same address are never matched", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        await prior(db, w.A, r, "succeeded", 60);
        await expect(
          check(db, {
            ...r,
            lines: [{ fund: w.A.fund, amount: AMOUNT + 1 }],
          }),
        ).resolves.toEqual({ state: "clear" });
        const other = await donorLogin(db, w.A);
        await expect(
          check(db, signed(w.hostsA.home, w.A.fund, other)),
        ).resolves.toEqual({
          state: "clear",
        });
        await expect(
          check(db, signed(w.hostsB.home, w.B.fund, login)),
        ).resolves.toEqual({
          state: "clear",
        });

        const typed = await donorLogin(db, w.A);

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
        await expect(
          check(db, signed(w.hostsA.home, w.A.fund, typed)),
        ).resolves.toEqual({
          state: "clear",
        });
      }));

    it("a linked login still matches its donor's paid gift after a second donor is refused, even when the contact row names no login", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const linked = await donorLogin(db, w.A, { link: true, donor: true });
        const r = signed(w.hostsA.home, w.A.fund, linked);

        const earlier = await prior(
          db,
          w.A,
          {
            host: w.hostsA.site,
            key: randomUUID(),
            lines: r.lines,
            contact: guestContact(),
          },
          "succeeded",
          120,
        );

        await role(db, null);
        await db.query(
          "UPDATE public.donations SET donor_id = $2 WHERE id = $1",
          [earlier.donation_id, linked.donor],
        );
        expect(
          (
            await db.query(
              "SELECT actor_user_id FROM public.donation_intake_contacts WHERE donation_id = $1",
              [earlier.donation_id],
            )
          ).rows,
        ).toEqual([{ actor_user_id: null }]);
        await expect(check(db, r)).resolves.toMatchObject({
          prior_state: "paid",
        });

        await role(db, null);
        await expectSecondDonorRefused(db, w.A.tenant, readText(linked.party));
        await expect(
          check(db, { ...r, key: randomUUID() }),
        ).resolves.toMatchObject({
          state: "paused",
          outcome: "match_found",
          prior_state: "paid",
        });
      }));

    it("a refused second donor leaves the repeat check clear, but an intervening send makes it stale and pauses a fresh check without starting another gift", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const linked = await donorLogin(db, w.A, { link: true, donor: true });
        const r = signed(w.hostsA.home, w.A.fund, linked);
        await expect(check(db, r)).resolves.toEqual({ state: "clear" });
        await role(db, null);
        await expectSecondDonorRefused(db, w.A.tenant, readText(linked.party));
        await expect(check(db, r)).resolves.toEqual({ state: "clear" });
        const sending = begun(await begin(db, { ...r, key: randomUUID() }));
        await claim(db, sending.operation_id);
        const before = await intakeCounts(db, w.A.tenant);
        expect(refusal(await checked(db, r, "clear"))).toBe(
          "22023 repeat_check_stale",
        );
        await expect(intakeCounts(db, w.A.tenant)).resolves.toEqual(before);
        await expect(
          check(db, { ...r, key: randomUUID() }),
        ).resolves.toMatchObject({
          outcome: "check_unavailable",
          reason: "send_unknown",
        });
      }));

    it("ruling A: an unlinked login's settled gift is matched by the actor on its sealed contact row, for that login only", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const unlinked = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, unlinked);
        const paid = await prior(db, w.A, r, "succeeded", 120);
        await role(db, null);

        const settled = readRow(
          (
            await db.query(
              "SELECT donor_id FROM public.donations WHERE id = $1",
              [paid.donation_id],
            )
          ).rows[0],
        ).donor_id;

        expect(settled).not.toBeNull();
        await expect(check(db, r)).resolves.toMatchObject({
          prior_state: "paid",
        });
        const someoneElse = await donorLogin(db, w.A);
        await expect(
          check(db, signed(w.hostsA.home, w.A.fund, someoneElse)),
        ).resolves.toEqual({ state: "clear" });
      }));

    it("a PaymentIntent Core has not settled is read at the provider: the first call names it and writes nothing; the reading decides", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const open = await prior(db, w.A, r, null);
        const asked = await check(db, r);
        expect(asked).toEqual({
          state: "needs_provider",
          reads: [{ payment_intent: open.pi, account: w.A.account }],
        });
        await expect(pauseRow(db, w.A.tenant)).resolves.toEqual([]);

        const reading = (status: string, over: JsonObject = {}) => ({
          [open.pi]: {
            id: open.pi,
            status,
            amount: AMOUNT,
            currency: "usd",
            livemode: false,
            ...over,
          },
        });

        await expect(check(db, r, reading("succeeded"))).resolves.toMatchObject(
          {
            outcome: "match_found",
            prior_state: "paid",
          },
        );

        for (const unclear of [
          reading("requires_action"),
          reading("requires_confirmation"),
          reading("succeeded", { amount: AMOUNT + 1 }),
          reading("succeeded", { livemode: true }),
          { [open.pi]: { fault: true } },
        ]) {
          await expect(
            check(db, { ...r, key: randomUUID() }, unclear),
          ).resolves.toMatchObject({ outcome: "check_unavailable" });
        }

        for (const none of [
          reading("requires_payment_method"),
          reading("canceled"),
        ]) {
          await expect(
            check(db, { ...r, key: randomUUID() }, none),
          ).resolves.toEqual({
            state: "clear",
          });
        }
      }));

    it("bot round B1: a reading that matches the gift but gives no status, absent or null, is uncertain and pauses; clear on that key is then refused as stale and starts no gift", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const open = await prior(db, w.A, r, null);
        await expect(check(db, r)).resolves.toMatchObject({
          state: "needs_provider",
        });

        const base = {
          id: open.pi,
          amount: AMOUNT,
          currency: "usd",
          livemode: false,
        };

        for (const [label, reading] of [
          ["absent", base],
          ["null", { ...base, status: null }],
        ] as const) {
          const keyed = { ...r, key: randomUUID() };
          expect([
            label,
            await check(db, keyed, { [open.pi]: reading }),
          ]).toEqual([
            label,
            expect.objectContaining({
              state: "paused",
              outcome: "check_unavailable",
              reason: "provider_unresolved",
            }),
          ]);
          const before = await intakeCounts(db, w.A.tenant);
          expect([label, refusal(await checked(db, keyed, "clear"))]).toEqual([
            label,
            "22023 repeat_check_stale",
          ]);
          await expect(intakeCounts(db, w.A.tenant)).resolves.toEqual(before);
        }
      }));

    it("a declined gift is read at the provider and, declined there too, never prompts; a gift whose first send's outcome is unknown is uncertain; a request never sent is not", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const declined = await donorLogin(db, w.A);
        const rd = signed(w.hostsA.home, w.A.fund, declined);
        const d = await prior(db, w.A, rd, "payment_failed", 60);
        await expect(check(db, rd)).resolves.toMatchObject({
          state: "needs_provider",
        });
        await expect(
          check(db, rd, {
            [d.pi]: {
              id: d.pi,
              status: "requires_payment_method",
              amount: AMOUNT,
              currency: "usd",
              livemode: false,
            },
          }),
        ).resolves.toEqual({ state: "clear" });

        const queued = await donorLogin(db, w.A);
        const rq = signed(w.hostsA.home, w.A.fund, queued);
        const q = begun(await begin(db, { ...rq, key: randomUUID() }));
        await expect(check(db, rq)).resolves.toEqual({ state: "clear" });
        await claim(db, q.operation_id);
        await expect(check(db, rq)).resolves.toMatchObject({
          outcome: "check_unavailable",
          reason: "send_unknown",
        });
      }));

    it("Continue: confirmed_repeat begins the gift with one audit row naming the verified prior gift and removes the pause; clear audits clear; confirmed_unchecked answers an uncertain check", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const paid = await prior(db, w.A, r, "succeeded", 60);
        await check(db, r);
        const made = answer(await checked(db, r, "confirmed_repeat"));
        expect(made).toMatchObject({ outcome: "created" });
        await expect(pauseRow(db, w.A.tenant)).resolves.toEqual([]);

        const fresh = await donorLogin(db, w.A);
        const rc = signed(w.hostsA.home, w.A.fund, fresh);
        const clear = answer(await checked(db, rc, "clear"));

        const unsure = await donorLogin(db, w.A);
        const ru = signed(w.hostsA.home, w.A.fund, unsure);
        const u = begun(await begin(db, { ...ru, key: randomUUID() }));
        await claim(db, u.operation_id);
        await expect(check(db, ru)).resolves.toMatchObject({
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

    it("a decision with no pause, another login (whose same key is its own key, with no pause: AL-2671 fix round H2), changed terms, the other outcome, an expired pause, or clear over a recorded match is refused with nothing written", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        await prior(db, w.A, r, "succeeded", 60);
        const counts = async () => await intakeCounts(db, w.A.tenant);

        let before = await counts();
        expect(refusal(await checked(db, r, "confirmed_repeat"))).toBe(
          "22023 repeat_check_missing",
        );
        await check(db, r);
        const other = await donorLogin(db, w.A);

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
            "22023 repeat_check_missing",
          ],
          [
            "confirmed_repeat",
            { ...r, lines: [{ fund: w.A.fund, amount: AMOUNT + 5 }] },
            "22023 repeat_check_mismatch",
          ],
          ["confirmed_unchecked", r, "22023 repeat_check_mismatch"],
          ["clear", r, "22023 repeat_check_stale"],
          ["anything", r, "22023 repeat_check_invalid"],
        ] satisfies [string, GiftRequest, string][]) {
          expect(refusal(await checked(db, request, decision))).toBe(expected);
        }

        await expect(counts()).resolves.toEqual(before);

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
        await expect(counts()).resolves.toEqual(before);
        await expect(repeatAudits(db, w.A.tenant)).resolves.toEqual([]);
      }));

    it("only service_role may call either command; no API role reads the pause table; the purge removes an expired pause", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);

        for (const name of ["anon", "authenticated"]) {
          await role(db, null);
          await role(db, name);

          for (const [sql, params] of [
            [CHECK, checkArgs(r)],
            [CHECKED, checkedArgs(r, "clear")],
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
        await expect(pauseRow(db, w.A.tenant)).resolves.toEqual([]);
      }));

    const continueIn = async (s: Client, r: GiftRequest, decision: string) => {
      await s.query("BEGIN");
      await s.query("SET LOCAL ROLE service_role");

      return await launch(s, CHECKED, checkedArgs(r, decision));
    };

    it("two sessions, the same key in two tabs: two Continues at once begin one gift and write one audit row", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await donorLogin(db, fx.A);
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
          a.ok ? readText(readCommand(a.rows[0]).outcome) : "refused",
        );

        expect(outcomes.sort(compareText)).toEqual(["created", "replayed"]);
        await expect(repeatAudits(db, fx.A.tenant)).resolves.toHaveLength(1);
      }));

    it("two sessions, a Continue racing a settlement: the Continue waits for the payment that settles a matching gift and then refuses repeat_check_stale", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await donorLogin(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        const pending = await prior(db, fx.A, r, null);

        const success = await storeEvent(db, fx.A, {
          type: "payment_intent.succeeded",
          pi: pending.pi,
          amount: pending.amount,
          created: await eventTime(db),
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
        const login = await donorLogin(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        await prior(db, fx.A, r, "succeeded", 60);
        await role(db, null);
        await db.query("COMMIT");

        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE service_role");

        const paused = readCommand(
          (await s1.query(CHECK, checkArgs(r))).rows[0],
        );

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
        expect(again.ok && readCommand(again.rows[0]).outcome).toBe("created");
        await expect(repeatAudits(db, fx.A.tenant)).resolves.toHaveLength(1);
      }));

    async function staffAbandon(
      client: Client,
      _tenant: string,
      donationId: string,
    ) {
      await role(client, null);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        "UPDATE public.donations SET status = 'abandoned', abandoned_by = 'staff' WHERE id = $1",
        [donationId],
      );
      await client.query("SET LOCAL session_replication_role = origin");
    }

    async function backdate(
      client: Client,
      donationId: string,
      minutes: number,
    ) {
      await role(client, null);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        "UPDATE public.donations SET created_at = now() - make_interval(mins => $2) WHERE id = $1",
        [donationId, minutes],
      );
      await client.query("SET LOCAL session_replication_role = origin");
    }

    async function caseKinds(client: Client, donationId: string) {
      await role(client, null);

      return (
        await client.query(
          "SELECT kind FROM public.payment_event_cases WHERE donation_id = $1 ORDER BY kind",
          [donationId],
        )
      ).rows.map((r) => readText(readRow(r).kind));
    }

    it("fix round R2: a gift paid after staff abandoned it counts as paid from its payment, though it began 22 minutes ago", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const g = begun(await begin(db, { ...r, key: randomUUID() }));
        const pi = paymentIntent();
        await recordReference(db, g.donation_id, pi);
        await backdate(db, g.donation_id, 22);
        await staffAbandon(db, w.A.tenant, g.donation_id);
        await work(
          db,
          (
            await storeEvent(db, w.A, {
              type: "payment_intent.succeeded",
              pi,
              amount: g.amount,
              created: await eventTime(db, 120),
            })
          ).id,
        );
        await expect(caseKinds(db, g.donation_id)).resolves.toEqual([
          "paid_after_abandon",
        ]);
        await expect(check(db, r)).resolves.toMatchObject({
          outcome: "match_found",
          prior_state: "paid",
        });
      }));

    it("fix round R3: cancelled gifts are never read at the provider and never fill the cap", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);

        for (let n = 0; n < 4; n += 1) {
          const g = await prior(db, w.A, r, null);
          await work(
            db,
            (
              await storeEvent(db, w.A, {
                type: "payment_intent.canceled",
                pi: g.pi,
                amount: g.amount,
                created: await eventTime(db, 60),
              })
            ).id,
          );
        }

        await expect(check(db, r)).resolves.toEqual({ state: "clear" });
      }));

    it("fix round R4 (ruling): a gift the login made unlinked is still its own after it links; the check asks, and clear over it is stale", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        await prior(db, w.A, r, "succeeded", 60);
        await role(db, null);
        const party = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Linked Later')",
          [party, w.A.tenant],
        );
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [w.A.tenant, login.user, party],
        );
        await expect(
          check(db, { ...r, key: randomUUID() }),
        ).resolves.toMatchObject({
          outcome: "match_found",
        });
        expect(
          refusal(await checked(db, { ...r, key: randomUUID() }, "clear")),
        ).toBe("22023 repeat_check_stale");
      }));

    it("fix round R9: fee cover aside, the same donor lines match and the earlier amount is the one charged; a processing gift that then failed is read and does not count", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const withFee = { ...r, fee: 150 };
        await prior(db, w.A, withFee, "succeeded", 60);
        await expect(check(db, r)).resolves.toMatchObject({
          prior_state: "paid",
          prior_amount: AMOUNT + 150,
        });

        const other = await donorLogin(db, w.A);
        const ro = signed(w.hostsA.home, w.A.fund, other);
        const g = await prior(db, w.A, ro, "processing", 60);
        await work(
          db,
          (
            await storeEvent(db, w.A, {
              type: "payment_intent.payment_failed",
              pi: g.pi,
              amount: g.amount,
              created: await eventTime(db, 30),
            })
          ).id,
        );
        await expect(check(db, ro)).resolves.toEqual({
          state: "needs_provider",
          reads: [{ payment_intent: g.pi, account: w.A.account }],
        });
      }));

    it("fix round R9: the read names the gift's own frozen account after the binding's account changed; a gift past its cap or a time that cannot be placed is uncertain", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const g = await prior(db, w.A, r, null);
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "UPDATE public.payment_account_bindings SET provider_account_ref = 'acct_changedaccount1' WHERE id = $1",
          [w.A.binding],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(check(db, r)).resolves.toEqual({
          state: "needs_provider",
          reads: [{ payment_intent: g.pi, account: w.A.account }],
        });

        await backdate(db, g.donation_id, 20);
        await expect(
          check(db, r, {
            [g.pi]: {
              id: g.pi,
              status: "succeeded",
              amount: AMOUNT,
              currency: "usd",
              livemode: false,
            },
          }),
        ).resolves.toMatchObject({
          outcome: "check_unavailable",
          reason: "time_unknown",
        });

        const many = await donorLogin(db, w.A);
        const rm = signed(w.hostsA.home, w.A.fund, many);

        for (let n = 0; n < 4; n += 1) {
          await prior(db, w.A, rm, null);
        }

        await expect(check(db, rm)).resolves.toMatchObject({
          outcome: "check_unavailable",
          reason: "scan_past_cap",
        });
        const crowd = await donorLogin(db, w.A);
        const rc = signed(w.hostsA.home, w.A.fund, crowd);

        for (let n = 0; n < 21; n += 1) {
          begun(await begin(db, { ...rc, key: randomUUID() }));
        }

        await expect(check(db, rc)).resolves.toMatchObject({
          outcome: "check_unavailable",
          reason: "scan_past_cap",
        });
      }));

    it("fix round R9: the key that was checked is still admitted by the limiter when Continue comes at its last slot", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);

        const take = async (key: string) =>
          answer(
            await signedInStep(
              db,
              { ...signed(w.hostsA.home, w.A.fund, login), key },
              "limit",
            ),
          );

        const kept = randomUUID();
        await expect(take(kept)).resolves.toMatchObject({ admitted: true });
        let refused = false;

        for (let n = 0; n < 40 && !refused; n += 1) {
          refused = (await take(randomUUID())).admitted === false;
        }

        expect(refused).toBe(true);
        await expect(take(kept)).resolves.toMatchObject({ admitted: true });
      }));

    it("repeat checks add no donation columns, keep an audit row that nobody reads directly and refuse invalid terms before any pause after a second donor is refused", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);

        const columns = (
          await db.query(
            `SELECT column_name FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name IN ('donations', 'donation_intake_requests')
                AND column_name ILIKE '%repeat%'`,
          )
        ).rows;

        expect(columns).toEqual([]);

        const login = await donorLogin(db, w.A, { link: true, donor: true });
        const r = signed(w.hostsA.home, w.A.fund, login);
        const made = answer(await checked(db, r, "clear"));
        const admin = await staff(db, w.A, "admin");
        const otherOrg = await staff(db, w.B, "admin");

        const read =
          "SELECT count(*)::int AS n FROM public.audit_logs WHERE action = 'gift_repeat_checked' AND resource_id = $1";

        const seen = async (
          who: Parameters<typeof asCaller>[1],
          headers?: Record<string, string> | null,
        ) => {
          const a = await asCaller(db, who, read, [made.donation_id], headers);

          return a.ok ? readInteger(readRow(a.rows[0]).n) : a.code;
        };

        await expect(seen(admin)).resolves.toBe(0);
        await expect(seen(otherOrg)).resolves.toBe(0);
        await expect(
          seen(
            { user: login.user, assignment: randomUUID(), tenant: w.A.tenant },
            null,
          ),
        ).resolves.toBe(0);

        await role(db, null);
        const kept = await db.query(read, [made.donation_id]);
        expect(kept.rows).toEqual([{ n: 1 }]);
        await expectSecondDonorRefused(db, w.A.tenant, readText(login.party));

        for (const bad of [
          { ...r, key: randomUUID(), lines: [{ fund: w.A.fund, amount: 10 }] },
          {
            ...r,
            key: randomUUID(),
            lines: [{ fund: randomUUID(), amount: AMOUNT }],
          },
        ]) {
          const a = await asService(db, CHECK, checkArgs(bad));
          expect(a.ok ? "answered" : a.code).toBe("22023");
        }

        await expect(pauseRow(db, w.A.tenant)).resolves.toEqual([]);
      }));

    it("fix round R2, two sessions, settlement first: a late payment settling while clear waits makes clear stale", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await donorLogin(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        const g = begun(await begin(db, { ...r, key: randomUUID() }));
        const pi = paymentIntent();
        await recordReference(db, g.donation_id, pi);
        await staffAbandon(db, fx.A.tenant, g.donation_id);

        const success = await storeEvent(db, fx.A, {
          type: "payment_intent.succeeded",
          pi,
          amount: g.amount,
          created: await eventTime(db),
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
        const racing = continueIn(s2, { ...r, key: randomUUID() }, "clear");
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

    it("fix round R2, two sessions, clear first: clear holds the gift while the late payment waits; the payment then settles", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await donorLogin(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        const g = begun(await begin(db, { ...r, key: randomUUID() }));
        const pi = paymentIntent();
        await recordReference(db, g.donation_id, pi);
        await staffAbandon(db, fx.A.tenant, g.donation_id);

        const success = await storeEvent(db, fx.A, {
          type: "payment_intent.succeeded",
          pi,
          amount: g.amount,
          created: await eventTime(db),
        });

        await role(db, null);
        await db.query("COMMIT");

        const first = await continueIn(
          s1,
          { ...r, key: randomUUID() },
          "clear",
        );

        await s2.query("BEGIN");
        await s2.query("SET LOCAL ROLE tenant_guard");
        await s2.query("SELECT tenant_guard.enter($1::uuid)", [fx.A.tenant]);
        const pid2 = await pidOf(s2);

        const settling = launch(
          s2,
          "SELECT tenant_guard.money_apply_payment_event($1::uuid) AS r",
          [success.id],
        );

        const waited = await blockedBy(db, pid2);
        await s1.query("COMMIT");
        const settled = await settling;
        await s2.query("COMMIT");
        expect({ waited, first: said(first), settled: said(settled) }).toEqual({
          waited: true,
          first: "committed",
          settled: "committed",
        });
        await expect(caseKinds(db, g.donation_id)).resolves.toEqual([
          "paid_after_abandon",
        ]);
      }));

    it("fix round R8, two sessions: another key's request moving to sending while clear waits makes clear stale, and the check then answers uncertain", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await donorLogin(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        const g = begun(await begin(db, { ...r, key: randomUUID() }));
        await role(db, null);
        await db.query("COMMIT");
        await db.query("BEGIN");
        await expect(check(db, r)).resolves.toEqual({ state: "clear" });
        await db.query("COMMIT");

        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE service_role");

        const claimed = await launch(
          s1,
          "SELECT public.claim_provider_operation($1::uuid, 300) AS r",
          [g.operation_id],
        );

        const pid2 = await pidOf(s2);
        const racing = continueIn(s2, r, "clear");
        const waited = await blockedBy(db, pid2);
        await s1.query("COMMIT");
        const answer2 = await racing;
        await s2.query("ROLLBACK");
        expect({ waited, claimed: said(claimed) }).toEqual({
          waited: true,
          claimed: "committed",
        });
        expect(
          answer2.ok ? "answered" : `${answer2.code} ${answer2.message}`,
        ).toBe("22023 repeat_check_stale");
        await db.query("BEGIN");
        await expect(check(db, r)).resolves.toMatchObject({
          outcome: "check_unavailable",
          reason: "send_unknown",
        });
        await db.query("ROLLBACK");
      }));

    it("fix round R8 and bot round B3, two sessions: a pause still live when Continue starts, which expires while Continue waits on its row, is refused as expired and begins no gift", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await donorLogin(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        await prior(db, fx.A, r, "succeeded", 60);
        await check(db, r);
        await role(db, null);
        await db.query(
          "UPDATE public.signed_in_repeat_checks SET expires_at = clock_timestamp() + interval '3 seconds' WHERE tenant_id = $1",
          [fx.A.tenant],
        );
        await db.query("COMMIT");

        await s1.query("BEGIN");
        await s1.query(
          "SELECT 1 FROM public.signed_in_repeat_checks WHERE tenant_id = $1 FOR UPDATE",
          [fx.A.tenant],
        );

        const liveAtStart = readBoolean(
          readRow(
            (
              await db.query(
                "SELECT clock_timestamp() < expires_at AS live FROM public.signed_in_repeat_checks WHERE tenant_id = $1",
                [fx.A.tenant],
              )
            ).rows[0],
          ).live,
        );

        const pid2 = await pidOf(s2);
        const racing = continueIn(s2, r, "confirmed_repeat");
        const waited = await blockedBy(db, pid2);

        for (let i = 0; i < 200; i += 1) {
          const past = readBoolean(
            readRow(
              (
                await db.query(
                  "SELECT clock_timestamp() > expires_at AS past FROM public.signed_in_repeat_checks WHERE tenant_id = $1",
                  [fx.A.tenant],
                )
              ).rows[0],
            ).past,
          );

          if (past) {
            break;
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 50);
          });
        }

        await s1.query("COMMIT");
        const answer2 = await racing;
        await s2.query("ROLLBACK");
        expect({ liveAtStart, waited }).toEqual({
          liveAtStart: true,
          waited: true,
        });
        expect(
          answer2.ok ? "answered" : `${answer2.code} ${answer2.message}`,
        ).toBe("22023 repeat_check_expired");
        await expect(intakeCounts(db, fx.A.tenant)).resolves.toMatchObject({
          intakes: 1,
        });
      }));

    async function lockRequestFirst(s: Client, operationId: string) {
      await s.query("BEGIN");
      await s.query(
        "SELECT 1 FROM public.donation_saga_outbox WHERE id = $1 FOR NO KEY UPDATE",
        [operationId],
      );
    }

    it.each(["settlement", "provider result", "sweep"] as const)(
      "addendum B1, two sessions, %s: each side holds its first lock before the other takes its first; nothing is aborted as a deadlock and each side answers its rule",
      (writer) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          await db.query("BEGIN");
          const login = await donorLogin(db, fx.A);
          const r = signed(hosts.home, fx.A.fund, login);
          const g = begun(await begin(db, { ...r, key: randomUUID() }));
          let sql: string;
          let params: unknown[];
          let asGuard: boolean;

          if (writer === "settlement") {
            const pi = paymentIntent();
            await recordReference(db, g.donation_id, pi);

            const e = await storeEvent(db, fx.A, {
              type: "payment_intent.succeeded",
              pi,
              amount: g.amount,
              created: await eventTime(db, 60),
            });

            sql =
              "SELECT tenant_guard.money_apply_payment_event($1::uuid) AS r";
            params = [e.id];
            asGuard = true;
          } else if (writer === "provider result") {
            const c = await claim(db, g.operation_id);
            sql =
              "SELECT public.record_provider_operation_result($1::uuid, $2::integer, $3::jsonb) AS r";
            params = [
              g.operation_id,
              c.attempt,
              JSON.stringify({
                result: "succeeded",
                provider_object_id: paymentIntent(),
              }),
            ];
            asGuard = false;
          } else {
            await ageIntake(db, g.donation_id, 8);
            sql =
              "SELECT tenant_guard.abandon_unpaid_intake($1::uuid, $2::uuid) AS r";
            params = [fx.A.tenant, g.donation_id];
            asGuard = true;
          }

          await role(db, null);
          await db.query("COMMIT");

          await lockRequestFirst(s1, g.operation_id);
          const pid2 = await pidOf(s2);
          const racing = continueIn(s2, r, "clear");
          const waited = await blockedBy(db, pid2);

          if (asGuard) {
            await s1.query("SET LOCAL ROLE tenant_guard");
            await s1.query("SELECT tenant_guard.enter($1::uuid)", [
              fx.A.tenant,
            ]);
          } else {
            await s1.query("SET LOCAL ROLE service_role");
          }

          const first = await launch(s1, sql, params);
          await s1.query(first.ok ? "COMMIT" : "ROLLBACK");
          const second = await racing;
          await s2.query(second.ok ? "COMMIT" : "ROLLBACK");
          const code = (a: typeof first) => (a.ok ? "ok" : `${a.code}`);
          expect([code(first), code(second)]).not.toContain("40P01");
          expect(code(first)).toBe("ok");

          expect(waited).toBe(writer !== "sweep");

          const result =
            writer === "settlement" && !second.ok
              ? [second.code, second.message].join(" ")
              : code(second);

          expect(result).toBe(
            writer === "settlement" ? "22023 repeat_check_stale" : "ok",
          );
        }),
    );

    it("addendum B5: a paid_while_parked case counts the gift as paid from its payment, in the check and in clear's stale guard", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A);
        const r = signed(w.hostsA.home, w.A.fund, login);
        const g = begun(await begin(db, { ...r, key: randomUUID() }));
        const pi = paymentIntent();
        await recordReference(db, g.donation_id, pi);
        await backdate(db, g.donation_id, 22);

        const e = await storeEvent(db, w.A, {
          type: "payment_intent.succeeded",
          pi,
          amount: g.amount,
          created: await eventTime(db, 120),
        });

        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `INSERT INTO public.payment_event_cases
             (tenant_id, kind, event_id, payment_object_id, donation_id, legal_entity_id, provenance)
           SELECT d.tenant_id, 'paid_while_parked', $2, $3, d.id, d.legal_entity_id, 'event'
             FROM public.donations AS d WHERE d.id = $1`,
          [g.donation_id, e.id, pi],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(check(db, r)).resolves.toMatchObject({
          outcome: "match_found",
          prior_state: "paid",
        });
        expect(
          refusal(await checked(db, { ...r, key: randomUUID() }, "clear")),
        ).toBe("22023 repeat_check_stale");
      }));

    it.each(["a claim of another key's request", "a settlement"] as const)(
      "addendum B5, two sessions, clear first: clear holds the login's gifts and their requests, %s waits, and both then commit",
      (other) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          await db.query("BEGIN");
          const login = await donorLogin(db, fx.A);
          const r = signed(hosts.home, fx.A.fund, login);
          const g = begun(await begin(db, { ...r, key: randomUUID() }));
          let sql: string;
          let params: unknown[];

          if (other === "a settlement") {
            const pi = paymentIntent();
            await recordReference(db, g.donation_id, pi);

            const e = await storeEvent(db, fx.A, {
              type: "payment_intent.succeeded",
              pi,
              amount: g.amount,
            });

            sql =
              "SELECT tenant_guard.money_apply_payment_event($1::uuid) AS r";
            params = [e.id];
          } else {
            sql = "SELECT public.claim_provider_operation($1::uuid, 300) AS r";
            params = [g.operation_id];
          }

          await role(db, null);
          await db.query("COMMIT");

          const first = await continueIn(s1, r, "clear");
          const pid2 = await pidOf(s2);
          await s2.query("BEGIN");

          if (other === "a settlement") {
            await s2.query("SET LOCAL ROLE tenant_guard");
            await s2.query("SELECT tenant_guard.enter($1::uuid)", [
              fx.A.tenant,
            ]);
          } else {
            await s2.query("SET LOCAL ROLE service_role");
          }

          const second = launch(s2, sql, params);
          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const secondResult = await second;
          await s2.query("COMMIT");
          expect({
            waited,
            first: said(first),
            second: said(secondResult),
          }).toEqual({ waited: true, first: "committed", second: "committed" });
        }),
    );

    it("after a second donor is refused, an inactive fund, excessive fee cover and an inactive organization still fail before any pause", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await donorLogin(db, w.A, { link: true, donor: true });
        const r = signed(w.hostsA.home, w.A.fund, login);
        await role(db, null);
        await expectSecondDonorRefused(db, w.A.tenant, readText(login.party));

        const huge = checkArgs({ ...r, fee: 100_000_000_000_000_000 });
        expect(refusal(await asService(db, CHECK, huge))).toMatch(/^22023 /);

        await role(db, null);
        await db.query(
          "UPDATE public.funds SET is_active = false WHERE id = $1",
          [w.A.fund],
        );
        expect(refusal(await asService(db, CHECK, checkArgs(r)))).toMatch(
          /^22023 target_not_found/,
        );
        await role(db, null);
        await db.query(
          "UPDATE public.funds SET is_active = true WHERE id = $1",
          [w.A.fund],
        );

        await db.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [w.A.tenant],
        );
        expect(refusal(await asService(db, CHECK, checkArgs(r)))).toMatch(
          /^55000 organization_inactive/,
        );
        await expect(pauseRow(db, w.A.tenant)).resolves.toEqual([]);
      }));

    it("last list C4, two sessions: an account event that disconnects holds the binding first, clear holds its first lock before the event asks for the request; nothing is aborted as a deadlock; the disconnect commits, and clear then answers stale (the disconnect parked the earlier gift's first send, inside the window)", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const login = await donorLogin(db, fx.A);
        const r = signed(hosts.home, fx.A.fund, login);
        begun(await begin(db, { ...r, key: randomUUID() }));
        const closed = await accountClosedEvent(db, fx.A);
        await role(db, null);
        await db.query("COMMIT");

        await s1.query("BEGIN");
        await s1.query(
          "SELECT 1 FROM public.payment_account_bindings WHERE id = $1 FOR NO KEY UPDATE",
          [fx.A.binding],
        );
        const pid2 = await pidOf(s2);
        const racing = continueIn(s2, r, "clear");
        const waited = await blockedBy(db, pid2);
        await s1.query("SET LOCAL ROLE service_role");

        const first = await launch(
          s1,
          "SELECT public.apply_account_event($1, 1, NULL) AS r",
          [closed],
        );

        await s1.query(first.ok ? "COMMIT" : "ROLLBACK");
        const second = await racing;
        await s2.query(second.ok ? "COMMIT" : "ROLLBACK");
        const code = (a: typeof first) => (a.ok ? "ok" : `${a.code}`);
        expect(waited).toBe(true);
        expect([code(first), code(second)]).not.toContain("40P01");
        expect(code(first)).toBe("ok");
        expect(
          second.ok ? "answered" : `${second.code} ${second.message}`,
        ).toBe("22023 repeat_check_stale");
      }));
  },
);
