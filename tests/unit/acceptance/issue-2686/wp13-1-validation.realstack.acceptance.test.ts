import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  readColumn,
  readInteger,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  IMPORT_RUN_BUDGET_MS,
  runImports,
} from "../../../../packages/api/src/admin/crm/imports/run";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  callAsActor,
  claimImportChunkRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  readImportBatchRpc,
  revokeAssignment,
  seedImportWorld,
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
  amount: "999999999999999",
  is_anonymous: false,
  lines: [
    { kind: "worker", target_ref: "ext:W", amount: "999999999999998" },
    { kind: "fund", target_ref: "ext:F", amount: "1" },
  ],
};

function value<T>(result: RpcCallResult<T>) {
  if (!result.ok) {
    throw new Error(result.message);
  }

  return result.value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)("first import validation", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let world: ImportWorld;
  let batch: string;
  let tenants: string[] = [];

  beforeAll(() => connectImportSuite(db));

  beforeEach(async () => {
    world = await seedImportWorld(db);
    tenants = [world.A.tenant, world.B.tenant];

    batch = value(
      await issueImportUploadRpc(db, world.A.admin, {
        p_source: source,
        p_request_id: randomUUID(),
      }),
    ).batch_id;
    value(await startImportDryRunRpc(db, world.A.admin, { p_batch_id: batch }));
  });

  afterEach(async () => {
    await deactivateTestBatches(db, tenants);
    tenants = [];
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
    const result = await db.query(
      "select kind,external_id,payload,code from private.import_rows where tenant_id=$1 and batch_id=$2 order by row_no",
      [world.A.tenant, batch],
    );

    return readRows(result.rows);
  }

  it("gives the worker a full lease after the membership check finishes waiting", async () => {
    const gate = new Client({ connectionString: ADMIN_URL });
    await gate.connect();

    try {
      const backend = await db.query("select pg_backend_pid() as pid");
      const pid = readInteger(readColumn(backend.rows[0], "pid"));

      await gate.query("begin");
      await gate.query(
        "select id from authz.memberships where tenant_id=$1 and id=$2 for update",
        [world.A.tenant, world.A.admin.assignment],
      );

      const claiming = claimImportChunkRpc(db, { p_phase: "validate" });
      let released: string;

      try {
        await expect
          .poll(
            async () => {
              const check = await gate.query(
                "select pg_backend_pid() = any(pg_blocking_pids($1)) as blocked",
                [pid],
              );

              return readColumn(check.rows[0], "blocked");
            },
            { timeout: 5000 },
          )
          .toBe(true);
        const clock = await gate.query("select clock_timestamp()::text as at");
        released = readText(readColumn(clock.rows[0], "at"));
      } finally {
        await gate.query("rollback");
      }

      expect(value(await claiming)).toMatchObject({ batch_id: batch });

      const result = await db.query(
        "select lease_until >= $3::timestamptz + interval '60 seconds' as full_lease from private.import_batches where tenant_id=$1 and id=$2",
        [world.A.tenant, batch, released],
      );

      expect(result.rows).toEqual([{ full_lease: true }]);
    } finally {
      await gate.end();
    }
  });

  it("ends a missing upload without staging a row, then refuses an expired worker report", async () => {
    const claim = value(await claimImportChunkRpc(db, { p_phase: "validate" }));

    if (!claim || claim.batch_id !== batch) {
      throw new Error("Expected a fresh claim for the missing upload");
    }

    const report = () =>
      stageImportChunkRpc(db, {
        p_batch_id: batch,
        p_attempt: claim.attempt,
        p_offset: 0,
        p_next: 0,
        p_rows: [{ problem: "upload_missing" }],
        p_eof: true,
      });

    expect(value(await report())).toEqual({
      state: "rejected",
      problem: "upload_missing",
      cursor: 0,
    });
    await expect(stored()).resolves.toEqual([]);
    expect(
      value(
        await readImportBatchRpc(db, world.A.admin, {
          p_batch_id: batch,
          p_after: 0,
        }),
      ),
    ).toMatchObject({
      state: "rejected",
      phase: null,
      problem: "upload_missing",
      rejected: 0,
      cursor: 0,
      errors: [],
    });
    expect((await report()).ok).toBe(false);
  });

  it("yields a late claim without losing progress, forgetting crashes or unfencing an old attempt", async () => {
    const before = await stage([worker], false);
    const tenant = world.A.tenant;
    await db.query(
      "update private.import_batches set failures = 4 where tenant_id = $1 and id = $2",
      [tenant, batch],
    );
    const claim = value(await claimImportChunkRpc(db, { p_phase: "validate" }));

    if (!claim || claim.batch_id !== batch) {
      throw new Error("Expected this batch");
    }

    const unexpected = async (): Promise<never> => {
      throw new Error("Unexpected operation");
    };

    const stageChunk = vi.fn(
      async (args: Parameters<typeof stageImportChunkRpc>[1]) =>
        value(await stageImportChunkRpc(db, args)),
    );

    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      await expect(
        runImports(
          {
            claim_import_chunk: async () => {
              vi.setSystemTime(Date.now() + IMPORT_RUN_BUDGET_MS + 1);

              return claim;
            },
            stage_import_chunk: stageChunk,
            apply_import_chunk: unexpected,
            reverse_import_chunk: unexpected,
          },
          { sign: unexpected, remove: unexpected, read: unexpected },
        ),
      ).resolves.toEqual({ chunks: 0, failed: 0 });
    } finally {
      vi.useRealTimers();
    }

    expect(stageChunk).toHaveBeenCalledOnce();
    expect(
      value(
        await readImportBatchRpc(db, world.A.admin, {
          p_batch_id: batch,
          p_after: 0,
        }),
      ),
    ).toEqual(before);
    const next = value(await claimImportChunkRpc(db, { p_phase: "validate" }));
    expect(next).toEqual({ ...claim, attempt: claim.attempt + 1 });
    const firstCall = stageChunk.mock.calls[0];
    assert.isDefined(firstCall);
    await expect(stageImportChunkRpc(db, firstCall[0])).resolves.toMatchObject({
      ok: false,
      code: "40001",
    });
    expect(
      (
        await db.query(
          "select failures, lease_until is not null as leased from private.import_batches where tenant_id = $1 and id = $2",
          [tenant, batch],
        )
      ).rows,
    ).toEqual([{ failures: 4, leased: true }]);
  });

  it("requires progress before the end of the file but keeps the terminal oversized-row rejection", async () => {
    const claim = value(await claimImportChunkRpc(db, { p_phase: "validate" }));

    if (!claim || claim.batch_id !== batch) {
      throw new Error("Expected this batch");
    }

    const args = {
      p_batch_id: batch,
      p_attempt: claim.attempt,
      p_offset: claim.byte_offset,
      p_next: claim.byte_offset,
      p_rows: [
        {
          row_no: 1,
          row: null,
          raw_hash: sha256Hex("oversize"),
          code: "row_too_large" as const,
        },
      ],
    };

    await expect(
      stageImportChunkRpc(db, { ...args, p_eof: false }),
    ).resolves.toMatchObject({ ok: false, code: "22023" });
    await expect(stored()).resolves.toEqual([]);
    expect(
      value(await stageImportChunkRpc(db, { ...args, p_eof: true })),
    ).toMatchObject({ state: "rejected", cursor: 1 });
    await expect(stored()).resolves.toMatchObject([{ code: "row_too_large" }]);
  });

  it("resolves earlier targets across chunks and keeps bigint minor units exact", async () => {
    await expect(stage([worker, fund, donor], false)).resolves.toMatchObject({
      state: "validating",
      cursor: 3,
    });
    await expect(stage([gift])).resolves.toMatchObject({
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
    expect(readColumn(w, "payload")).toMatchObject({
      security_level: "standard",
      security_level_source: "unreviewed_default",
      legal_entity_id: world.A.entity,
    });
    expect(readColumn(g, "payload")).toMatchObject({
      legal_entity_id: world.A.entity,
      donor_ref: readRowId(readColumn(d, "payload")),
      lines: [
        { target_ref: readRowId(readColumn(w, "payload")) },
        { target_ref: readRowId(readColumn(f, "payload")) },
      ],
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
      const code: unknown = expect.any(String);
      expect(row).toMatchObject({
        kind: null,
        external_id: null,
        payload: null,
        code,
      });
    }

    expect(readColumn(rows[2], "payload", "security_level_source")).toBe(
      "manual",
    );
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

  it("refuses a donor type the CRM does not use by the name of its field, and keeps the four it does (AL-3544)", async () => {
    const codeFor = async (type: unknown) => {
      const result = await db.query(
        "select tenant_guard.validate_import_row($1,$2,1,$3::jsonb)->>'code' as code",
        [world.A.tenant, batch, JSON.stringify({ ...donor, type })],
      );

      return readColumn(result.rows[0], "code");
    };

    for (const type of [
      "individual",
      "church",
      "foundation",
      "organization",
      null,
      undefined,
    ]) {
      await expect(codeFor(type), String(type)).resolves.toBeNull();
    }

    for (const type of ["household", "Church", "", 7, ["church"], {}]) {
      await expect(codeFor(type), JSON.stringify(type)).resolves.toBe(
        "invalid_donor_type",
      );
    }

    const onFund = await db.query(
      "select tenant_guard.validate_import_row($1,$2,1,$3::jsonb)->>'code' as code",
      [world.A.tenant, batch, JSON.stringify({ ...fund, type: "church" })],
    );

    expect(readColumn(onFund.rows[0], "code")).toBe("invalid_row");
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

  it("rejects a gift or a line above fifteen digits, the most the commit can post", async () => {
    await stage([worker, fund, donor], false);

    const status = await stage([
      {
        ...gift,
        amount: "1000000000000000",
        lines: [
          { kind: "worker", target_ref: "ext:W", amount: "999999999999999" },
          { kind: "fund", target_ref: "ext:F", amount: "1" },
        ],
      },
      {
        ...gift,
        external_id: "2",
        lines: [
          { kind: "fund", target_ref: "ext:F", amount: "1000000000000000" },
        ],
      },
    ]);

    expect(status).toMatchObject({ state: "rejected", rejected: 2 });
    expect(status.errors.map((e) => [e.row_no, e.code])).toEqual([
      [4, "invalid_gift"],
      [5, "invalid_allocation"],
    ]);
  });

  it("requires explicit tenant entities when ambiguous and refuses a gift split across entities", async () => {
    const second = readRowId(
      (
        await db.query(
          "insert into public.legal_entities (tenant_id,name,legal_name,country_code,currency) values ($1,'Other','Other','US','usd') returning id",
          [world.A.tenant],
        )
      ).rows[0],
    );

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

  it("resolves an existing fund and refuses foreign, inactive, system and wrong-kind targets", async () => {
    async function createFund(
      side: ImportWorld["A"],
      active: boolean,
      purpose: string | null,
    ) {
      return readRowId(
        (
          await db.query(
            "insert into public.funds (tenant_id,legal_entity_id,name,is_active,system_purpose,currency) values ($1,$2,'Fixture',$3,$4,'usd') returning id",
            [side.tenant, side.entity, active, purpose],
          )
        ).rows[0],
      );
    }

    const local = await createFund(world.A, true, null);
    const foreign = await createFund(world.B, true, null);
    const inactive = await createFund(world.A, false, null);
    const system = await createFund(world.A, true, "fee_cover");

    const rows: ImportGiftFileRow[] = [
      local,
      foreign,
      inactive,
      system,
      local,
    ].map((id, i) => ({
      ...gift,
      external_id: `G${i}`,
      lines: [
        {
          kind: i === 4 ? "worker" : "fund",
          target_ref: `core:${id}`,
          amount: gift.amount,
        },
      ],
    }));

    const status = await stage([donor, ...rows]);
    expect(status.errors.map((e) => e.row_no)).toEqual([3, 4, 5, 6]);
    const lines = readColumn((await stored())[1], "payload", "lines");
    assert(Array.isArray(lines));
    expect(readColumn(lines[0], "target_ref")).toBe(local);
  });

  it("reuses a permanent donor binding and rejects new IDs that match a known email", async () => {
    const party = randomUUID();
    const id = randomUUID();
    const tenant = world.A.tenant;
    await db.query(
      "insert into public.parties (id,tenant_id,display_name) values ($1,$2,'Fixture')",
      [party, tenant],
    );
    await db.query(
      "insert into public.donors (id,tenant_id,party_id,name,email) values ($1,$2,$3,$4,$5)",
      [id, tenant, party, donor.name, donor.email],
    );

    const prior = value(
      await issueImportUploadRpc(db, world.A.admin, {
        p_request_id: randomUUID(),
        p_source: source,
      }),
    );

    await db.query(
      `insert into private.import_bindings (tenant_id,source,external_id,kind,batch_id,row_no,target_id,party_id,row_hash)
      values ($1,$2,'D','donor',$3,1,$4,$5,encode(sha256(convert_to($6::jsonb::text,'UTF8')),'hex'))`,
      [tenant, source, prior.batch_id, id, party, JSON.stringify(donor)],
    );

    const status = await stage([
      { ...donor, external_id: "other" },
      { ...donor, name: "Changed" },
      donor,
    ]);

    expect(status.errors.map((e) => e.row_no)).toEqual([1, 2]);
    expect(status.expected).toMatchObject({ created: 0, unchanged: 1 });
    expect(readColumn((await stored())[2], "payload", "id")).toBe(id);
  });

  it("pauses before staging if the administrator is revoked during the range read", async () => {
    const unexpected = async (): Promise<never> => {
      throw new Error("Unexpected operation");
    };

    await runImports(
      {
        claim_import_chunk: async (args) =>
          args.p_phase === "validate"
            ? value(await claimImportChunkRpc(db, args))
            : null,
        stage_import_chunk: async (args) =>
          value(await stageImportChunkRpc(db, args)),
        apply_import_chunk: unexpected,
        reverse_import_chunk: unexpected,
      },
      {
        sign: unexpected,
        remove: unexpected,
        read: async (claim) => {
          expect(claim.batch_id).toBe(batch);
          await revokeAssignment(db, world.A.admin.assignment);

          return {
            bytes: Buffer.from(`${JSON.stringify(worker)}\n`),
            eof: true,
          };
        },
      },
    );
    expect(
      value(
        await readImportBatchRpc(db, world.A.secondAdmin, {
          p_batch_id: batch,
          p_after: 0,
        }),
      ),
    ).toMatchObject({
      state: "paused",
      problem: "authority_revoked",
      cursor: 0,
    });
    await expect(stored()).resolves.toEqual([]);
  });

  it("refuses a signed-in member a direct read of the stored object", async () => {
    const name = `${world.A.tenant}/${batch}/input.ndjson`;
    await db.query(
      "insert into storage.objects (bucket_id,name) values ('core-imports',$1)",
      [name],
    );

    const readObject =
      "select name from storage.objects where bucket_id='core-imports' and name=$1";

    const storedObject = await db.query<{ name: string }>(readObject, [name]);
    expect(storedObject.rows).toEqual([{ name }]);
    const result = await callAsActor(db, world.A.admin, readObject, [name]);

    const observed = result.ok ? result.rows : result.code;
    expect(observed).toEqual(result.ok ? [] : "42501");
  });
});
