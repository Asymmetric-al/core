import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect } from "vitest";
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
  readText,
} from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { backendPid, migration, waitsOrSettles } from "../issue-2678/harness";
import {
  ADMIN_URL,
  callAsActor,
  callAsService,
  commitImportRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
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
import { applyUntilSettled, claimFor, ok } from "./wp13-3-harness";

export const SOME_TEXT: unknown = expect.any(String);

export const SOURCE = "legacy_crm";
const REASON = "The donors gave us these addresses";

const CONFIRM =
  "SELECT public.confirm_import_addresses(p_batch_id => $1, p_action => $2, p_reason => $3) AS r";

export const newEmail = (label: string) =>
  `wp13-claim-${label}-${randomUUID().slice(0, 8)}@example.test`;

const digest = (token: string) =>
  createHash("sha256").update(token, "utf-8").digest();

export function importedClaimFixtures() {
  const db = new Client({ connectionString: ADMIN_URL });
  const second = new Client({ connectionString: ADMIN_URL });
  const createdTenants: string[] = [];

  async function setup() {
    await connectImportSuite(db);
    await second.connect();
  }

  async function teardown() {
    try {
      await deactivateTestBatches(db, createdTenants);
    } finally {
      await second.end();
      await db.end();
    }
  }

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
    await expect(change(side.admin, batchId, "confirm")).resolves.toMatchObject(
      {
        batch_id: batchId,
        addresses: { confirmed_at: SOME_TEXT, withdrawn_at: null },
      },
    );
  }

  async function login(email: string): Promise<string> {
    await resetRole(db);
    const user = randomUUID();
    await db.query(
      "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
      [user, email],
    );
    await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [user]);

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

  async function issueClaimToken(user: string) {
    const [claim] = await openClaims(user);
    expect(claim).toBeDefined();
    const token = randomBytes(32).toString("base64url");

    const issued = await callAsService(
      db,
      "SELECT (public.issue_account_claim_token($1, $2)->>'issued')::boolean AS issued",
      [claim, digest(token)],
    );

    return { issued, token };
  }

  async function mailToken(user: string): Promise<string> {
    const { issued, token } = await issueClaimToken(user);
    expect(issued).toEqual({ ok: true, rows: [{ issued: true }] });

    return token;
  }

  async function press(user: string, side: ImportTenantFixture, token: string) {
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

  async function recordOrganization(side: ImportTenantFixture, email: string) {
    const { id, party_id } = await donorOf(side, email);

    const columns = await db.query<{ has_kind: boolean }>(
      `SELECT EXISTS (
         SELECT FROM pg_catalog.pg_attribute
          WHERE attrelid = 'public.parties'::regclass
            AND attname = 'party_kind' AND NOT attisdropped
       ) AS has_kind`,
    );

    if (readRequiredRow(columns.rows[0]).has_kind) {
      const recorded = await db.query<{ kind: string }>(
        "SELECT private.record_party_kind($1, $2, 'org', 'staff', NULL, 'Local charity') AS kind",
        [side.tenant, party_id],
      );

      expect(recorded.rows).toEqual([{ kind: "org" }]);

      return;
    }

    const updated = await db.query(
      "UPDATE public.donors SET type = 'organization' WHERE tenant_id = $1 AND id = $2",
      [side.tenant, id],
    );

    expect(updated.rowCount).toBe(1);
  }

  async function withRestrictedParty(
    partyId: string,
    run: () => Promise<void>,
  ) {
    await resetRole(db);

    const { rows } = await db.query<{
      security_level: string;
      public_alias: string | null;
      security_level_source: string;
    }>(
      "SELECT security_level, public_alias, security_level_source FROM public.parties WHERE id = $1",
      [partyId],
    );

    const original = readRequiredRow(rows[0]);

    const update = `UPDATE public.parties
       SET security_level = $2, public_alias = $3, security_level_source = $4
     WHERE id = $1`;

    try {
      await db.query(update, [partyId, "restricted", "Friend", "manual"]);
      await run();
    } finally {
      await resetRole(db);
      await db.query(update, [
        partyId,
        original.security_level,
        original.public_alias,
        original.security_level_source,
      ]);
    }
  }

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

  async function registrationLink(
    side: ImportTenantFixture,
    user: string,
    email: string,
    host: string,
    writer = db,
  ) {
    await resetRole(writer);
    const selector = randomBytes(32).toString("base64url");
    const landing = randomBytes(32);
    await writer.query(
      "UPDATE public.protected_action_links SET status = 'replaced', sealed_credential = NULL, seal_version = NULL WHERE tenant_id = $1 AND recipient_user_id = $2",
      [side.tenant, user],
    );
    await writer.query(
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

    async function issue() {
      const token = randomBytes(32).toString("base64url");

      const answer = await callAsService<{
        result: { issued: boolean; retry?: boolean };
      }>(
        db,
        "SELECT public.issue_account_claim_after_link($1, $2, 0, $3, $4) AS result",
        [selector, landing, user, digest(token)],
      );

      if (!answer.ok) {
        throw new Error(answer.message);
      }

      const { issued, retry } = readRequiredRow(answer.rows[0]).result;

      return { token: issued ? token : null, retry: retry === true };
    }

    return { selector, issue };
  }

  async function busyRegistration(
    lock: "party" | "login" | "pending claim",
    run: (
      side: ImportTenantFixture,
      batch: string,
      user: string,
      link: Awaited<ReturnType<typeof registrationLink>>,
    ) => Promise<void>,
  ) {
    const { A } = await world();
    const email = newEmail("busy");
    const batch = await importFile(A, [donor("busy", email)]);
    const user = await login(email);
    await confirm(A, batch);

    const { party_id: party } = await donorOf(A, email);

    await withDonorHost(async (host) => {
      const link = await registrationLink(A, user, email, host);

      if (lock === "pending claim") {
        await expect(ask(user, A)).resolves.toBe("claim_opened");
        await mailToken(user);
      }

      await resetRole(second);
      await second.query("BEGIN");

      try {
        if (lock === "party") {
          const held = await second.query(
            "SELECT id FROM public.parties WHERE id = $1 FOR UPDATE",
            [party],
          );

          expect(held.rowCount).toBe(1);
        } else if (lock === "login") {
          await second.query(
            "SELECT pg_advisory_xact_lock(hashtext('donor_party_writer'), hashtext($1::text || ':' || $2::text))",
            [A.tenant, user],
          );
        } else {
          const held = await second.query(
            "SELECT id FROM public.account_claim_requests WHERE requested_by = $1 AND status = 'pending' FOR UPDATE",
            [user],
          );

          expect(held.rowCount).toBe(1);
        }

        await expect(ask(user, A)).resolves.toBe("claim_already_open");
        await expect(link.issue()).resolves.toEqual({
          token: null,
          retry: true,
        });
        await expect(linkedOrganizations(user)).resolves.toEqual([]);
      } finally {
        await second.query("ROLLBACK");
      }

      await run(A, batch, user, link);
    });
  }

  async function expectRollbackRefused(
    suffix: string,
    message: string,
    isolate: () => Promise<void>,
    write?: () => Promise<void>,
  ) {
    const expectedMessage: unknown = expect.stringContaining(message);
    const rollback = migration(suffix).replace(/([^/]+)$/, "rollback_$1");
    const body = migrationBody(rollback);

    await resetRole(db);
    await db.query("BEGIN");

    try {
      await isolate();

      if (!write) {
        await expect(db.query(body)).rejects.toMatchObject({
          code: "23514",
          message: expectedMessage,
        });

        return;
      }

      await resetRole(second);
      await second.query("BEGIN");

      try {
        await write();
        const waiter = await backendPid(db);
        const holder = await backendPid(second);
        const running = db.query(body);

        await expect(
          waitsOrSettles(second, running, waiter, holder),
        ).resolves.toBe("waiting");
        await second.query("COMMIT");
        await expect(running).rejects.toMatchObject({
          code: "23514",
          message: expectedMessage,
        });
      } catch (error) {
        await second.query("ROLLBACK");
        throw error;
      }
    } finally {
      await db.query("ROLLBACK");
    }
  }

  async function isolateLink(selector?: string) {
    await db.query(
      `UPDATE public.protected_action_links SET names_giving_history = false
        WHERE names_giving_history AND selector IS DISTINCT FROM $1`,
      [selector ?? null],
    );

    const { rows } = await db.query(
      "SELECT selector, status FROM public.protected_action_links WHERE names_giving_history",
    );

    expect(rows).toEqual(selector ? [{ selector, status: "replaced" }] : []);
  }

  async function isolateConfirmation(batch?: string) {
    await db.query(
      "DELETE FROM private.import_address_confirmations WHERE batch_id IS DISTINCT FROM $1",
      [batch ?? null],
    );

    const { rows } = await db.query(
      "SELECT batch_id, withdrawn_at IS NOT NULL AS withdrawn FROM private.import_address_confirmations",
    );

    expect(rows).toEqual(batch ? [{ batch_id: batch, withdrawn: true }] : []);
  }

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

  async function rollBackOnFailure(
    clients: Client[],
    run: () => Promise<void>,
  ) {
    try {
      await run();
    } catch (error) {
      await Promise.all(clients.map((client) => client.query("ROLLBACK")));
      throw error;
    }
  }

  return {
    db,
    second,
    setup,
    teardown,
    world,
    donor,
    fund,
    gift,
    dryRun,
    startImport,
    importFile,
    change,
    confirm,
    login,
    lastReason,
    ask,
    openClaims,
    issueClaimToken,
    mailToken,
    press,
    linkedOrganizations,
    auditCount,
    donorOf,
    recordOrganization,
    withRestrictedParty,
    withDonorHost,
    registrationLink,
    busyRegistration,
    expectRollbackRefused,
    isolateLink,
    isolateConfirmation,
    openAs,
    raceWorld,
    rollBackOnFailure,
  };
}
