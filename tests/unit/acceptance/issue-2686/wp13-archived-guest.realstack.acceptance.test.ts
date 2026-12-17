import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  commitImportRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  readImportBatchRpc,
  reverseImportChunkRpc,
  reverseImportRpc,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import { claimFor, ok } from "./wp13-3-harness";
import {
  existingDonor,
  giftIntake,
  giftOf,
  identityRows,
  inTx,
  intakeRow,
  moneyRows,
  pay,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  work,
} from "../issue-2681/wp8a-rest1-harness";
import type { Fixture } from "../issue-2681/wp8a-rest1-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)("AL-2686 guest gifts after import reversal", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const email = uniqueEmail();

  const contact = {
    email: ` ${email.toUpperCase()} `,
    first: "Ann",
    last: "Lee",
  };

  let fx: Fixture;

  beforeAll(async () => {
    await connectImportSuite(db);
    fx = await seedTwoTenants(db);
    const member = await staff(db, fx.A, "admin");

    const user = await db.query<{ email: string }>(
      "SELECT email FROM auth.users WHERE id = $1",
      [member.user],
    );

    const admin = { ...member, email: user.rows[0]!.email };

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
    const bytes = Buffer.from(`${JSON.stringify(row)}\n`);
    ok(
      await stageImportChunkRpc(
        db,
        parseImportChunk(claim, { bytes, eof: true }),
      ),
    );

    const ready = ok(
      await readImportBatchRpc(db, admin, { p_batch_id: id, p_after: 0 }),
    );

    expect(ready.state).toBe("ready");
    ok(
      await commitImportRpc(db, admin, {
        p_batch_id: id,
        p_digest: ready.digest!,
        p_expected: ready.expected!,
        p_reason: "Checked donor import",
      }),
    );

    const applied = ok(
      await applyImportChunkRpc(db, {
        p_batch_id: id,
        p_attempt: (await claimFor(db, "apply", id)).attempt,
      }),
    );

    expect(applied.state).toBe("committed");
    ok(
      await reverseImportRpc(db, admin, {
        p_batch_id: id,
        p_action: "reverse",
        p_reason: "Wrong donor file",
      }),
    );

    const reversed = ok(
      await reverseImportChunkRpc(db, {
        p_batch_id: id,
        p_attempt: (await claimFor(db, "reverse", id)).attempt,
      }),
    );

    expect(reversed.state).toBe("reversed");
  });

  afterAll(async () => {
    try {
      if (fx) {
        await deactivateTestBatches(db, [fx.A.tenant, fx.B.tenant]);
      }
    } finally {
      await db.end();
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

    return rows[0];
  }

  it("records the payment once and leaves an exact archived match unassigned for staff review", () =>
    inTx(db, async () => {
      const archived = await archivedDonor();
      expect(archived).toMatchObject({
        name: "Ann Lee",
        email,
        status: "archived",
        import_archived_at: expect.any(Date),
        archived_at: expect.any(Date),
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
      expect(await intakeRow(db, intake.donationId)).toMatchObject({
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
      expect(await archivedDonor()).toEqual(archived);
      expect(await identityRows(db, fx.A.tenant)).toEqual(before);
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

        return rows[0]!.body;
      };

      const installed = await definition();
      const [header, forward] = migration.split("-- Down ends");

      if (!header || !forward) {
        throw new Error("Missing import rollback boundary");
      }

      const before = await identityRows(db, fx.A.tenant);

      await db.query(guestPatch(header.replaceAll(/^-- ?/gm, "")));
      expect(await definition()).not.toContain("import_archived_at");

      const intake = await giftIntake(db, fx.A, { contact });
      const { outcome } = await pay(db, intake);

      expect(outcome).toMatchObject({
        effect: "succeeded",
        status: "completed",
        donor_id: null,
      });
      expect(await giftOf(db, intake.donationId)).toMatchObject({
        donor_id: null,
        donor_match_status: "needs_review",
      });
      expect(await identityRows(db, fx.A.tenant)).toEqual(before);

      await db.query(guestPatch(forward));
      expect(await definition()).toBe(installed);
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
      expect(await giftOf(db, other.donationId)).toMatchObject({
        donor_id: donor,
        donor_match_status: "needs_review",
      });
    }));
});
