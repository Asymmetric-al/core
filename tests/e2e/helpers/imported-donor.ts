import { randomUUID } from "node:crypto";

import type { FileRow } from "@asym/database/types";
import type pg from "pg";

import {
  applyImportChunkRpc,
  callAsActor,
  claimImportChunkRpc,
  commitImportRpc,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  sha256Hex,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "../../unit/acceptance/issue-2686/wp13-0-harness";
import type { ImportActor } from "../../unit/acceptance/issue-2686/wp13-0-harness";
import { readRowId } from "../../fixtures/pg-results";
import { requireValue } from "./require-value";

const SOURCE = "legacy_crm";
const REASON = "The donors gave us these addresses";

type Answered<T> = { ok: true; value: T } | { ok: false; message: string };

function answered<T>(result: Answered<T>): T {
  if (!result.ok) {
    throw new Error(result.message);
  }

  return result.value;
}

async function importAdmin(
  db: pg.Client,
  tenant: string,
  user: string,
): Promise<ImportActor> {
  const email = `import-admin-${user}@example.test`;
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, email],
  );

  const inserted = await db.query(
    `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
     VALUES ($1, $2, 'staff', 'finance', true, true) RETURNING id`,
    [user, tenant],
  );

  return { user, assignment: readRowId(inserted.rows[0]), tenant, email };
}

function donorWithOneGift(email: string, fund: string): FileRow[] {
  const donor = randomUUID();

  return [
    {
      kind: "donor",
      source: SOURCE,
      external_id: donor,
      name: "Imported Giver",
      email,
    },
    {
      kind: "gift",
      source: SOURCE,
      external_id: randomUUID(),
      donor_ref: `ext:${donor}`,
      gift_date: "2024-03-15",
      currency: "usd",
      amount: "2500",
      is_anonymous: false,
      lines: [{ kind: "fund", target_ref: `core:${fund}`, amount: "2500" }],
    },
  ];
}

async function claimChunk(
  db: pg.Client,
  phase: "validate" | "apply",
  batchId: string,
): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const claim = answered(
      await claimImportChunkRpc(db, { p_phase: phase }, batchId),
    );

    if (claim) {
      return claim.attempt;
    }

    await db.query("SELECT pg_catalog.pg_sleep(0.25)");
  }

  throw new Error(`The import's ${phase} step was never due.`);
}

export async function importConfirmedDonor(
  db: pg.Client,
  tenant: string,
  email: string,
  fund: string,
  adminId: string,
): Promise<void> {
  const admin = await importAdmin(db, tenant, adminId);
  const rows = donorWithOneGift(email, fund);
  const lines = rows.map((row) => JSON.stringify(row));

  try {
    const { batch_id: batchId } = answered(
      await issueImportUploadRpc(db, admin, {
        p_source: SOURCE,
        p_request_id: randomUUID(),
      }),
    );

    answered(await startImportDryRunRpc(db, admin, { p_batch_id: batchId }));
    answered(
      await stageImportChunkRpc(db, {
        p_batch_id: batchId,
        p_attempt: await claimChunk(db, "validate", batchId),
        p_offset: 0,
        p_next: Buffer.byteLength(`${lines.join("\n")}\n`),
        p_rows: rows.map((row, index) => ({
          row_no: index + 1,
          raw_hash: sha256Hex(requireValue(lines[index], "import line")),
          row,
          code: null,
        })),
        p_eof: true,
      }),
    );

    const ready = answered(
      await readImportBatchRpc(db, admin, { p_batch_id: batchId, p_after: 0 }),
    );

    if (ready.state !== "ready") {
      throw new Error(
        `The import's check refused rows: ${JSON.stringify(ready.errors)}`,
      );
    }

    let { state } = answered(
      await commitImportRpc(db, admin, {
        p_batch_id: batchId,
        p_digest: ready.digest,
        p_expected: ready.expected,
        p_reason: "Reviewed the dry run totals",
      }),
    );

    while (state === "committing") {
      ({ state } = answered(
        await applyImportChunkRpc(db, {
          p_batch_id: batchId,
          p_attempt: await claimChunk(db, "apply", batchId),
        }),
      ));
    }

    if (state !== "committed") {
      throw new Error(`The import ended as ${state}.`);
    }

    const confirmed = await callAsActor(
      db,
      admin,
      "SELECT public.confirm_import_addresses($1, 'confirm', $2)",
      [batchId, REASON],
    );

    if (!confirmed.ok) {
      throw new Error(confirmed.message);
    }
  } finally {
    await resetRole(db);
  }
}
