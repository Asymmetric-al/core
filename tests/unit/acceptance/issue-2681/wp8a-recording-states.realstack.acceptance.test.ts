import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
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
  donorAssignment,
  revoke,
  suspend,
  website,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import { leftovers, removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  begin,
  begun,
  blockedBy,
  claimEvent,
  existingDonor,
  identityRows,
  inTx,
  intakeCounts,
  launch,
  paymentIntent,
  person,
  pidOf,
  recordReference,
  replica,
  rest2aWorld,
  role,
  said,
  signedInRequest,
  signedInStep,
  storeEvent,
  twoSessions,
  work,
} from "./wp8a-rest2a-harness";
import type { GiftRequest, Side } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the recording states database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const AMOUNT = 5000;

const refusal = (a: { ok: boolean; code?: string; message?: string }) =>
  a.ok ? "answered" : `${a.code} ${a.message}`;

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8a: a payment is recorded whatever state the organization or its account is in, while new intake is refused (plan:1156, 1157, 1161, 1169, 1137; real stack, every case rolled back; tests/docs/adr/0010)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const guest = (host: string, side: Side): GiftRequest => ({
      host,
      lines: [{ fund: side.fund, amount: AMOUNT }],
    });

    async function recorded(donationId: string) {
      await role(db, null);

      return {
        observations: (
          await db.query(
            "SELECT effect_kind, amount::int AS amount FROM public.payment_observations WHERE donation_id = $1",
            [donationId],
          )
        ).rows,
        staged: (
          await db.query(
            "SELECT status, amount::int AS amount FROM public.staged_gifts WHERE donation_id = $1",
            [donationId],
          )
        ).rows,
      };
    }

    async function paid(side: Side, pi: string) {
      const event = await storeEvent(db, side, { pi, amount: AMOUNT });

      return await work(db, event.id);
    }

    it.each([
      ["payment_intent.succeeded", "paid"],
      ["payment_intent.canceled", "canceled"],
      ["payment_intent.payment_failed", "pending"],
    ] as const)(
      "shows %s only on the matching checkout on its own site",
      (type, state) =>
        inTx(db, async () => {
          const w = await rest2aWorld(db);
          const key = randomUUID();

          const first = begun(
            await begin(db, { ...guest(w.hostsA.site, w.A), key }),
          );

          const pi = paymentIntent();
          await recordReference(db, first.donation_id, pi);

          const read = async (
            attempt: string,
            id: string | null = first.donation_id,
            host = w.hostsA.site,
            fund = w.A.fund,
            intent: string | null = null,
          ) => {
            await role(db, "service_role");

            const result = await db.query(
              "SELECT public.checkout_payment_state($1,$2,$3,NULL,false,$4,NULL,NULL,$5) AS state",
              [host, attempt, id, fund, intent],
            );

            await role(db, null);

            return readText(readRow(result.rows[0]).state);
          };

          const legacy = (
            intent = pi,
            attempt = key,
            host = w.hostsA.site,
            fund = w.A.fund,
          ) => read(attempt, null, host, fund, intent);

          const event = await storeEvent(db, w.A, { pi, amount: AMOUNT, type });
          await expect(read(key)).resolves.toBe("pending");
          await expect(legacy()).resolves.toBe("pending");
          await expect(work(db, event.id)).resolves.toMatchObject({
            outcome: "applied",
          });
          await expect(read(randomUUID())).resolves.toBe("pending");
          await expect(read(key, randomUUID())).resolves.toBe("pending");
          await expect(
            read(key, first.donation_id, w.hostsB.site),
          ).resolves.toBe("pending");
          const otherSite = await website(db, w.A, false);
          await expect(
            read(key, first.donation_id, otherSite.host),
          ).resolves.toBe("pending");
          await expect(
            read(key, first.donation_id, w.hostsA.site, w.feeA),
          ).resolves.toBe("pending");
          await expect(read(key)).resolves.toBe(state);
          await expect(legacy()).resolves.toBe(state);
          await expect(legacy(paymentIntent())).resolves.toBe("pending");
          await expect(legacy(pi, randomUUID())).resolves.toBe("pending");
          await expect(legacy(pi, key, otherSite.host)).resolves.toBe(
            "pending",
          );
          await expect(legacy(pi, key, w.hostsA.site, w.feeA)).resolves.toBe(
            "pending",
          );
          await expect(read(key, null)).resolves.toBe("pending");
          await expect(
            read(key, first.donation_id, w.hostsA.site, w.A.fund, pi),
          ).resolves.toBe("pending");
          await suspend(db, w.A.tenant);
          await expect(read(key)).resolves.toBe(state);
        }),
    );

    it.each(["suspended organization", "restricted account"])(
      "%s: the payment of an intake begun while it was active is applied, with one observation and one staged gift waiting for staff review, while a new intake is refused and writes nothing",
      (state) =>
        inTx(db, async () => {
          const w = await rest2aWorld(db);
          const first = begun(await begin(db, guest(w.hostsA.site, w.A)));
          const pi = paymentIntent();
          await recordReference(db, first.donation_id, pi);
          await role(db, null);

          await (state === "suspended organization"
            ? db.query(
                "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
                [w.A.tenant],
              )
            : db.query(
                "UPDATE public.payment_account_bindings SET status = 'restricted' WHERE id = $1",
                [w.A.binding],
              ));

          const before = await intakeCounts(db, w.A.tenant);
          expect(refusal(await begin(db, guest(w.hostsA.site, w.A)))).toBe(
            state === "suspended organization"
              ? "55000 organization_inactive"
              : "55000 binding_unavailable",
          );
          await expect(intakeCounts(db, w.A.tenant)).resolves.toEqual(before);

          await expect(paid(w.A, pi)).resolves.toMatchObject({
            outcome: "applied",
          });
          await expect(recorded(first.donation_id)).resolves.toEqual({
            observations: [{ effect_kind: "succeeded", amount: AMOUNT }],
            staged: [{ status: "needs_review", amount: AMOUNT }],
          });
        }),
    );

    it("a disconnected account refuses new intake as binding_unavailable and writes nothing", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        await db.query(
          "UPDATE public.payment_account_bindings SET status = 'disconnected' WHERE id = $1",
          [w.A.binding],
        );
        const before = await intakeCounts(db, w.A.tenant);
        expect(refusal(await begin(db, guest(w.hostsA.site, w.A)))).toBe(
          "55000 binding_unavailable",
        );
        await expect(intakeCounts(db, w.A.tenant)).resolves.toEqual(before);
      }));

    it("a signed-in gift whose confirmed email matches one donor is attributed to that donor and links no account: no account link, no profile on the donor, memberships unchanged (plan:1157 row 4)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const login = await person(db, w.A);

        const donorId = await existingDonor(db, w.A, {
          name: "Matched Donor",
          email: login.email,
        });

        const assignment = await donorAssignment(db, w.A.tenant, login.user);
        await donorAssignment(db, w.B.tenant, login.user);
        const other = await person(db, w.A);
        await donorAssignment(db, w.A.tenant, other.user);

        const key = randomUUID();

        const r: GiftRequest = {
          key,
          host: w.hostsA.home,
          surface: "donor_account",
          lines: [{ fund: w.A.fund, amount: AMOUNT }],
          contact: { email: login.email },
          actor: {
            user_id: login.user,
            email: login.email,
            email_confirmed: true,
          },
        };

        const g = begun(await signedInStep(db, r, "begin"));
        const before = await identityRows(db, w.A.tenant);
        const pi = paymentIntent();
        await recordReference(db, g.donation_id, pi);
        await expect(paid(w.A, pi)).resolves.toMatchObject({
          outcome: "applied",
          donor_id: donorId,
        });

        const read = async (
          attempt = key,
          actor = login.user,
          fund = w.A.fund,
          id: string | null = g.donation_id,
          accountOrganization: string | null = null,
          intent: string | null = null,
        ) => {
          await role(db, "service_role");

          const state = await db.query(
            "SELECT public.checkout_payment_state($1,$2,$3,$4,false,$5,NULL,$6,$7) AS state",
            [r.host, attempt, id, actor, fund, accountOrganization, intent],
          );

          await role(db, null);

          return readText(readRow(state.rows[0]).state);
        };

        await expect(read(randomUUID())).resolves.toBe("pending");
        await expect(read(key, other.user)).resolves.toBe("pending");
        await expect(read(key, login.user, w.feeA)).resolves.toBe("pending");
        await expect(
          read(key, login.user, w.A.fund, randomUUID()),
        ).resolves.toBe("pending");
        await expect(read()).resolves.toBe("paid");
        await expect(
          read(key, login.user, w.A.fund, g.donation_id, w.A.tenant),
        ).resolves.toBe("paid");
        await expect(
          read(key, login.user, w.A.fund, g.donation_id, w.B.tenant),
        ).resolves.toBe("pending");

        const legacy = (user = login.user, tenant = w.A.tenant) =>
          read(key, user, w.A.fund, null, tenant, pi);

        await expect(legacy()).resolves.toBe("paid");
        await expect(legacy(other.user)).resolves.toBe("pending");
        await expect(legacy(login.user, w.B.tenant)).resolves.toBe("pending");

        const after = await identityRows(db, w.A.tenant);
        expect(after.links).toEqual(before.links);
        expect(
          after.links.filter((link) => link.user_id === login.user),
        ).toEqual([]);
        expect(after.memberships).toEqual(before.memberships);
        expect(after.donors.find((d) => d.id === donorId)).toMatchObject({
          profile_id: null,
        });
        await role(db, null);
        await suspend(db, w.A.tenant);
        await expect(read()).resolves.toBe("paid");
        await revoke(db, assignment);
        await expect(read()).resolves.toBe("pending");
        await expect(legacy()).resolves.toBe("pending");
      }));

    it("a payment event whose last claim's lease ran out is dead-lettered on the next claim and raises one high-urgency task linked to the event (plan:1156)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        const event = await storeEvent(db, w.A, {
          pi: paymentIntent(),
          amount: AMOUNT,
        });

        await replica(
          db,
          "UPDATE public.stripe_connect_events SET max_attempts = 1 WHERE id = $1",
          [event.id],
        );
        await expect(claimEvent(db, event.id)).resolves.toMatchObject({
          outcome: "claimed",
          attempt: 1,
        });
        await replica(
          db,
          "UPDATE public.stripe_connect_events SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
          [event.id],
        );
        await expect(claimEvent(db, event.id)).resolves.toMatchObject({
          outcome: "dead_letter",
        });
        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT processing_status, dead_letter_at IS NOT NULL AS stamped FROM public.stripe_connect_events WHERE id = $1",
              [event.id],
            )
          ).rows,
        ).toEqual([{ processing_status: "dead_letter", stamped: true }]);
        expect(
          (
            await db.query(
              `SELECT t.tenant_id, t.issue_type, t.urgency, l.record_type, l.record_id, l.relationship
                 FROM public.mission_control_task_links AS l
                 JOIN public.mission_control_tasks AS t ON t.id = l.task_id
                WHERE l.record_id = $1`,
              [event.id],
            )
          ).rows,
        ).toEqual([
          {
            tenant_id: w.A.tenant,
            issue_type: "provider_event_dead_letter",
            urgency: "high",
            record_type: "stripe_connect_event",
            record_id: event.id,
            relationship: "dead_lettered_event",
          },
        ]);
      }));

    it("a dispatch worker whose lease ran out and was reclaimed cannot complete the request; the current worker can (plan:1137)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
        );
        await role(db, "service_role");

        const id = readRowId(
          (
            await db.query(
              `INSERT INTO public.workflow_dispatch_requests (
               tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, max_attempts
             ) VALUES ($1, 'giving', 'recording-states', 'stripe_raw_event', $2, $3, 3)
             RETURNING id`,
              [w.A.tenant, randomUUID(), randomUUID()],
            )
          ).rows[0],
        );

        const call = async (sql: string, params: unknown[]) => {
          await role(db, null);
          await db.query(
            "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
          );
          await role(db, "service_role");
          await db.query("SAVEPOINT dispatch_call");

          try {
            const value = readCommand((await db.query(sql, params)).rows[0]);
            await db.query("RELEASE SAVEPOINT dispatch_call");

            return { ok: true as const, value };
          } catch (error) {
            await db.query("ROLLBACK TO SAVEPOINT dispatch_call");

            if (!isRecord(error)) {
              throw error;
            }

            return { ok: false as const, code: error.code };
          } finally {
            await role(db, null);
          }
        };

        const claim = () =>
          call("SELECT public.claim_workflow_dispatch_request($1, 300) AS r", [
            id,
          ]);

        const complete = (attempt: number) =>
          call(
            "SELECT public.complete_workflow_dispatch_request($1, $2) AS r",
            [id, attempt],
          );

        await expect(claim()).resolves.toMatchObject({
          value: { claimed: true, attempt: 1 },
        });
        await replica(
          db,
          "UPDATE public.workflow_dispatch_requests SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
          [id],
        );
        await expect(claim()).resolves.toMatchObject({
          value: { claimed: true, attempt: 2 },
        });
        await expect(complete(1)).resolves.toEqual({
          ok: false,
          code: "55000",
        });
        await role(db, null);

        const row = async () =>
          readRows(
            (
              await db.query(
                "SELECT status, dispatch_attempts FROM public.workflow_dispatch_requests WHERE id = $1",
                [id],
              )
            ).rows,
          );

        await expect(row()).resolves.toEqual([
          { status: "processing", dispatch_attempts: 2 },
        ]);
        await expect(complete(2)).resolves.toMatchObject({
          value: { outcome: "dispatched" },
        });
        await expect(row()).resolves.toEqual([
          { status: "dispatched", dispatch_attempts: 2 },
        ]);
      }));
  },
);

const CHECKED =
  "SELECT public.signed_in_gift_for_fund($1::uuid, 'checked_begin', $2::jsonb) AS r";

async function dbSeconds(db: Client) {
  await role(db, null);

  return Number(
    readRow(
      (
        await db.query(
          "SELECT floor(extract(epoch FROM clock_timestamp()))::bigint AS s",
        )
      ).rows[0],
    ).s,
  );
}

async function donorLogin(db: Client, side: Side, made: string[]) {
  const login = await person(db, side);
  made.push(login.user);
  await role(db, null);
  await db.query(
    "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true)",
    [login.user, side.tenant],
  );

  return login;
}

function signed(
  host: string,
  fund: string,
  login: { user: string; email: string },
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
  };
}

async function backdate(db: Client, donationId: string, minutes: number) {
  await replica(
    db,
    "UPDATE public.donations SET created_at = clock_timestamp() - make_interval(mins => $2) WHERE id = $1",
    [donationId, minutes],
  );
}

async function paidPrior(
  db: Client,
  side: Side,
  r: GiftRequest,
  beganMinutesAgo: number,
) {
  const g = begun(await signedInStep(db, { ...r, key: randomUUID() }, "begin"));
  const pi = paymentIntent();
  await recordReference(db, g.donation_id, pi);
  await work(
    db,
    (
      await storeEvent(db, side, {
        type: "payment_intent.succeeded",
        pi,
        amount: g.amount,
        created: (await dbSeconds(db)) - 60,
      })
    ).id,
  );
  await backdate(db, g.donation_id, beganMinutesAgo);

  return g;
}

const SEVEN_DAYS = 7 * 24 * 60;
const DAY = 24 * 60;

describe.skipIf(!ADMIN_URL)(
  "AL-2681 item 61: clear locks and reads only this login's gifts begun in the last 24 hours, so the seven-day sweep and any writer on an older gift never make it wait (D-18, AL-2681 lane T-B2: beside the static migration-text pins C4 and B6 of repeat-gift.static, which stay; two sessions, committed fixtures; tests/docs/adr/0010)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const made: Parameters<typeof removeTenantsAndLogins>[1] = {
      tenants: [],
      users: [],
    };

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, made);
        assert.deepEqual(await leftovers(db, made), {});
      } finally {
        await db.end();
      }
    });

    async function continueClear(s: Client, r: GiftRequest) {
      await s.query("BEGIN");
      await s.query("SET LOCAL ROLE service_role");
      await s.query("SET LOCAL lock_timeout = '3s'");
      const [firstLine] = r.lines;
      assert.isDefined(firstLine);

      return await launch(s, CHECKED, [
        firstLine.fund,
        JSON.stringify(signedInRequest(r, { repeat_check: "clear" })),
      ]);
    }

    async function holdRows(
      s: Client,
      g: { donation_id: string; operation_id: string },
    ) {
      await s.query("BEGIN");
      await s.query(
        "SELECT 1 FROM public.donation_saga_outbox WHERE id = $1 FOR UPDATE",
        [g.operation_id],
      );
      await s.query("SELECT 1 FROM public.donations WHERE id = $1 FOR UPDATE", [
        g.donation_id,
      ]);
    }

    const outcome = (a: Awaited<ReturnType<typeof launch>>) =>
      a.ok ? readCommand(a.rows[0]).outcome : `${a.code} ${a.message}`;

    it("the sweep abandons this login's unpaid gift begun seven days and an hour ago and holds its locks; the same login's Continue on the same lines meanwhile begins a gift without waiting", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        made.tenants.push(fx.A.tenant, fx.B.tenant);
        await db.query("BEGIN");
        const login = await donorLogin(db, fx.A, made.users);
        const r = signed(hosts.home, fx.A.fund, login);

        const old = begun(
          await signedInStep(db, { ...r, key: randomUUID() }, "begin"),
        );

        await backdate(db, old.donation_id, SEVEN_DAYS + 60);
        await role(db, null);
        await db.query("COMMIT");

        await s1.query("BEGIN");
        await s1.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
        );
        await s1.query("SET LOCAL ROLE service_role");

        const swept = readCommand(
          (
            await s1.query("SELECT public.abandon_unpaid_intake($1) AS r", [
              old.donation_id,
            ])
          ).rows[0],
        );

        expect(swept).toMatchObject({ outcome: "abandoned" });

        const answer = await continueClear(s2, r);
        await s2.query(answer.ok ? "COMMIT" : "ROLLBACK");
        await s1.query("COMMIT");
        expect(outcome(answer)).toBe("created");
      }));

    it.each([
      ["25 hours", 25 * 60],
      ["24 hours and a minute", DAY + 1],
    ])(
      "a gift of the same lines begun %s ago and paid a minute ago, its request and intake rows held by another writer: Continue neither waits nor answers repeat_check_stale",
      (_label, minutes) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          made.tenants.push(fx.A.tenant, fx.B.tenant);
          await db.query("BEGIN");
          const login = await donorLogin(db, fx.A, made.users);
          const r = signed(hosts.home, fx.A.fund, login);
          const g = await paidPrior(db, fx.A, r, minutes);
          await role(db, null);
          await db.query("COMMIT");

          await holdRows(s1, g);
          const answer = await continueClear(s2, r);
          await s2.query(answer.ok ? "COMMIT" : "ROLLBACK");
          await s1.query("ROLLBACK");
          expect(outcome(answer)).toBe("created");
        }),
    );

    it.each([
      ["23 hours", 23 * 60],
      ["24 hours less a minute", DAY - 1],
    ])(
      "control: the same gift begun %s ago makes Continue wait for the writer, and once it is released Continue answers repeat_check_stale",
      (_label, minutes) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          made.tenants.push(fx.A.tenant, fx.B.tenant);
          await db.query("BEGIN");
          const login = await donorLogin(db, fx.A, made.users);
          const r = signed(hosts.home, fx.A.fund, login);
          const g = await paidPrior(db, fx.A, r, minutes);
          await role(db, null);
          await db.query("COMMIT");

          await holdRows(s1, g);
          const pid2 = await pidOf(s2);
          await s2.query("BEGIN");
          await s2.query("SET LOCAL ROLE service_role");
          await s2.query("SET LOCAL lock_timeout = '20s'");
          const [firstLine] = r.lines;
          assert.isDefined(firstLine);

          const racing = launch(s2, CHECKED, [
            firstLine.fund,
            JSON.stringify(signedInRequest(r, { repeat_check: "clear" })),
          ]);

          const waited = await blockedBy(db, pid2);
          await s1.query("ROLLBACK");
          const answer = await racing;
          await s2.query("ROLLBACK");
          expect({ waited, answer: said(answer) }).toEqual({
            waited: true,
            answer: "22023 repeat_check_stale",
          });
        }),
    );
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 item 61: the sweep's seven days and the repeat window's 24 hours are exact cutoffs, each shown a minute either side by the database's clock (D-18, AL-2681 lane T-B2 fix round: beside the static pins C4 and B6 of repeat-gift.static, which stay; real stack, every case rolled back; tests/docs/adr/0010)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function sweep(donationId: string) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");

      const answer = readCommand(
        (
          await db.query("SELECT public.abandon_unpaid_intake($1) AS r", [
            donationId,
          ])
        ).rows[0],
      );

      await role(db, null);

      return answer;
    }

    async function status(donationId: string) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT status FROM public.donations WHERE id = $1",
              [donationId],
            )
          ).rows[0],
        ).status,
      );
    }

    it("the sweep answers not_due for an unpaid gift begun seven days less a minute ago and leaves it pending, and abandons one begun seven days and a minute ago", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        const guest = (): GiftRequest => ({
          host: w.hostsA.site,
          lines: [{ fund: w.A.fund, amount: AMOUNT }],
        });

        const young = begun(await begin(db, guest()));
        const old = begun(await begin(db, guest()));
        await backdate(db, young.donation_id, SEVEN_DAYS - 1);
        await backdate(db, old.donation_id, SEVEN_DAYS + 1);
        await expect(sweep(young.donation_id)).resolves.toMatchObject({
          outcome: "not_due",
        });
        await expect(status(young.donation_id)).resolves.toBe("pending");
        await expect(sweep(old.donation_id)).resolves.toMatchObject({
          outcome: "abandoned",
        });
        await expect(status(old.donation_id)).resolves.toBe("abandoned");
      }));

    it("the check pauses on this login's matching gift begun 24 hours less a minute ago and paid a minute ago, and is clear when that gift began 24 hours and a minute ago", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        const check = async (minutes: number) => {
          const login = await donorLogin(db, w.A, []);
          const r = signed(w.hostsA.home, w.A.fund, login);
          await paidPrior(db, w.A, r, minutes);
          const a = await signedInStep(db, r, "check", { provider: {} });

          if (!a.ok) {
            throw new Error(`check refused: ${a.code} ${a.message}`);
          }

          return readCommand(a.rows[0]);
        };

        await expect(check(DAY - 1)).resolves.toMatchObject({
          state: "paused",
          outcome: "match_found",
          prior_state: "paid",
        });
        await expect(check(DAY + 1)).resolves.toEqual({ state: "clear" });
      }));

    it("Continue answers repeat_check_stale for this login's matching gift begun 24 hours less a minute ago and paid a minute ago, and begins a gift when that gift began 24 hours and a minute ago", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        const clear = async (minutes: number) => {
          const login = await donorLogin(db, w.A, []);
          const r = signed(w.hostsA.home, w.A.fund, login);
          await paidPrior(db, w.A, r, minutes);

          const a = await signedInStep(db, r, "checked_begin", {
            repeat_check: "clear",
          });

          return a.ok
            ? readCommand(a.rows[0]).outcome
            : `${a.code} ${a.message}`;
        };

        await expect(clear(DAY - 1)).resolves.toBe("22023 repeat_check_stale");
        await expect(clear(DAY + 1)).resolves.toBe("created");
      }));
  },
);
