import { readStrings, readColumn } from "../../../fixtures/pg-results";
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
  leftovers,
  postingPathTables,
  removeTenantsAndLogins,
  tenantTables,
} from "./money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  giftIntake,
  giftOf,
  inTx,
  pay,
  recordReference,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  work,
} from "./wp8a-rest1-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest1-harness";
import { createProviderSession } from "../shared/provider-session";
import {
  readCommand,
  readInteger,
  readRow,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the direct refund guard database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const REQUEST_REFUND =
  "SELECT public.request_gift_refund($1,$2,$3,$4,$5,true) AS r";

const APPLY_ITEM =
  "SELECT public.apply_posted_gift_item($1,$2,'refund',$3::jsonb,$4,$5,true) AS r";

const SET_POLICY =
  "SELECT public.set_contribution_approval_policy($1,'{}','{}',$2,true) AS r";

const READ_PAGE =
  "SELECT public.run_local_giving_reconciliation($1::uuid) AS page";

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8c-2: the direct refund commands check the refund capability, the approval policy and open disputes themselves (plan:1145-1147; real stack, every case rolled back; tests/docs/adr/0010)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function posted() {
      const { A } = await seedTwoTenants(db);
      const admin = await staff(db, A, "admin");
      const finance = await staff(db, A, "finance");
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id='99-0011223' WHERE id=$1",
        [A.entity],
      );

      const intake = await giftIntake(db, A, {
        lines: [{ amount: 6000 }, { amount: 4000 }],
      });

      const { pi } = await pay(db, intake);
      const stage = readStagedGift(await giftOf(db, intake.donationId));

      const revision = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id=$1",
              [stage.id],
            )
          ).rows[0],
        ).rev,
      );

      const approved = await asCaller(
        db,
        admin,
        "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5) AS r",
        [A.tenant, stage.id, revision, randomUUID(), "Post the refund fixture"],
      );

      expect(approved.ok, approved.message).toBe(true);

      const gift = readText(readCommand(approved.rows[0]).posted_gift_id);

      await db.query(
        "INSERT INTO private.staff_refund_activation(tenant_id) VALUES ($1)",
        [A.tenant],
      );

      return { A, admin, finance, intake, pi, gift };
    }

    type Posted = Awaited<ReturnType<typeof posted>>;

    async function capabilities(who: Staff) {
      await role(db, null);

      return readStrings(
        readRow(
          (
            await db.query("SELECT authz.assignment_capabilities($1) AS caps", [
              who.assignment,
            ])
          ).rows[0],
        ).caps,
      );
    }

    async function refundWrites(f: Posted) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            `SELECT
             (SELECT count(*)::int FROM private.posted_refund_reservations
               WHERE tenant_id=$1 AND posted_gift_id=$2) AS reserved,
             (SELECT count(*)::int FROM public.donation_saga_outbox
               WHERE tenant_id=$1 AND donation_id=$3 AND request_kind='refund') AS queued,
             (SELECT count(*)::int FROM private.posted_item_commands
               WHERE tenant_id=$1 AND posted_gift_id=$2) AS items`,
            [f.A.tenant, f.gift, f.intake.donationId],
          )
        ).rows[0],
      );
    }

    const nothingWritten = { reserved: 0, queued: 0, items: 0 };

    function setPolicy(who: Staff, mode: string) {
      return asCaller(db, who, SET_POLICY, [mode, "Finance refund policy"]);
    }

    function requestRefund(who: Staff, gift: string, cents: number) {
      return asCaller(db, who, REQUEST_REFUND, [
        gift,
        cents,
        null,
        randomUUID(),
        "Donor asked for a refund",
      ]);
    }

    async function applyRefundItem(who: Staff, f: Posted, cents: number) {
      await role(db, null);

      const revision = readRow(
        (
          await db.query(
            "SELECT revision FROM private.posted_gift_revision_state WHERE tenant_id=$1 AND posted_gift_id=$2",
            [f.A.tenant, f.gift],
          )
        ).rows[0],
      ).revision;

      expect(revision).toEqual(expect.any(Number));

      return await asCaller(db, who, APPLY_ITEM, [
        f.gift,
        randomUUID(),
        JSON.stringify({ amountCents: cents }),
        revision,
        "Donor asked for a refund",
      ]);
    }

    async function machine(sql: string, args: unknown[]) {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id','',true)");
      await role(db, "service_role");
      const result = await attempt(db, sql, args);
      await role(db, null);
      expect(result.ok, result.message).toBe(true);

      return readCommand(result.rows[0]);
    }

    async function disputeEvent(f: Posted, id: string, status: string) {
      const e = await storeEvent(db, f.A, {
        type: "charge.dispute.updated",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "dispute",
              id,
              status,
              amount: 1000,
              currency: "usd",
              livemode: false,
              payment_intent: f.pi,
            },
          },
        }),
      });

      const claimed = await claimEvent(db, e.id);
      await machine("SELECT public.defer_payment_event($1,$2) AS r", [
        e.id,
        claimed.attempt,
      ]);

      const job = await machine(
        "SELECT public.claim_deferred_dispute($1) AS r",
        [e.id],
      );

      return await machine(
        "SELECT public.reduce_deferred_dispute($1,$2) AS r",
        [e.id, job.attempt],
      );
    }

    async function openDisputes(f: Posted) {
      await role(db, null);

      return readInteger(
        readRow(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.gift_disputes WHERE tenant_id=$1 AND donation_id=$2 AND status='open'",
              [f.A.tenant, f.intake.donationId],
            )
          ).rows[0],
        ).n,
      );
    }

    it("a finance member without contributions.run_refunds is refused by request_gift_refund and by the refund item, under no_approval_required, with nothing reserved or queued (plan:1146)", () =>
      inTx(db, async () => {
        const f = await posted();
        expect((await setPolicy(f.admin, "no_approval_required")).ok).toBe(
          true,
        );
        const caps = await capabilities(f.finance);
        expect(caps).toEqual(
          expect.arrayContaining([
            "admin.gifts.manage",
            "contributions.request_corrections",
            "contributions.apply_corrections",
          ]),
        );
        expect(caps).not.toContain("contributions.run_refunds");

        const direct = await requestRefund(f.finance, f.gift, 1000);
        expect({ ok: direct.ok, code: direct.code }).toEqual({
          ok: false,
          code: "42501",
        });
        await expect(refundWrites(f)).resolves.toEqual(nothingWritten);

        const item = await applyRefundItem(f.finance, f, 1000);
        expect({ ok: item.ok, code: item.code }).toEqual({
          ok: false,
          code: "42501",
        });
        await expect(refundWrites(f)).resolves.toEqual(nothingWritten);

        const allowed = await requestRefund(f.admin, f.gift, 1000);
        expect(allowed.ok, allowed.message).toBe(true);
        expect(readRow(allowed.rows[0]).r).toMatchObject({ status: "queued" });
        await expect(refundWrites(f)).resolves.toEqual({
          reserved: 1,
          queued: 1,
          items: 0,
        });
      }));

    async function policyRows(f: Posted) {
      await role(db, null);

      return readInteger(
        readRow(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.contribution_approval_policies WHERE tenant_id=$1",
              [f.A.tenant],
            )
          ).rows[0],
        ).n,
      );
    }

    it("an administrator's request_gift_refund under the default policy (no policy row) queues the refund at once (AL-2896)", () =>
      inTx(db, async () => {
        const f = await posted();
        await expect(capabilities(f.admin)).resolves.toContain(
          "contributions.approve_corrections",
        );
        await expect(policyRows(f)).resolves.toBe(0);

        const allowed = await requestRefund(f.admin, f.gift, 1000);
        expect(allowed.ok, allowed.message).toBe(true);
        expect(readRow(allowed.rows[0]).r).toMatchObject({ status: "queued" });
        await expect(refundWrites(f)).resolves.toMatchObject({
          reserved: 1,
          queued: 1,
        });
        await expect(policyRows(f)).resolves.toBe(0);
      }));

    it("an administrator's request_gift_refund under separation_of_duties answers approval_required, reserves nothing and queues no provider request (plan:1147)", () =>
      inTx(db, async () => {
        const f = await posted();
        await expect(capabilities(f.admin)).resolves.toContain(
          "contributions.run_refunds",
        );
        expect((await setPolicy(f.admin, "separation_of_duties")).ok).toBe(
          true,
        );
        await expect(policyRows(f)).resolves.toBe(1);

        const waiting = await requestRefund(f.admin, f.gift, 1000);
        expect(waiting.ok, waiting.message).toBe(true);
        expect(readRow(waiting.rows[0]).r).toEqual({
          status: "approval_required",
        });
        await expect(refundWrites(f)).resolves.toEqual(nothingWritten);

        expect((await setPolicy(f.admin, "no_approval_required")).ok).toBe(
          true,
        );
        const allowed = await requestRefund(f.admin, f.gift, 1000);
        expect(allowed.ok, allowed.message).toBe(true);
        expect(readRow(allowed.rows[0]).r).toMatchObject({ status: "queued" });
        await expect(refundWrites(f)).resolves.toMatchObject({
          reserved: 1,
          queued: 1,
        });
      }));

    it("an open dispute refuses request_gift_refund and the refund item before anything is reserved; once the dispute is won the refund queues (plan:1145)", () =>
      inTx(db, async () => {
        const f = await posted();
        expect((await setPolicy(f.admin, "no_approval_required")).ok).toBe(
          true,
        );
        const dispute = `du_${randomUUID().replaceAll("-", "")}`;
        await disputeEvent(f, dispute, "needs_response");
        await expect(openDisputes(f)).resolves.toBe(1);

        const direct = await requestRefund(f.admin, f.gift, 500);
        expect({ code: direct.code, message: direct.message }).toEqual({
          code: "55000",
          message: "Gift has an open dispute",
        });
        const item = await applyRefundItem(f.admin, f, 500);
        expect({ code: item.code, message: item.message }).toEqual({
          code: "55000",
          message: "Gift has an open dispute",
        });
        await expect(refundWrites(f)).resolves.toEqual(nothingWritten);

        await disputeEvent(f, dispute, "won");
        await expect(openDisputes(f)).resolves.toBe(0);
        const allowed = await requestRefund(f.admin, f.gift, 500);
        expect(allowed.ok, allowed.message).toBe(true);
        expect(readRow(allowed.rows[0]).r).toMatchObject({ status: "queued" });
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8c-2: the local reconciliation check reports its findings and changes nothing (plan:1152; real stack, fixture committed so a write in the check's own transaction shows; tests/docs/adr/0010)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let fx: Fixture;
    let finance: Staff;
    let admin: Staff;

    const ids: Partial<
      Record<"planted" | "afterAbandon" | "staged" | "posted", string>
    > = {};

    async function moneyDigest(tenant: string) {
      await role(db, null);
      const tables = await tenantTables(db);
      expect(tables).toEqual(
        expect.arrayContaining([
          ...(await postingPathTables(db)),
          "public.donations",
          "public.staged_gifts",
          "public.posted_gifts",
          "public.posted_gift_lines",
          "public.posted_gift_entries",
          "public.gift_receipt_files",
          "private.posted_item_commands",
          "private.posted_refund_reservations",
          "private.gift_refunds",
          "private.staff_refund_activation",
          "private.staged_gift_auto_post_failures",
        ]),
      );
      const digest: Record<string, string> = {};

      for (const table of [...tables, "public.tenants"]) {
        const row = readRow(
          (
            await db.query(
              `SELECT count(*)::int AS n,
                    md5(coalesce(string_agg(t::text || '@' || t.xmin::text, '|' ORDER BY t::text), '')) AS d
               FROM ${table} AS t WHERE ${table === "public.tenants" ? "t.id" : "t.tenant_id"}=$1`,
              [tenant],
            )
          ).rows[0],
        );

        digest[table] = `${readInteger(row.n)}:${readText(row.d)}`;
      }

      expect(digest["public.posted_gifts"]).toMatch(/^1:/);

      return digest;
    }

    async function readPageSignedIn(who: Staff, session: string) {
      await role(db, null);
      await db.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({
            session_id: session,
            sub: who.user,
            role: "authenticated",
          }),
          JSON.stringify({
            "x-asym-tenant": who.tenant,
            "x-asym-assignment": who.assignment,
          }),
        ],
      );
      await role(db, "authenticated");
      const page = await attempt(db, READ_PAGE, [null]);
      await role(db, null);
      await db.query(
        "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
      );

      return page;
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");

      try {
        fx = await seedTwoTenants(db);
        const A: Side = fx.A;
        finance = await staff(db, A, "finance");
        admin = await staff(db, A, "admin");
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id='99-0011223' WHERE id=$1",
          [A.entity],
        );

        const planted = await giftIntake(db, A);

        const plantedEvent = await storeEvent(db, A, {
          amount: planted.amount,
        });

        await recordReference(db, planted.donationId, plantedEvent.pi);

        const observed = await db.query(
          `INSERT INTO public.payment_observations
             (tenant_id, donation_id, event_id, provider_account_ref, livemode, payment_object_id,
              effect_kind, provider_created_at, amount, currency)
           VALUES ($1,$2,$3,$4,false,$5,'succeeded',now(),$6,'usd')`,
          [
            A.tenant,
            planted.donationId,
            plantedEvent.id,
            A.account,
            plantedEvent.pi,
            planted.amount,
          ],
        );

        assert.strictEqual(observed.rowCount, 1);
        ids.planted = planted.donationId;

        const late = await giftIntake(db, A);
        const latePi = `pi_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
        await recordReference(db, late.donationId, latePi);
        await role(db, null);
        await db.query(
          "UPDATE public.donations SET status='abandoned', abandoned_by='staff' WHERE id=$1",
          [late.donationId],
        );

        const lateEvent = await storeEvent(db, A, {
          pi: latePi,
          amount: late.amount,
        });

        assert.deepInclude(await work(db, lateEvent.id), {
          outcome: "case_opened",
          kind: "paid_after_abandon",
        });
        ids.afterAbandon = late.donationId;

        const staged = await giftIntake(db, A);
        await pay(db, staged);
        ids.staged = staged.donationId;
        const postedIntake = await giftIntake(db, A);
        await pay(db, postedIntake);
        const stage = readStagedGift(await giftOf(db, postedIntake.donationId));

        const revision = readText(
          readRow(
            (
              await db.query(
                "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id=$1",
                [stage.id],
              )
            ).rows[0],
          ).rev,
        );

        const approved = await asCaller(
          db,
          admin,
          "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5) AS r",
          [A.tenant, stage.id, revision, randomUUID(), "Post the fixture gift"],
        );

        assert.strictEqual(approved.ok, true, approved.message);
        ids.posted = postedIntake.donationId;
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    });

    afterAll(async () => {
      try {
        if (fx !== undefined) {
          const made = {
            tenants: [fx.A.tenant, fx.B.tenant],
            users: [finance, admin].flatMap((person) =>
              person === undefined ? [] : [person.user],
            ),
          };

          await removeTenantsAndLogins(db, made);
          assert.deepEqual(await leftovers(db, made), {});
        }
      } finally {
        await db.end();
      }
    });

    it("reports both unstaged payments, counts the staged and the posted gift, records that one run, and leaves every other row of the organization in every schema byte-for-byte as it was, private posted commands and refund reservations included", () =>
      inTx(db, async () => {
        const session = await createProviderSession(
          db,
          finance.user,
          fx.A.tenant,
        );

        const runs = "public.giving_reconciliation_runs";
        const before = await moneyDigest(fx.A.tenant);
        expect(before[runs]).toMatch(/^0:/);
        const page = await readPageSignedIn(finance, session);
        expect(page.ok, page.message).toBe(true);

        const unstaged = [
          readText(ids.planted),
          readText(ids.afterAbandon),
        ].sort();

        const checkedCounts = { intakes: 4, paid: 4, staged: 2, posted: 1 };
        expect(readRow(page.rows[0]).page).toMatchObject({
          status: "failed",
          nextCursor: null,
          checkedCounts,
          findings: unstaged.map((donationId) => ({
            donationId,
            reason: "paid_not_staged",
          })),
        });
        const after = await moneyDigest(fx.A.tenant);
        expect(after[runs]).toMatch(/^1:/);
        expect({ ...after, [runs]: before[runs] }).toEqual(before);

        const recorded = await db.query(
          "SELECT id, status, checked_counts FROM public.giving_reconciliation_runs WHERE tenant_id=$1",
          [fx.A.tenant],
        );

        expect(recorded.rows).toEqual([
          {
            id: readColumn(page.rows[0], "page", "runId"),
            status: "failed",
            checked_counts: checkedCounts,
          },
        ]);
      }));
  },
);
