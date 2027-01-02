import type { Client } from "pg";
import { expect } from "vitest";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";

const RELEASED = "private.accounting_release_gifts";
const KEY = "accounting_release_gifts_intent_key";

export async function duplicateRelease(
  db: Client,
  org: Books,
  entry: string,
  preparation = 1,
  laterRelease?: string,
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT g.release_id FROM ${RELEASED} AS g
       JOIN private.accounting_entries AS e
         ON e.tenant_id = g.tenant_id AND e.posting_intent_id = g.posting_intent_id
      WHERE e.tenant_id = $1 AND e.id = $2`,
    [org.tenant, entry],
  );

  expect(rows).toHaveLength(1);
  const release = readText(readRow(rows[0]).release_id);

  if (laterRelease !== undefined) {
    expect(laterRelease).not.toBe(release);
  }

  const damaged = {
    fault: "release_incomplete",
    release_id: laterRelease ?? release,
  };

  const missing = {
    fault: "guard_missing",
    guard: `accounting_release_gifts.${KEY}`,
  };

  await expect(faultsIn(db, org, preparation)).resolves.toStrictEqual([]);

  await db.query(`ALTER TABLE ${RELEASED} DROP CONSTRAINT ${KEY}`);
  await behindTheGuards(
    db,
    [RELEASED],
    `INSERT INTO ${RELEASED}
     SELECT n.* FROM ${RELEASED} AS g
       JOIN private.accounting_entries AS e
         ON e.tenant_id = g.tenant_id AND e.posting_intent_id = g.posting_intent_id
      CROSS JOIN LATERAL jsonb_populate_record(
        g, jsonb_build_object('release_id', $3::uuid, 'ordinal', g.ordinal + 500)) AS n
      WHERE e.tenant_id = $1 AND e.id = $2`,
    [org.tenant, entry, damaged.release_id],
  );

  const findings = await faultsIn(db, org, preparation);

  return { findings, missing, damaged };
}
