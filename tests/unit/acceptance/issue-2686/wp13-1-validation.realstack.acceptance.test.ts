import { randomUUID } from "node:crypto";

import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  callAsActor,
  claimImportChunkRpc,
  deactivateTestBatches,
  issueImportUploadRpc,
  readImportBatchRpc,
  seedImportWorld,
  setImportsEnabled,
  sha256Hex,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type { ImportWorld, RpcCallResult } from "./wp13-0-harness";

import type { FileRow, ImportGiftFileRow } from "@asym/database/types";

const source = "legacy";

const worker = {
  kind: "worker",
  source,
  external_id: "W",
  legal_name: "Private Name",
} as const;

const fund = {
  kind: "fund",
  source,
  external_id: "F",
  name: "Education",
  restriction_class: "purpose_restricted",
} as const;

const donor = {
  kind: "donor",
  source,
  external_id: "D",
  name: "Supporter",
  email: "donor@example.test",
} as const;

const gift: ImportGiftFileRow = {
  kind: "gift",
  source,
  external_id: "G",
  donor_ref: "ext:D",
  currency: "usd",
  gift_date: "2020-02-29",
  amount: "9007199254740993",
  is_anonymous: false,
  lines: [
    { kind: "worker", target_ref: "ext:W", amount: "9007199254740992" },
    { kind: "fund", target_ref: "ext:F", amount: "1" },
  ],
};

function value<T>(result: RpcCallResult<T>) {
  if (!result.ok) {
    throw new Error(result.message);
  }

  return result.value;
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)("first import validation", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  let world: ImportWorld;
  let batch: string;
  let enabled: boolean;

  beforeAll(async () => {
    await db.connect();
    enabled = (
      await db.query("select tenant_guard.import_enabled() as enabled")
    ).rows[0].enabled;
  });
  beforeEach(async () => {
    world = await seedImportWorld(db);

    if (!enabled) {
      await setImportsEnabled(db, true);
    }

    batch = value(
      await issueImportUploadRpc(db, world.A.admin, {
        p_source: source,
        p_request_id: randomUUID(),
      }),
    ).batch_id;
    value(await startImportDryRunRpc(db, world.A.admin, { p_batch_id: batch }));
  });
  afterEach(async () => {
    if (!enabled) {
      await setImportsEnabled(db, false);
    }

    await deactivateTestBatches(db, [world.A.tenant, world.B.tenant]);
  });

  afterAll(async () => {
    await db.end();
  });

  async function stage(rows: FileRow[], eof = true) {
    const claim = value(await claimImportChunkRpc(db, { p_phase: "validate" }));

    if (!claim || claim.batch_id !== batch) {
      throw new Error("Expected this batch");
    }

    const staged = await stageImportChunkRpc(db, {
      p_batch_id: batch,
      p_attempt: claim.attempt,
      p_offset: claim.byte_offset,
      p_next:
        claim.byte_offset +
        rows.reduce(
          (n, row) => n + Buffer.byteLength(JSON.stringify(row)) + 1,
          0,
        ),
      p_rows: rows.map((row, i) => ({
        row_no: claim.cursor + i + 1,
        row,
        raw_hash: sha256Hex(JSON.stringify(row)),
        code: null,
      })),
      p_eof: eof,
    });

    expect(staged).toMatchObject({ ok: true });

    return value(
      await readImportBatchRpc(db, world.A.admin, {
        p_batch_id: batch,
        p_after: 0,
      }),
    );
  }

  async function stored() {
    return (
      await db.query(
        "select kind,external_id,payload,code from private.import_rows where tenant_id=$1 and batch_id=$2 order by row_no",
        [world.A.tenant, batch],
      )
    ).rows;
  }

  it("resolves earlier targets across chunks and keeps bigint minor units exact", async () => {
    expect(await stage([worker, fund, donor], false)).toMatchObject({
      state: "validating",
      cursor: 3,
    });
    expect(await stage([gift])).toMatchObject({
      state: "ready",
      cursor: 4,
      rejected: 0,
      expected: {
        counts: { donor: 1, worker: 1, fund: 1, gift: 1 },
        created: 4,
        unchanged: 0,
        totals: { [`${world.A.entity}/usd`]: gift.amount },
      },
    });
    const [w, f, d, g] = await stored();
    expect(w.payload).toMatchObject({
      security_level: "standard",
      security_level_source: "unreviewed_default",
      legal_entity_id: world.A.entity,
    });
    expect(g.payload).toMatchObject({
      legal_entity_id: world.A.entity,
      donor_ref: d.payload.id,
      lines: [{ target_ref: w.payload.id }, { target_ref: f.payload.id }],
    });
  });

  it("rejects missing or equivalent safety aliases and keeps no rejected personal data", async () => {
    const result = await stage([
      { ...worker, security_level: "high_risk" },
      {
        ...worker,
        external_id: "W2",
        security_level: "restricted",
        alias: "  ＰRIVATE   name ",
      },
      {
        ...worker,
        external_id: "W3",
        security_level: "restricted",
        alias: "Safe",
      },
    ]);

    expect(result).toMatchObject({ state: "rejected", rejected: 2 });
    const rows = await stored();

    for (const row of rows.slice(0, 2)) {
      expect(row).toMatchObject({
        kind: null,
        external_id: null,
        payload: null,
        code: expect.any(String),
      });
    }

    expect(rows[2].payload.security_level_source).toBe("manual");
  });

  it("rejects cross-kind duplicate IDs, order, source and normalized email conflicts across chunks", async () => {
    await stage([worker, donor], false);

    const status = await stage([
      fund,
      { ...donor, external_id: "W", email: null },
      { ...donor, external_id: "other", email: "DONOR@example.test" },
      { ...donor, source: "different", external_id: "new", email: null },
    ]);

    expect(status).toMatchObject({ state: "rejected", rejected: 4 });
  });

  it("rejects unresolved, wrong-kind and unbalanced gifts and invalid dates or currencies", async () => {
    await stage([worker, fund, donor], false);

    const status = await stage([
      { ...gift, donor_ref: "ext:F" },
      {
        ...gift,
        external_id: "2",
        lines: [
          { kind: "fund", target_ref: "ext:missing", amount: gift.amount },
        ],
      },
      { ...gift, external_id: "3", amount: "5" },
      { ...gift, external_id: "4", gift_date: "2021-02-29" },
      { ...gift, external_id: "5", currency: "eur" },
    ]);

    expect(status).toMatchObject({ state: "rejected", rejected: 5 });
  });

  it("requires explicit tenant entities when ambiguous and refuses a gift split across entities", async () => {
    const second = (
      await db.query(
        "insert into public.legal_entities (tenant_id,name,legal_name,country_code,currency) values ($1,'Other','Other','US','usd') returning id",
        [world.A.tenant],
      )
    ).rows[0].id;

    const status = await stage([
      { ...worker, external_id: "ambiguous" },
      { ...worker, legal_entity_id: world.A.entity },
      { ...fund, external_id: "foreign", legal_entity_id: world.B.entity },
      { ...fund, legal_entity_id: second },
      donor,
      gift,
    ]);

    expect(status.errors.map((e) => e.row_no)).toEqual([1, 3, 6]);
  });

  it("refuses a signed-in member a direct read of the stored object", async () => {
    const name = `${world.A.tenant}/${batch}/input.ndjson`;
    await db.query(
      "insert into storage.objects (bucket_id,name) values ('core-imports',$1)",
      [name],
    );

    const result = await callAsActor(
      db,
      world.A.admin,
      "select name from storage.objects where bucket_id='core-imports' and name=$1",
      [name],
    );

    if (result.ok) {
      expect(result.rows).toEqual([]);
    } else {
      expect(result.code).toBe("42501");
    }
  });
});
