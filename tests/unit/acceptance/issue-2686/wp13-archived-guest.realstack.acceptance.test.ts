import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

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

import { readRequiredRow, readRows } from "../../../fixtures/pg-results";
import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import {
  approveStagedGiftArgs,
  relinkStagedGiftDonorArgs,
} from "../../../../packages/api/src/admin/contribution-operations/session-command-args";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  commitImportRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  reverseImportChunkRpc,
  reverseImportRpc,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import { applyUntilSettled, claimFor, ok } from "./wp13-3-harness";
import {
  asCaller,
  endClean,
  existingDonor,
  giftIntake,
  giftOf,
  identityRows,
  inTx,
  intakeRow,
  moneyRows,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  work,
} from "../issue-2681/wp8a-rest1-harness";
import type { Fixture } from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)("AL-2686 guest gifts after import reversal", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const email = uniqueEmail();
  const monthlyEmail = uniqueEmail();
  const group = randomUUID();

  const contact = {
    email: ` ${email.toUpperCase()} `,
    first: "Ann",
    last: "Lee",
  };

  let fx: Fixture;
  const createdTenants: string[] = [];

  async function bindMonthlyGift() {
    const { tenant, entity, binding, account } = fx.A;

    await db.query(
      `INSERT INTO public.recurring_groups
         (id, tenant_id, legal_entity_id, binding_id, provider_account_id, livemode,
          currency, cadence, cover_fees, pm_class, is_anonymous, surface, key_digest,
          req_digest, needs_proof, commitment_status, commitment_revision)
       VALUES ($1, $2, $3, $4, $5, false, 'usd', 'monthly', false, 'card', false,
               'website', $6, $7, false, 'pending', 1)`,
      [group, tenant, entity, binding, account, randomUUID(), randomUUID()],
    );
    await db.query(
      `INSERT INTO public.recurring_intake_contacts
         (group_id, tenant_id, email, first_name, last_name, email_confirmed)
       VALUES ($1, $2, $3, 'Ann', 'Lee', false)`,
      [group, tenant, monthlyEmail],
    );

    const line = await db.query(
      `INSERT INTO public.recurring_lines
         (tenant_id, group_id, legal_entity_id, line_num, missionary_id, is_fee_cover, status)
       SELECT b.tenant_id, $2, $3, 1, b.target_id, false, 'active'
         FROM private.import_bindings b
        WHERE b.tenant_id = $1 AND b.source = 'legacy-crm' AND b.external_id = 'recipient'`,
      [tenant, group, entity],
    );

    expect(line.rowCount).toBe(1);

    const match = await db.query<{
      giver: { via: string; needs_proof: boolean };
    }>("SELECT private.recurring_giver($1, $2, NULL) AS giver", [
      tenant,
      group,
    ]);

    expect(readRequiredRow(match.rows[0]).giver).toMatchObject({
      via: "email_match",
      needs_proof: true,
    });
  }

  beforeAll(async () => {
    await connectImportSuite(db);
    fx = await seedTwoTenants(db);
    createdTenants.push(fx.A.tenant, fx.B.tenant);
    const member = await staff(db, fx.A, "admin");

    const user = await db.query<{ email: string }>(
      "SELECT email FROM auth.users WHERE id = $1",
      [member.user],
    );

    const admin = { ...member, email: readRequiredRow(user.rows[0]).email };

    const row = {
      kind: "donor",
      source: "legacy-crm",
      external_id: "guest",
      name: "Ann Lee",
      email,
    };

    const { batch_id: id } = ok(
      await issueImportUploadRpc(db, admin, {
        p_source: row.source,
        p_request_id: randomUUID(),
      }),
    );

    ok(await startImportDryRunRpc(db, admin, { p_batch_id: id }));
    const claim = await claimFor(db, "validate", id);

    const people = [
      {
        kind: "worker",
        source: row.source,
        external_id: "recipient",
        legal_name: "Monthly recipient",
        legal_entity_id: fx.A.entity,
      },
      row,
      { ...row, external_id: "monthly", email: monthlyEmail },
    ];

    const bytes = Buffer.from(
      people.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
    );

    ok(
      await stageImportChunkRpc(
        db,
        parseImportChunk(claim, { bytes, eof: true }),
      ),
    );

    const ready = ok(
      await readImportBatchRpc(db, admin, { p_batch_id: id, p_after: 0 }),
    );

    assert.deepEqual(ready.errors, []);
    assert.strictEqual(ready.state, "ready");
    ok(
      await commitImportRpc(db, admin, {
        p_batch_id: id,
        p_digest: ready.digest,
        p_expected: ready.expected,
        p_reason: "Checked donor import",
      }),
    );

    const { ticks } = await applyUntilSettled(db, id, people.length + 1);
    assert.strictEqual(ticks.map(ok).at(-1)?.state, "committed");
    await resetRole(db);
    await bindMonthlyGift();
    ok(
      await reverseImportRpc(db, admin, {
        p_batch_id: id,
        p_action: "reverse",
        p_reason: "Wrong donor file",
      }),
    );

    for (let i = 0; i <= people.length; i += 1) {
      const reversed = ok(
        await reverseImportChunkRpc(db, {
          p_batch_id: id,
          p_attempt: (await claimFor(db, "reverse", id)).attempt,
        }),
      );

      if (reversed.state !== "reversing") {
        assert.strictEqual(reversed.state, "reversed");

        return;
      }
    }

    throw new Error("The import did not finish reversing");
  });

  afterAll(async () => {
    try {
      if (createdTenants.length > 0) {
        await deactivateTestBatches(db, createdTenants);
      }
    } finally {
      await endClean(db);
    }
  });

  async function archivedDonor() {
    const { rows } = await db.query(
      `SELECT d.id, d.name, d.email, d.status, p.import_archived_at, b.archived_at, b.touched_at
         FROM private.import_bindings b
         JOIN public.donors d ON d.tenant_id = b.tenant_id AND d.id = b.target_id
         JOIN public.parties p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
        WHERE b.tenant_id = $1 AND b.kind = 'donor' AND b.external_id = 'guest'`,
      [fx.A.tenant],
    );

    return readRows(rows)[0];
  }

  it("preserves the donor and worker on a monthly gift before an invoice in review is posted", async () => {
    const { rows } = await db.query<{
      external_id: string;
      touched: boolean;
      archived: boolean;
      result: string;
      donor_status: string | null;
    }>(
      `SELECT b.external_id, b.touched_at IS NOT NULL AS touched,
              p.import_archived_at IS NOT NULL AS archived, o.result, d.status AS donor_status
         FROM private.import_bindings b
         JOIN public.parties p ON p.tenant_id = b.tenant_id AND p.id = b.party_id
         JOIN private.import_outcomes o ON o.tenant_id = b.tenant_id
          AND o.batch_id = b.batch_id AND o.row_no = b.row_no AND o.phase = 'reverse'
         JOIN public.recurring_groups g ON g.tenant_id = b.tenant_id AND g.id = $2
         JOIN public.recurring_lines l ON l.tenant_id = g.tenant_id AND l.group_id = g.id
         LEFT JOIN public.donors d ON d.tenant_id = b.tenant_id AND d.id = b.target_id
        WHERE b.tenant_id = $1 AND b.source = 'legacy-crm'
          AND (g.donor_id = b.target_id OR l.missionary_id = b.target_id)
        ORDER BY b.external_id`,
      [fx.A.tenant, group],
    );

    expect(rows).toEqual([
      {
        external_id: "monthly",
        touched: true,
        archived: false,
        result: "skipped",
        donor_status: "active",
      },
      {
        external_id: "recipient",
        touched: true,
        archived: false,
        result: "skipped",
        donor_status: null,
      },
    ]);
  });

  it("records the payment once and leaves an exact archived match unassigned for staff review", () =>
    inTx(db, async () => {
      const archived = await archivedDonor();
      const archivedAt: unknown = expect.any(Date);
      expect(archived).toMatchObject({
        name: "Ann Lee",
        email,
        status: "archived",
        import_archived_at: archivedAt,
        archived_at: archivedAt,
        touched_at: null,
      });
      const before = await identityRows(db, fx.A.tenant);
      const intake = await giftIntake(db, fx.A, { contact });
      const { outcome, pi } = await pay(db, intake);
      expect(outcome).toMatchObject({
        outcome: "applied",
        effect: "succeeded",
        status: "completed",
        donor_id: null,
      });
      const replay = await storeEvent(db, fx.A, { pi, amount: intake.amount });
      await expect(work(db, replay.id)).resolves.toMatchObject({
        outcome: "no_change",
      });
      const money = await moneyRows(db, fx.A.tenant);
      expect(money.intakes).toHaveLength(1);
      await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject({
        status: "completed",
        donor_id: null,
      });
      expect(money.gifts).toMatchObject([
        {
          donation_id: intake.donationId,
          donor_id: null,
          donor_match_status: "needs_review",
          status: "needs_review",
          amount: String(intake.amount),
        },
      ]);
      expect(money.observations).toMatchObject([
        {
          payment_object_id: pi,
          effect_kind: "succeeded",
          amount: String(intake.amount),
        },
      ]);
      expect(money.audit).toMatchObject([
        { details: { donor_id: null, giver_resolved_by: "archived_donor" } },
      ]);
      await expect(archivedDonor()).resolves.toEqual(archived);
      await expect(identityRows(db, fx.A.tenant)).resolves.toEqual(before);
    }));

  it("lets staff relink the unassigned archived-match gift to a donor and then post it once (ISM-20)", () =>
    inTx(db, async () => {
      const finance = await staff(db, fx.A, "finance");
      const intake = await giftIntake(db, fx.A, { contact });
      await pay(db, intake);

      const gift = await giftOf(db, intake.donationId);
      expect(gift).toMatchObject({
        donor_id: null,
        status: "needs_review",
      });
      const giftId = String(gift?.id);

      const call = async (
        fn: "approve_and_post_staged_gift" | "relink_staged_gift_donor",
        args:
          | ReturnType<typeof approveStagedGiftArgs>
          | ReturnType<typeof relinkStagedGiftDonorArgs>,
      ) => {
        const entries = Object.entries(args);

        const list = entries
          .map(([name], i) => `${name} => $${i + 1}`)
          .join(", ");

        return await asCaller(
          db,
          finance,
          `SELECT public.${fn}(${list}) AS r`,
          entries.map(([, value]) => value),
        );
      };

      const revision = async () => {
        await role(db, null);

        const { rows } = await db.query<{ updated_at: string }>(
          "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
          [giftId],
        );

        return readRequiredRow(rows[0]).updated_at;
      };

      const approve = async (
        idempotencyKey: string,
        expectedUpdatedAt: string,
      ) =>
        await call(
          "approve_and_post_staged_gift",
          approveStagedGiftArgs({
            tenantId: fx.A.tenant,
            stagedGiftId: giftId,
            expectedUpdatedAt,
            idempotencyKey,
            reason: "Reviewed guest attribution",
          }),
        );

      const unlinked = await approve(randomUUID(), await revision());

      expect(unlinked).toMatchObject({ ok: false, code: "23514" });
      expect(unlinked.message).toContain("staged_gift_donor_required");

      const relink = async (donorId: string) =>
        await call(
          "relink_staged_gift_donor",
          relinkStagedGiftDonorArgs({
            tenantId: fx.A.tenant,
            stagedGiftId: giftId,
            donorId,
            expectedUpdatedAt: await revision(),
            reason: "Payer confirmed by phone",
            surface: "contribution_hub",
            confirmed: true,
          }),
        );

      const outside = await existingDonor(db, fx.B, {
        name: "Ann Lee",
        email: uniqueEmail("other-tenant"),
      });

      await expect(relink(outside)).resolves.toMatchObject({
        ok: false,
        code: "P0002",
      });
      await expect(giftOf(db, intake.donationId)).resolves.toMatchObject({
        donor_id: null,
      });

      const donor = await existingDonor(db, fx.A, {
        name: "Ann Lee",
        email: uniqueEmail("relinked"),
      });

      expect(outcomeOf(await relink(donor))).toMatchObject({
        staged_gift_id: giftId,
        donation_id: intake.donationId,
        from_donor_id: null,
        donor_id: donor,
      });
      await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject({
        donor_id: donor,
      });
      await expect(giftOf(db, intake.donationId)).resolves.toMatchObject({
        donor_id: donor,
        donor_match_status: "corrected",
        status: "needs_review",
      });

      const key = randomUUID();
      const ready = await revision();
      const posted = outcomeOf(await approve(key, ready));

      expect(posted).toMatchObject({
        staged_gift_id: giftId,
        duplicate: false,
      });
      expect(posted.posted_gift_id).toBeTruthy();
      expect(outcomeOf(await approve(key, ready))).toMatchObject({
        posted_gift_id: posted.posted_gift_id,
        duplicate: true,
      });
    }));

  it("keeps the archived email unassigned after rollback and restores the full check on reapplication", () =>
    inTx(db, async () => {
      const migration = readFileSync(
        "supabase/migrations/20270242010000_al2686_wp13_people.sql",
        "utf-8",
      ).replaceAll("\r\n", "\n");

      const guestPatch = (source: string) => {
        const start = source.indexOf("DO $guest$");
        const end = source.indexOf("\n$guest$;", start);

        if (start === -1 || end === -1) {
          throw new Error("Missing guest attribution migration step");
        }

        return source.slice(start, end + "\n$guest$;".length);
      };

      const definition = async () => {
        const { rows } = await db.query<{ body: string }>(
          "SELECT pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure) AS body",
        );

        return readRequiredRow(rows[0]).body;
      };

      const installed = await definition();
      const [header, forward] = migration.split("-- Down ends");

      if (!header || !forward) {
        throw new Error("Missing import rollback boundary");
      }

      const before = await identityRows(db, fx.A.tenant);

      await db.query(guestPatch(header.replaceAll(/^-- ?/gm, "")));
      await expect(definition()).resolves.not.toContain("import_archived_at");

      const intake = await giftIntake(db, fx.A, { contact });
      const { outcome } = await pay(db, intake);

      expect(outcome).toMatchObject({
        effect: "succeeded",
        status: "completed",
        donor_id: null,
      });
      await expect(giftOf(db, intake.donationId)).resolves.toMatchObject({
        donor_id: null,
        donor_match_status: "needs_review",
      });
      await expect(identityRows(db, fx.A.tenant)).resolves.toEqual(before);

      await db.query(guestPatch(forward));
      await expect(definition()).resolves.toBe(installed);
    }));

  it("matches an active donor with the same email in another tenant and still holds a different name", () =>
    inTx(db, async () => {
      const donor = await existingDonor(db, fx.B, { name: "Ann Lee", email });
      const match = await giftIntake(db, fx.B, { contact });
      expect((await pay(db, match)).outcome).toMatchObject({
        donor_id: donor,
        holds: [],
      });

      const other = await giftIntake(db, fx.B, {
        contact: { ...contact, first: "Sam" },
      });

      expect((await pay(db, other)).outcome).toMatchObject({
        donor_id: donor,
        holds: ["name_mismatch"],
      });
      await expect(giftOf(db, other.donationId)).resolves.toMatchObject({
        donor_id: donor,
        donor_match_status: "needs_review",
      });
    }));
});
