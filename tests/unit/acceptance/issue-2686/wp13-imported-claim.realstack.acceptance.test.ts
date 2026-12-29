import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type {
  FileRow,
  ImportDonorFileRow,
  ImportDonorType,
  Parsed,
  Status,
} from "@asym/database/types";

import { importStatusSchema } from "../../../../packages/api/src/admin/crm/imports/contract";
import {
  readColumn,
  readRequiredRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import {
  backendPid,
  migration,
  waitsOn,
  waitsOrSettles,
} from "../issue-2678/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  callAsActor,
  callAsService,
  commitImportRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
  sha256Hex,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type {
  ImportActor,
  ImportTenantFixture,
  ImportWorld,
} from "./wp13-0-harness";
import {
  annualActivity,
  applyUntilSettled,
  claimFor,
  ok,
} from "./wp13-3-harness";

const SOME_TEXT: unknown = expect.any(String);

const SOURCE = "legacy_crm";
const REASON = "The donors gave us these addresses";

const CONFIRM =
  "SELECT public.confirm_import_addresses(p_batch_id => $1, p_action => $2, p_reason => $3) AS r";

const newEmail = (label: string) =>
  `wp13-claim-${label}-${randomUUID().slice(0, 8)}@example.test`;

const digest = (token: string) =>
  createHash("sha256").update(token, "utf-8").digest();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2686 WP13: a donor from a confirmed import claims their record",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const second = new Client({ connectionString: ADMIN_URL });
    const createdTenants: string[] = [];

    beforeAll(async () => {
      await connectImportSuite(db);
      await second.connect();
    });

    afterAll(async () => {
      try {
        await deactivateTestBatches(db, createdTenants);
      } finally {
        await second.end();
        await db.end();
      }
    });

    async function world(): Promise<ImportWorld> {
      const w = await seedImportWorld(db);
      createdTenants.push(w.A.tenant, w.B.tenant);

      return w;
    }

    function donor(
      externalId: string,
      email: string | null,
      type?: ImportDonorType,
    ): FileRow {
      const row: ImportDonorFileRow = {
        kind: "donor",
        source: SOURCE,
        external_id: externalId,
        name: `Donor ${externalId}`,
        email,
      };

      if (type) {
        row.type = type;
      }

      return row;
    }

    const fund = (): FileRow => ({
      kind: "fund",
      source: SOURCE,
      external_id: "f-1",
      name: "General fund",
      restriction_class: "unrestricted",
    });

    const gift = (donorId: string): FileRow => ({
      kind: "gift",
      source: SOURCE,
      external_id: `g-${donorId}`,
      donor_ref: `ext:${donorId}`,
      gift_date: "2024-03-15",
      currency: "usd",
      amount: "2500",
      is_anonymous: false,
      lines: [{ kind: "fund", target_ref: "ext:f-1", amount: "2500" }],
    });

    async function dryRun(side: ImportTenantFixture, rows: FileRow[]) {
      const { batch_id } = ok(
        await issueImportUploadRpc(db, side.admin, {
          p_source: SOURCE,
          p_request_id: randomUUID(),
        }),
      );

      ok(await startImportDryRunRpc(db, side.admin, { p_batch_id: batch_id }));
      const claim = await claimFor(db, "validate", batch_id);
      const lines = rows.map((row) => JSON.stringify(row));

      const parsed: Parsed[] = rows.map((row, index) => ({
        row_no: index + 1,
        raw_hash: sha256Hex(lines[index] ?? ""),
        row,
        code: null,
      }));

      ok(
        await stageImportChunkRpc(db, {
          p_batch_id: batch_id,
          p_attempt: claim.attempt,
          p_offset: 0,
          p_next: Buffer.byteLength(`${lines.join("\n")}\n`),
          p_rows: parsed,
          p_eof: true,
        }),
      );

      return ok(
        await readImportBatchRpc(db, side.admin, {
          p_batch_id: batch_id,
          p_after: 0,
        }),
      );
    }

    async function startImport(
      side: ImportTenantFixture,
      rows: FileRow[],
    ): Promise<string> {
      const status = await dryRun(side, rows);
      const { batch_id } = status;
      expect(status).toMatchObject({ state: "ready", rejected: 0 });
      ok(
        await commitImportRpc(db, side.admin, {
          p_batch_id: batch_id,
          p_digest: status.digest,
          p_expected: status.expected,
          p_reason: "Reviewed the dry run totals",
        }),
      );

      return batch_id;
    }

    async function importFile(
      side: ImportTenantFixture,
      rows: FileRow[],
    ): Promise<string> {
      const batchId = await startImport(side, rows);
      const run = await applyUntilSettled(db, batchId);
      expect(
        run.ticks.map((t) => (t.ok ? t.value.state : t.message)).at(-1),
      ).toBe("committed");

      return batchId;
    }

    async function change(
      actor: ImportActor,
      batchId: string,
      action: "confirm" | "withdraw",
      options: {
        reason?: string;
        headers?: Record<string, string>;
      } = {},
    ): Promise<Status | string> {
      const result = await callAsActor<{ r: unknown }>(
        db,
        actor,
        CONFIRM,
        [batchId, action, options.reason ?? REASON],
        options.headers,
      );

      return result.ok
        ? importStatusSchema.parse(result.rows[0]?.r)
        : (result.code ?? result.message);
    }

    async function confirm(side: ImportTenantFixture, batchId: string) {
      await expect(
        change(side.admin, batchId, "confirm"),
      ).resolves.toMatchObject({
        batch_id: batchId,
        addresses: { confirmed_at: SOME_TEXT, withdrawn_at: null },
      });
    }

    async function login(email: string): Promise<string> {
      await resetRole(db);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, email],
      );
      await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
        user,
      ]);

      return user;
    }

    const visitor = (user: string, side: ImportTenantFixture): ImportActor => ({
      user,
      tenant: side.tenant,
      assignment: "",
      email: "",
    });

    const inOrganization = (side: ImportTenantFixture) => ({
      "x-asym-tenant": side.tenant,
    });

    async function lastReason(user: string): Promise<string | null> {
      await resetRole(db);

      const { rows } = await db.query<{ reason: string | null }>(
        `SELECT COALESCE(details->>'reason', details->>'outcome', action) AS reason
           FROM public.audit_logs
          WHERE user_id = $1 AND action LIKE 'account_claim%'
          ORDER BY created_at DESC LIMIT 1`,
        [user],
      );

      return rows[0]?.reason ?? null;
    }

    async function ask(user: string, side: ImportTenantFixture) {
      const started = await callAsActor<{ r: unknown }>(
        db,
        visitor(user, side),
        "SELECT public.start_account_claim($1) AS r",
        [side.tenant],
        inOrganization(side),
      );

      expect(started).toEqual({
        ok: true,
        rows: [{ r: { status: "received" } }],
      });

      return await lastReason(user);
    }

    async function openClaims(user: string): Promise<string[]> {
      await resetRole(db);

      return (
        await db.query<{ id: string }>(
          "SELECT id FROM public.account_claim_requests WHERE requested_by = $1 AND status = 'pending' ORDER BY created_at",
          [user],
        )
      ).rows.map((row) => row.id);
    }

    async function mailToken(user: string): Promise<string> {
      const [claim] = await openClaims(user);
      const token = randomBytes(32).toString("base64url");

      const issued = await callAsService(
        db,
        "SELECT (public.issue_account_claim_token($1, $2)->>'issued')::boolean AS issued",
        [claim, digest(token)],
      );

      expect(issued).toEqual({ ok: true, rows: [{ issued: true }] });

      return token;
    }

    async function press(
      user: string,
      side: ImportTenantFixture,
      token: string,
    ) {
      const answer = await callAsActor<{ r: unknown }>(
        db,
        visitor(user, side),
        "SELECT public.redeem_account_claim($1, $2)->>'status' AS r",
        [side.tenant, token],
        inOrganization(side),
      );

      return answer.ok ? answer.rows[0]?.r : answer.code;
    }

    async function linkedOrganizations(user: string): Promise<string[]> {
      await resetRole(db);

      return (
        await db.query<{ tenant_id: string }>(
          "SELECT tenant_id FROM public.account_links WHERE user_id = $1",
          [user],
        )
      ).rows.map((row) => row.tenant_id);
    }

    async function auditCount(batchId: string, action: string) {
      await resetRole(db);

      return (
        await db.query(
          "SELECT id FROM public.audit_logs WHERE resource_type = 'import_batch' AND resource_id = $1 AND action = $2",
          [batchId, action],
        )
      ).rows.length;
    }

    async function donorOf(side: ImportTenantFixture, email: string) {
      await resetRole(db);

      return readRequiredRow(
        (
          await db.query<{ id: string; party_id: string }>(
            "SELECT id, party_id FROM public.donors WHERE tenant_id = $1 AND email_normalized = public.normalize_email($2)",
            [side.tenant, email],
          )
        ).rows[0],
      );
    }

    it("links the donor to their record and shows its gifts as recorded in the previous system", async () => {
      const { A } = await world();
      const email = newEmail("ann");

      const batch = await importFile(A, [
        fund(),
        donor("ann", email),
        gift("ann"),
      ]);

      const user = await login(email);

      await confirm(A, batch);
      await expect(ask(user, A)).resolves.toBe("claim_opened");
      const token = await mailToken(user);
      await expect(press(user, A, token)).resolves.toBe("linked");
      await expect(linkedOrganizations(user)).resolves.toEqual([A.tenant]);

      const membership = readRowId(
        (
          await db.query(
            "SELECT id FROM authz.memberships WHERE user_id = $1 AND tenant_id = $2 AND role = 'donor' AND is_active",
            [user, A.tenant],
          )
        ).rows[0],
      );

      const history = await annualActivity(
        db,
        { user, tenant: A.tenant, assignment: membership, email },
        2024,
      );

      expect(
        history.ok ? history.rows.flatMap((page) => page.gifts) : history,
      ).toMatchObject([{ source: "previous_system" }]);
    });

    async function withDonorHost(run: (host: string) => Promise<void>) {
      await resetRole(db);

      const added = await db.query(
        "INSERT INTO private.core_surface_hosts (surface, host) VALUES ('donor_account', 'donor.imported-claim.example.test') ON CONFLICT (surface) DO NOTHING",
      );

      try {
        const { rows } = await db.query(
          "SELECT host FROM private.core_surface_hosts WHERE surface = 'donor_account'",
        );

        await run(readText(readColumn(rows[0], "host")));
      } finally {
        await resetRole(db);

        if (added.rowCount === 1) {
          await db.query(
            "DELETE FROM private.core_surface_hosts WHERE surface = 'donor_account'",
          );
        }
      }
    }

    async function tokenAfterRegistration(
      side: ImportTenantFixture,
      user: string,
      email: string,
      host: string,
    ) {
      await resetRole(db);
      const selector = randomBytes(32).toString("base64url");
      const landing = randomBytes(32);
      const token = randomBytes(32).toString("base64url");
      await db.query(
        "UPDATE public.protected_action_links SET status = 'replaced', sealed_credential = NULL, seal_version = NULL WHERE tenant_id = $1 AND recipient_user_id = $2",
        [side.tenant, user],
      );
      await db.query(
        `INSERT INTO public.protected_action_links
           (tenant_id, kind, surface, host, name_generation, recipient_user_id, recipient_email_normalized,
            recipient_epoch, selector, verifier_digest_version, verifier_digest, seal_version, sealed_credential,
            landing_digest, landing_expires_at, expires_at, status, redeemed_at, names_giving_history)
         VALUES ($1, 'registration', 'donor_account', $2, 0, $3, public.normalize_email($4),
                 private.login_link_epoch($3), $5, 1, $6, 3, $7,
                 $8, now() + interval '10 minutes', now() + interval '30 minutes', 'redeemed', now(), true)`,
        [
          side.tenant,
          host,
          user,
          email,
          selector,
          randomBytes(32),
          randomBytes(64),
          landing,
        ],
      );

      const answer = await callAsService<{ issued: boolean }>(
        db,
        "SELECT (public.issue_account_claim_after_link($1, $2, 0, $3, $4)->>'issued')::boolean AS issued",
        [selector, landing, user, digest(token)],
      );

      if (!answer.ok) {
        throw new Error(answer.message);
      }

      return answer.rows[0]?.issued ? token : null;
    }

    it("adds the record with the link that finishes a new account, only while the import is confirmed", async () => {
      const { A } = await world();
      const email = newEmail("new-account");
      const batch = await importFile(A, [donor("ann", email)]);
      const user = await login(email);

      await withDonorHost(async (host) => {
        await expect(ask(user, A)).resolves.toBe("email_unproven");
        await expect(
          tokenAfterRegistration(A, user, email, host),
        ).resolves.toBeNull();

        await confirm(A, batch);
        await expect(ask(user, A)).resolves.toBe("claim_opened");
        const token = await tokenAfterRegistration(A, user, email, host);
        await expect(press(user, A, readText(token))).resolves.toBe("linked");
        await expect(linkedOrganizations(user)).resolves.toEqual([A.tenant]);
      });
    });

    async function expectRollbackRefused(suffix: string, message: string) {
      const expectedMessage: unknown = expect.stringContaining(message);
      const rollback = migration(suffix).replace(/([^/]+)$/, "rollback_$1");

      await resetRole(db);
      await db.query("BEGIN");

      try {
        await expect(db.query(migrationBody(rollback))).rejects.toMatchObject({
          code: "23514",
          message: expectedMessage,
        });
      } finally {
        await db.query("ROLLBACK");
      }
    }

    it("refuses to roll back the purpose of a registration link even after it was opened", async () => {
      const { A } = await world();
      const email = newEmail("link-purpose");
      const user = await login(email);

      await withDonorHost(async (host) => {
        await tokenAfterRegistration(A, user, email, host);
        await expectRollbackRefused(
          "al2671_registration_link_claims_record",
          "Registration links",
        );

        const { rows } = await db.query(
          "SELECT names_giving_history FROM public.protected_action_links WHERE tenant_id = $1 AND recipient_user_id = $2",
          [A.tenant, user],
        );

        expect(rows).toEqual([{ names_giving_history: true }]);
      });
    });

    it("refuses to roll back withdrawn confirmations and keeps the audit and claimed history", async () => {
      const { A } = await world();
      const email = newEmail("kept");
      const batch = await importFile(A, [donor("kept", email)]);
      const user = await login(email);

      await confirm(A, batch);
      await expect(ask(user, A)).resolves.toBe("claim_opened");
      await expect(press(user, A, await mailToken(user))).resolves.toBe(
        "linked",
      );
      await expect(change(A.admin, batch, "withdraw")).resolves.toMatchObject({
        addresses: { withdrawn_at: SOME_TEXT },
      });
      await expectRollbackRefused(
        "al2671_imported_donor_claim",
        "Import address confirmations",
      );
      await expect(
        auditCount(batch, "import.addresses_confirmed"),
      ).resolves.toBe(1);
      await expect(
        auditCount(batch, "import.addresses_withdrawn"),
      ).resolves.toBe(1);
      await expect(linkedOrganizations(user)).resolves.toEqual([A.tenant]);
    });

    it("refuses while nobody has confirmed the import, and leaves no claim", async () => {
      const { A } = await world();
      const email = newEmail("unconfirmed");
      const batch = await importFile(A, [donor("ann", email)]);
      const user = await login(email);

      await expect(ask(user, A)).resolves.toBe("email_unproven");
      await expect(openClaims(user)).resolves.toEqual([]);

      const status = ok(
        await readImportBatchRpc(db, A.admin, {
          p_batch_id: batch,
          p_after: 0,
        }),
      );

      expect(status.addresses).toBeNull();
    });

    it("counts one organization's confirmation in that organization only", async () => {
      const { A, B } = await world();
      const email = newEmail("both");
      const batch = await importFile(A, [donor("ann", email)]);
      await importFile(B, [donor("ann", email)]);
      const user = await login(email);

      await confirm(A, batch);
      await expect(ask(user, B)).resolves.toBe("email_unproven");
      await expect(ask(user, A)).resolves.toBe("claim_opened");
      await expect(press(user, A, await mailToken(user))).resolves.toBe(
        "linked",
      );
      await expect(ask(user, B)).resolves.toBe("email_unproven");
      await expect(linkedOrganizations(user)).resolves.toEqual([A.tenant]);
    });

    it("is confirmed only by an administrator of the import's organization, under their assignment, with a reason, once it has started", async () => {
      const { A, B } = await world();
      const rows = [donor("ann", newEmail("guard"))];
      const batch = await importFile(A, rows);

      await expect(change(A.finance, batch, "confirm")).resolves.toBe("42501");
      await expect(change(B.admin, batch, "confirm")).resolves.toBe("P0002");
      await expect(
        change(B.admin, batch, "confirm", {
          headers: {
            "x-asym-tenant": A.tenant,
            "x-asym-assignment": B.admin.assignment,
          },
        }),
      ).resolves.toBe("42501");
      await expect(
        change(A.admin, batch, "confirm", {
          headers: { "x-asym-tenant": A.tenant },
        }),
      ).resolves.toBe("42501");
      await expect(
        change(A.admin, batch, "confirm", { reason: " \n" }),
      ).resolves.toBe("22023");
      await expect(
        auditCount(batch, "import.addresses_confirmed"),
      ).resolves.toBe(0);

      const upload = ok(
        await issueImportUploadRpc(db, A.admin, {
          p_source: SOURCE,
          p_request_id: randomUUID(),
        }),
      );

      await expect(change(A.admin, upload.batch_id, "confirm")).resolves.toBe(
        "55000",
      );

      const running = await startImport(A, [donor("bo", newEmail("running"))]);
      await confirm(A, running);
      await applyUntilSettled(db, running);

      const direct = await callAsActor(
        db,
        A.admin,
        "SELECT * FROM private.import_address_confirmations",
      );

      expect(direct).toMatchObject({ ok: false, code: "42501" });
    });

    it("never counts an address that changed after the import, not even when it is changed back", async () => {
      const { A } = await world();
      const before = newEmail("before");
      const after = newEmail("after");
      const batch = await importFile(A, [donor("ann", before)]);
      await confirm(A, batch);
      const { id } = await donorOf(A, before);
      const oldLogin = await login(before);
      const newLogin = await login(after);

      const move = async (email: string) => {
        await resetRole(db);
        await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
          id,
          email,
        ]);
      };

      await expect(ask(oldLogin, A)).resolves.toBe("claim_opened");
      const token = await mailToken(oldLogin);
      await move(after);
      await expect(press(oldLogin, A, token)).resolves.toBe("refused");
      await expect(lastReason(oldLogin)).resolves.toBe("contact_changed");
      await expect(ask(newLogin, A)).resolves.toBe("email_unproven");
      await move(before);
      await expect(ask(oldLogin, A)).resolves.toBe("email_unproven");
      await expect(linkedOrganizations(oldLogin)).resolves.toEqual([]);
    });

    it("leaves out organizations, shared mailboxes and restricted people, and takes a donor without a type as a person", async () => {
      const { A } = await world();
      const domain = `${randomUUID().slice(0, 8)}.example.test`;

      const emails = {
        untyped: newEmail("untyped"),
        person: newEmail("person"),
        church: newEmail("church"),
        foundation: newEmail("foundation"),
        organization: newEmail("organization"),
        info: `Info@${domain}`,
        tagged: `no-reply+gifts@${domain}`,
        placeholder: `${randomUUID()}@example.com`,
        restricted: newEmail("restricted"),
      };

      const batch = await importFile(A, [
        donor("untyped", emails.untyped),
        donor("person", emails.person, "individual"),
        donor("church", emails.church, "church"),
        donor("foundation", emails.foundation, "foundation"),
        donor("organization", emails.organization, "organization"),
        donor("info", emails.info),
        donor("tagged", emails.tagged),
        donor("placeholder", emails.placeholder),
        donor("restricted", emails.restricted),
      ]);

      await confirm(A, batch);
      const { party_id } = await donorOf(A, emails.restricted);
      await db.query(
        "UPDATE public.parties SET security_level = 'restricted', public_alias = 'Friend', security_level_source = 'manual' WHERE id = $1",
        [party_id],
      );

      const outcomes: Record<string, string | null> = {};

      for (const [label, email] of Object.entries(emails)) {
        outcomes[label] = await ask(await login(email.toLowerCase()), A);
      }

      expect(outcomes).toEqual({
        untyped: "claim_opened",
        person: "claim_opened",
        church: "email_unproven",
        foundation: "email_unproven",
        organization: "email_unproven",
        info: "email_unproven",
        tagged: "email_unproven",
        placeholder: "email_unproven",
        restricted: "email_unproven",
      });
    });

    it("takes no file in which two donors have the same address", async () => {
      const { A } = await world();
      const email = newEmail("pair");

      const status = await dryRun(A, [
        donor("ann", email),
        donor("ben", ` ${email.toUpperCase()} `),
      ]);

      expect(status).toMatchObject({ rejected: 1 });
      expect(status.state).not.toBe("ready");
    });

    it("leaves out an address that another person of the organization shares, whoever holds it, also when that is learned after the link was sent", async () => {
      const { A, B } = await world();
      const shared = newEmail("shared");
      const late = newEmail("late");
      const hidden = newEmail("hidden");
      const alone = newEmail("alone");

      const batch = await importFile(A, [
        donor("shared", shared),
        donor("late", late),
        donor("hidden", hidden),
        donor("hidden-too", hidden.replace("@", "\u200B@")),
        donor("alone", alone),
        donor("housemate", null),
      ]);

      const elsewhere = await importFile(B, [donor("neighbour", null)]);
      await confirm(A, batch);

      const without = async (side: ImportTenantFixture, batchId: string) =>
        readRequiredRow(
          (
            await db.query<{ id: string; party_id: string }>(
              "SELECT id, party_id FROM public.donors WHERE tenant_id = $1 AND import_batch_id = $2 AND email IS NULL",
              [side.tenant, batchId],
            )
          ).rows[0],
        );

      const share = async (
        side: ImportTenantFixture,
        partyId: string,
        email: string,
      ) => {
        await resetRole(db);
        await db.query(
          "INSERT INTO public.crm_shared_mailboxes (tenant_id, party_id, email_normalized, identity) VALUES ($1, $2, $3, $4)",
          [side.tenant, partyId, email, randomUUID()],
        );
      };

      const housemate = await without(A, batch);
      await share(A, housemate.party_id, shared);
      await share(B, (await without(B, elsewhere)).party_id, alone);

      await expect(ask(await login(shared), A)).resolves.toBe("email_unproven");
      await expect(ask(await login(hidden), A)).resolves.toBe("email_unproven");
      await expect(ask(await login(alone), A)).resolves.toBe("claim_opened");

      const lateLogin = await login(late);
      await expect(ask(lateLogin, A)).resolves.toBe("claim_opened");
      const token = await mailToken(lateLogin);
      await share(A, housemate.party_id, late);
      await expect(press(lateLogin, A, token)).resolves.toBe("refused");
      await expect(linkedOrganizations(lateLogin)).resolves.toEqual([]);

      const { id } = await donorOf(A, late);
      await db.query(
        "INSERT INTO public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id) VALUES ($1, $2, $3)",
        [A.tenant, housemate.id, id],
      );
      await expect(ask(lateLogin, A)).resolves.toBe("claim_opened");
    });

    it("leaves out both people whose addresses differ only by a hidden character, in every script and place, and nobody else", async () => {
      const { A } = await world();

      const pairs = [
        ...[
          `ann-${randomUUID().slice(0, 8)}@\u0E42\u0E23\u0E07.example.test`,
          `\u0E42\u0E23\u0E07${randomUUID().slice(0, 8)}@school.example.test`,
        ].map((clean) => ({
          clean,
          twin: clean.replace("\u0E42", "\u0E42\u200B"),
        })),
        ...[
          "\u115F",
          "\u2800",
          "\u3164",
          "\u2065",
          "\uFFF0",
          "\u{13441}",
          "\u{1D159}",
        ].map((hidden, n) => {
          const clean = newEmail(`latin${n}`);

          return { clean, twin: clean.replace("@", `${hidden}@`) };
        }),
      ];

      const single = [
        `\u0E42\u0E23${randomUUID().slice(0, 8)}@school.example.test`,
        `jos\u00E9-${randomUUID().slice(0, 8)}@school.example.test`,
        newEmail("single"),
      ];

      const batch = await importFile(A, [
        ...pairs.flatMap(({ clean, twin }, n) => [
          donor(`clean-${n}`, clean),
          donor(`twin-${n}`, twin),
        ]),
        ...single.map((email, n) => donor(`single-${n}`, email)),
      ]);

      await confirm(A, batch);
      await resetRole(db);

      const { rows } = await db.query<{ email: string; eligible: boolean }>(
        `SELECT email, private.import_address_confirmed(tenant_id, id) AS eligible
           FROM public.donors WHERE tenant_id = $1 AND import_batch_id = $2`,
        [A.tenant, batch],
      );

      expect(rows).toHaveLength(pairs.length * 2 + single.length);
      expect(
        rows
          .filter(({ eligible }) => eligible)
          .map(({ email }) => email)
          .toSorted(),
      ).toEqual(single.toSorted());
    });

    it("needs no second look at an address of plain characters, because each of them is its own key", async () => {
      const { rows } = await db.query(
        `SELECT count(*)::int AS characters,
                count(*) FILTER (
                  WHERE private.crm_email_key(stored) IS DISTINCT FROM stored
                     OR stored ~ '[^\\u0021-\\u007E]'
                )::int AS changed
           FROM generate_series(33, 126) AS code,
                public.normalize_email('a' || chr(code) || 'b@school.example.test') AS stored`,
      );

      expect(rows).toEqual([{ characters: 94, changed: 0 }]);
    });

    it("stops unused links when it is withdrawn, keeps the links already made, and can be confirmed again", async () => {
      const { A } = await world();
      const early = newEmail("early");
      const late = newEmail("late");

      const batch = await importFile(A, [
        donor("early", early),
        donor("late", late),
      ]);

      await confirm(A, batch);
      const earlyLogin = await login(early);
      const lateLogin = await login(late);
      await ask(earlyLogin, A);
      await ask(lateLogin, A);
      await expect(
        press(earlyLogin, A, await mailToken(earlyLogin)),
      ).resolves.toBe("linked");
      const unused = await mailToken(lateLogin);

      await expect(
        change(A.secondAdmin, batch, "withdraw"),
      ).resolves.toMatchObject({
        addresses: {
          confirmed_at: SOME_TEXT,
          withdrawn_at: SOME_TEXT,
        },
      });
      await expect(press(lateLogin, A, unused)).resolves.toBe("refused");
      await expect(lastReason(lateLogin)).resolves.toBe("not_pending");
      await expect(ask(lateLogin, A)).resolves.toBe("email_unproven");
      await expect(linkedOrganizations(earlyLogin)).resolves.toEqual([
        A.tenant,
      ]);
      await expect(
        auditCount(batch, "import.addresses_withdrawn"),
      ).resolves.toBe(1);

      await confirm(A, batch);
      await expect(ask(lateLogin, A)).resolves.toBe("claim_opened");
    });

    it("does not revive a link sent before a withdrawal, and closes no other claim", async () => {
      const { A, B } = await world();
      const stopped = newEmail("stopped");
      const giver = newEmail("giver");
      const elsewhere = newEmail("elsewhere");
      const finished = newEmail("finished");

      const batch = await importFile(A, [
        donor("stopped", stopped),
        donor("giver", giver),
        donor("finished", finished),
      ]);

      const otherBatch = await importFile(B, [donor("elsewhere", elsewhere)]);
      await confirm(A, batch);
      await confirm(B, otherBatch);
      const { id: giverId } = await donorOf(A, giver);
      await db.query(
        "UPDATE private.donor_email_provenance SET email_source = 'giver' WHERE tenant_id = $1 AND donor_id = $2",
        [A.tenant, giverId],
      );

      const stoppedLogin = await login(stopped);
      const giverLogin = await login(giver);
      const elsewhereLogin = await login(elsewhere);
      await ask(stoppedLogin, A);
      await ask(giverLogin, A);
      await ask(elsewhereLogin, B);
      const sentBefore = await mailToken(stoppedLogin);
      const giverToken = await mailToken(giverLogin);
      const elsewhereToken = await mailToken(elsewhereLogin);
      const finishedLogin = await login(finished);
      await ask(finishedLogin, A);
      await press(finishedLogin, A, await mailToken(finishedLogin));

      await expect(change(A.admin, batch, "withdraw")).resolves.toMatchObject({
        addresses: { withdrawn_at: SOME_TEXT },
      });

      const { rows: kept } = await db.query(
        "SELECT status FROM public.account_claim_requests WHERE requested_by = $1",
        [finishedLogin],
      );

      expect(kept).toEqual([{ status: "verified" }]);
      await confirm(A, batch);

      await expect(press(stoppedLogin, A, sentBefore)).resolves.toBe("refused");
      await expect(linkedOrganizations(stoppedLogin)).resolves.toEqual([]);
      await expect(press(giverLogin, A, giverToken)).resolves.toBe("linked");
      await expect(press(elsewhereLogin, B, elsewhereToken)).resolves.toBe(
        "linked",
      );
    });

    it("closes only the claims of people from the import that is withdrawn", async () => {
      const { A } = await world();
      const kept = newEmail("kept");
      const closed = newEmail("closed");
      const first = await importFile(A, [donor("kept", kept)]);
      const next = await importFile(A, [donor("closed", closed)]);
      await confirm(A, first);
      await confirm(A, next);
      const keptLogin = await login(kept);
      const closedLogin = await login(closed);
      await ask(keptLogin, A);
      await ask(closedLogin, A);
      const keptToken = await mailToken(keptLogin);
      const { party_id } = await donorOf(A, kept);

      const setSecurity = async (level: string, alias: string | null) => {
        await resetRole(db);
        await db.query(
          "UPDATE public.parties SET security_level = $2, public_alias = $3, security_level_source = 'manual' WHERE id = $1",
          [party_id, level, alias],
        );
      };

      await setSecurity("restricted", "Friend");
      await expect(change(A.admin, next, "withdraw")).resolves.toMatchObject({
        addresses: { withdrawn_at: SOME_TEXT },
      });

      await expect(openClaims(keptLogin)).resolves.toHaveLength(1);
      await expect(openClaims(closedLogin)).resolves.toEqual([]);

      await setSecurity("standard", null);
      await expect(press(keptLogin, A, keptToken)).resolves.toBe("linked");
    });

    it("refuses once a reversal has started and for an archived person, without an error", async () => {
      const { A } = await world();
      const reversedEmail = newEmail("reversed");
      const archivedEmail = newEmail("archived");

      const batch = await importFile(A, [
        donor("reversed", reversedEmail),
        donor("archived", archivedEmail),
      ]);

      await confirm(A, batch);
      const reversedLogin = await login(reversedEmail);
      const archivedLogin = await login(archivedEmail);
      await ask(reversedLogin, A);
      await ask(archivedLogin, A);
      const reversedToken = await mailToken(reversedLogin);
      const archivedToken = await mailToken(archivedLogin);

      const { party_id } = await donorOf(A, archivedEmail);
      await db.query(
        "UPDATE public.parties SET import_archived_at = now() WHERE id = $1",
        [party_id],
      );
      await expect(press(archivedLogin, A, archivedToken)).resolves.toBe(
        "refused",
      );
      await expect(lastReason(archivedLogin)).resolves.toBe("email_unproven");

      ok(
        await reverseImportRpc(db, A.admin, {
          p_batch_id: batch,
          p_action: "reverse",
          p_reason: "Wrong file",
        }),
      );
      await expect(press(reversedLogin, A, reversedToken)).resolves.toBe(
        "refused",
      );
      await expect(lastReason(reversedLogin)).resolves.toBe("email_unproven");
      await expect(change(A.admin, batch, "confirm")).resolves.toBe("55000");
      await expect(change(A.admin, batch, "withdraw")).resolves.toMatchObject({
        state: "reversing",
        addresses: { withdrawn_at: SOME_TEXT },
      });
    });

    it("leaves unclaimed people to the reversal, sends nothing and records a repeat once", async () => {
      const { A } = await world();
      const claimed = newEmail("claimed");
      const quiet = newEmail("quiet");

      const batch = await importFile(A, [
        donor("claimed", claimed),
        donor("quiet", quiet),
      ]);

      const sent = async () => {
        await resetRole(db);

        const { rows } = await db.query(
          `SELECT (SELECT count(*) FROM public.email_send_logs WHERE tenant_id = $1)
               || ' mails, '
               || (SELECT count(*) FROM public.workflow_dispatch_requests WHERE tenant_id = $1)
               || ' requests' AS sent`,
          [A.tenant],
        );

        return readText(readColumn(rows[0], "sent"));
      };

      const before = await sent();
      await confirm(A, batch);
      await confirm(A, batch);
      await expect(
        auditCount(batch, "import.addresses_confirmed"),
      ).resolves.toBe(1);
      await expect(sent()).resolves.toEqual(before);

      const provenance = await db.query(
        `SELECT p.email_source, p.email_revision::int, b.touched_at
           FROM private.import_bindings AS b
           JOIN private.donor_email_provenance AS p ON p.tenant_id = b.tenant_id AND p.donor_id = b.target_id
          WHERE b.batch_id = $1`,
        [batch],
      );

      expect(provenance.rows).toEqual([
        { email_source: "unproven", email_revision: 1, touched_at: null },
        { email_source: "unproven", email_revision: 1, touched_at: null },
      ]);

      const user = await login(claimed);
      await ask(user, A);
      await expect(press(user, A, await mailToken(user))).resolves.toBe(
        "linked",
      );
      ok(
        await reverseImportRpc(db, A.admin, {
          p_batch_id: batch,
          p_action: "reverse",
          p_reason: "Wrong file",
        }),
      );
      const claim = await claimFor(db, "reverse", batch);
      ok(
        await reverseImportChunkRpc(db, {
          p_batch_id: batch,
          p_attempt: claim.attempt,
        }),
      );

      const results = await db.query<{ result: string }>(
        "SELECT result FROM private.import_outcomes WHERE batch_id = $1 AND phase = 'reverse' ORDER BY row_no",
        [batch],
      );

      expect(results.rows).toEqual([
        { result: "skipped" },
        { result: "archived" },
      ]);
      await expect(linkedOrganizations(user)).resolves.toEqual([A.tenant]);
    });

    it("takes the token only from the login it was issued to, once", async () => {
      const { A } = await world();
      const email = newEmail("own");
      const other = newEmail("other");
      const batch = await importFile(A, [donor("own", email)]);
      await confirm(A, batch);
      const user = await login(email);
      const stranger = await login(other);
      await ask(user, A);
      const token = await mailToken(user);

      await expect(press(stranger, A, token)).resolves.toBe("refused");
      await expect(lastReason(stranger)).resolves.toBe("wrong_user");
      await expect(press(user, A, token)).resolves.toBe("linked");
      await expect(press(user, A, token)).resolves.toBe("refused");
      await expect(lastReason(user)).resolves.toBe("already_redeemed");
    });

    async function openAs(client: Client, user: string, tenant: string) {
      await client.query("BEGIN");
      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({ sub: user, role: "authenticated" }),
          JSON.stringify({ "x-asym-tenant": tenant }),
        ],
      );
      await client.query("SET LOCAL ROLE authenticated");
    }

    async function raceWorld(label: string) {
      const { A } = await world();
      const email = newEmail(label);
      const batch = await importFile(A, [donor(label, email)]);
      await confirm(A, batch);
      const user = await login(email);
      await ask(user, A);
      const token = await mailToken(user);
      ok(
        await reverseImportRpc(db, A.admin, {
          p_batch_id: batch,
          p_action: "reverse",
          p_reason: "Wrong file",
        }),
      );
      await resetRole(db);
      await db.query(
        "UPDATE private.import_batches SET reverse_started_at = NULL WHERE id = $1",
        [batch],
      );

      return { A, batch, user, token };
    }

    const ARCHIVE =
      "SELECT tenant_guard.archive_import_person($1, $2, 1)->>'result' AS r";

    const REDEEM = "SELECT public.redeem_account_claim($1, $2)->>'status' AS r";

    const answerOf = (rows: unknown[]) => readText(readColumn(rows[0], "r"));

    it("refuses cleanly when the person is archived while the claim waits for them", async () => {
      const { A, batch, user, token } = await raceWorld("archive-first");
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
        A.tenant,
      ]);
      expect(answerOf((await db.query(ARCHIVE, [A.tenant, batch])).rows)).toBe(
        "archived",
      );

      await openAs(second, user, A.tenant);
      const holder = await backendPid(db);
      const waiter = await backendPid(second);
      const redeeming = second.query(REDEEM, [A.tenant, token]);

      try {
        await expect(
          waitsOrSettles(db, redeeming, waiter, holder),
        ).resolves.toBe("waiting");
      } finally {
        await db.query("COMMIT");
      }

      expect(answerOf((await redeeming).rows)).toBe("refused");
      await second.query("COMMIT");
      await expect(lastReason(user)).resolves.toBe("email_unproven");
      await expect(linkedOrganizations(user)).resolves.toEqual([]);
    });

    it("keeps the person when their claim is redeemed first", async () => {
      const { A, batch, user, token } = await raceWorld("claim-first");
      await openAs(second, user, A.tenant);
      expect(
        answerOf((await second.query(REDEEM, [A.tenant, token])).rows),
      ).toBe("linked");

      const third = new Client({ connectionString: ADMIN_URL });
      await third.connect();

      try {
        await third.query("BEGIN");
        await third.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [A.tenant],
        );
        const waiter = await backendPid(third);
        const holder = await backendPid(second);
        const archiving = third.query(ARCHIVE, [A.tenant, batch]);
        await waitsOn(db, waiter, holder);
        await second.query("COMMIT");
        expect(answerOf((await archiving).rows)).toBe("skipped");
        await third.query("COMMIT");
      } finally {
        await third.end();
      }

      await expect(linkedOrganizations(user)).resolves.toEqual([A.tenant]);
    });

    it("lets a claim that already read the confirmation finish while a reversal starts, and refuses the next one", async () => {
      const { A } = await world();
      const first = newEmail("during");
      const next = newEmail("next");

      const batch = await importFile(A, [
        donor("during", first),
        donor("next", next),
      ]);

      await confirm(A, batch);
      const firstLogin = await login(first);
      const nextLogin = await login(next);
      await ask(firstLogin, A);
      await ask(nextLogin, A);
      const firstToken = await mailToken(firstLogin);
      const nextToken = await mailToken(nextLogin);

      await openAs(second, firstLogin, A.tenant);
      expect(
        answerOf((await second.query(REDEEM, [A.tenant, firstToken])).rows),
      ).toBe("linked");
      ok(
        await reverseImportRpc(db, A.admin, {
          p_batch_id: batch,
          p_action: "reverse",
          p_reason: "Wrong file",
        }),
      );
      await second.query("COMMIT");
      await expect(linkedOrganizations(firstLogin)).resolves.toEqual([
        A.tenant,
      ]);
      await expect(press(nextLogin, A, nextToken)).resolves.toBe("refused");
      await expect(lastReason(nextLogin)).resolves.toBe("email_unproven");
    });
  },
);
