import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { toJsonObject } from "@asym/database/types";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

import type {
  Claim,
  Database,
  FileRow,
  ImportApi,
  ImportPostRequest,
  JsonObject,
  Parsed,
  PurgeReport,
  SignedUpload,
  Status,
  Summary,
  Tick,
  Upload,
} from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

import type {
  HumanImports,
  ImportStore,
  PurgeImports,
  WorkerImports,
} from "../../../../../packages/api/src/admin/crm/imports/contract";
import {
  ImportRpcError,
  humanImports,
  importArgs,
  workerImports,
} from "../../../../../packages/api/src/admin/crm/imports/rpc";
import { purgeImports } from "../../../../../packages/api/src/admin/crm/imports/run";
import type { RequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";

const BATCH_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const ENTITY_ID = "33333333-3333-4333-8333-333333333333";
const DIGEST = "a".repeat(64);
const RAW_HASH = "b".repeat(64);
const TENANT_ID = "44444444-4444-4444-8444-444444444444";

const SAMPLE_SUMMARY: Summary = {
  counts: { worker: 1, fund: 1, donor: 1, gift: 1 },
  totals: { [`${ENTITY_ID}/usd`]: "5000" },
  created: 4,
  unchanged: 0,
};

const SAMPLE_STATUS: Status = {
  batch_id: BATCH_ID,
  state: "ready",
  phase: null,
  cursor: 4,
  digest: DIGEST,
  expected: SAMPLE_SUMMARY,
  actual: null,
  rejected: 0,
  errors: [],
  problem: null,
  reverse_until: null,
  discard_at: null,
  discarded: false,
  purge_problem: null,
  source: "legacy-1",
  created_at: "2026-12-22T10:00:00Z",
  legal_entities: { [ENTITY_ID]: "Hope Missions Inc." },
  reversal: null,
  addresses: null,
};

const SAMPLE_UPLOAD: Upload = {
  batch_id: BATCH_ID,
  object_key: `00000000-0000-4000-8000-000000000000/${BATCH_ID}/input.ndjson`,
};

const SAMPLE_CLAIM: Claim = {
  batch_id: BATCH_ID,
  phase: "validate",
  attempt: 1,
  byte_offset: 0,
  object_key: SAMPLE_UPLOAD.object_key,
  cursor: 0,
};

const SAMPLE_TICK: Tick = {
  state: "validating",
  cursor: 1,
  problem: null,
};

const SAMPLE_ROW: FileRow = {
  kind: "gift",
  source: "legacy-1",
  external_id: "gift-1",
  donor_ref: "ext:donor-1",
  gift_date: "2026-01-15",
  currency: "usd",
  amount: "5000",
  is_anonymous: false,
  lines: [{ kind: "fund", target_ref: "ext:fund-1", amount: "5000" }],
};

const SAMPLE_PARSED: Parsed = {
  row_no: 1,
  raw_hash: RAW_HASH,
  row: SAMPLE_ROW,
  code: null,
};

type ImportReply =
  | { data: Upload | Status | Claim | Tick | PurgeReport | null; error: null }
  | { data: null; error: ConstructorParameters<typeof ImportRpcError>[0] };

function fakeRpcClient(
  handler: (fn: string, args: JsonObject) => Promise<ImportReply>,
) {
  const rpc = vi.fn(handler);

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);
    const fn = pathname.slice("/rest/v1/rpc/".length);

    if (
      !pathname.startsWith("/rest/v1/rpc/") ||
      !Object.hasOwn(importArgs, fn) ||
      init?.method !== "POST"
    ) {
      throw new Error(`Unexpected import RPC: ${pathname}`);
    }

    const args = z
      .record(z.string(), z.json())
      .parse(await new Request(input, init).json());

    const { data, error } = await rpc(fn, args);

    return Response.json(error ?? data, { status: error ? 400 : 200 });
  });

  return { rpc, client };
}

function createFakeStatusClient(answers: JsonObject[]) {
  return {
    client: createFakeSupabaseClient(async () =>
      Response.json(answers.shift()),
    ),
  };
}

describe("WP13 lane 0 import RPC ports and argument builders", () => {
  it("builds exact SQL argument payloads for every human and worker RPC", () => {
    expect(
      importArgs.issue_import_upload({
        p_source: "legacy-1",
        p_request_id: REQUEST_ID,
      }),
    ).toEqual({
      p_source: "legacy-1",
      p_request_id: REQUEST_ID,
    });

    expect(importArgs.start_import_dry_run({ p_batch_id: BATCH_ID })).toEqual({
      p_batch_id: BATCH_ID,
    });

    expect(
      importArgs.read_import_batch({ p_batch_id: BATCH_ID, p_after: 50 }),
    ).toEqual({
      p_batch_id: BATCH_ID,
      p_after: 50,
    });

    expect(
      importArgs.commit_import({
        p_batch_id: BATCH_ID,
        p_digest: DIGEST,
        p_expected: SAMPLE_SUMMARY,
        p_reason: "Confirm sealed import",
      }),
    ).toEqual({
      p_batch_id: BATCH_ID,
      p_digest: DIGEST,
      p_expected: SAMPLE_SUMMARY,
      p_reason: "Confirm sealed import",
    });

    expect(
      importArgs.reverse_import({
        p_batch_id: BATCH_ID,
        p_action: "reverse",
        p_reason: "Undo import",
      }),
    ).toEqual({
      p_batch_id: BATCH_ID,
      p_action: "reverse",
      p_reason: "Undo import",
    });

    expect(
      importArgs.resume_import({
        p_batch_id: BATCH_ID,
        p_phase: "apply",
        p_reason: "Second admin resumes",
      }),
    ).toEqual({
      p_batch_id: BATCH_ID,
      p_phase: "apply",
      p_reason: "Second admin resumes",
    });

    expect(
      importArgs.confirm_import_addresses({
        p_batch_id: BATCH_ID,
        p_action: "withdraw",
        p_reason: "The list was bought",
      }),
    ).toEqual({
      p_batch_id: BATCH_ID,
      p_action: "withdraw",
      p_reason: "The list was bought",
    });

    expect(importArgs.claim_import_chunk({ p_phase: "validate" })).toEqual({
      p_phase: "validate",
    });

    expect(
      importArgs.stage_import_chunk({
        p_batch_id: BATCH_ID,
        p_attempt: 1,
        p_offset: 0,
        p_next: 128,
        p_rows: [SAMPLE_PARSED],
        p_eof: true,
      }),
    ).toEqual({
      p_batch_id: BATCH_ID,
      p_attempt: 1,
      p_offset: 0,
      p_next: 128,
      p_rows: [SAMPLE_PARSED],
      p_eof: true,
    });

    expect(
      importArgs.apply_import_chunk({ p_batch_id: BATCH_ID, p_attempt: 2 }),
    ).toEqual({
      p_batch_id: BATCH_ID,
      p_attempt: 2,
    });

    expect(
      importArgs.reverse_import_chunk({ p_batch_id: BATCH_ID, p_attempt: 3 }),
    ).toEqual({
      p_batch_id: BATCH_ID,
      p_attempt: 3,
    });
  });

  it("forwards the HumanImports methods and parses returned wire payloads", async () => {
    const fake = fakeRpcClient(async (fn) => {
      if (fn === "issue_import_upload") {
        return { data: SAMPLE_UPLOAD, error: null };
      }

      return { data: SAMPLE_STATUS, error: null };
    });

    const session: RequestSessionClient = fake.client;
    const api: HumanImports = humanImports(session);

    await expect(api.read_active_import()).resolves.toEqual({
      batch_id: BATCH_ID,
    });

    await expect(
      api.issue_import_upload({
        p_source: "legacy-1",
        p_request_id: REQUEST_ID,
      }),
    ).resolves.toEqual(SAMPLE_UPLOAD);

    await expect(
      api.start_import_dry_run({ p_batch_id: BATCH_ID }),
    ).resolves.toEqual(SAMPLE_STATUS);

    await expect(
      api.read_import_batch({ p_batch_id: BATCH_ID, p_after: 0 }),
    ).resolves.toEqual(SAMPLE_STATUS);

    await expect(
      api.commit_import({
        p_batch_id: BATCH_ID,
        p_digest: DIGEST,
        p_expected: SAMPLE_SUMMARY,
        p_reason: "Approved",
      }),
    ).resolves.toEqual(SAMPLE_STATUS);

    await expect(
      api.reverse_import({
        p_batch_id: BATCH_ID,
        p_action: "reverse",
        p_reason: "Mistake",
      }),
    ).resolves.toEqual(SAMPLE_STATUS);

    await expect(
      api.resume_import({
        p_batch_id: BATCH_ID,
        p_phase: "validate",
        p_reason: "Resuming",
      }),
    ).resolves.toEqual(SAMPLE_STATUS);

    await expect(
      api.confirm_import_addresses({
        p_batch_id: BATCH_ID,
        p_action: "confirm",
        p_reason: "The donors gave us these",
      }),
    ).resolves.toEqual(SAMPLE_STATUS);

    expect(fake.rpc).toHaveBeenCalledTimes(8);
  });

  it("keeps a row's explanation and a reversal's counts, and reads an answer from before they existed", async () => {
    const answers: JsonObject[] = [];
    const { client } = createFakeStatusClient(answers);
    const api = humanImports(client);

    const read = () =>
      api.read_import_batch({ p_batch_id: BATCH_ID, p_after: 0 });

    const explained = {
      ...SAMPLE_STATUS,
      state: "reversed" as const,
      errors: [
        {
          row_no: 5,
          code: "allocation_sum",
          detail: {
            field: "amount",
            reason: "lines_differ",
            value: "1000",
            total: "900",
          },
        },
        { row_no: 6, code: "invalid_json", detail: null },
      ],
      reversal: {
        people_archived: 2,
        people_kept: 1,
        gifts_stay: 1,
        funds_stay: 0,
      },
      addresses: {
        confirmed_at: "2026-12-24T10:00:00Z",
        withdrawn_at: "2026-12-26T10:00:00Z",
      },
    };

    const {
      source: _source,
      created_at: _createdAt,
      legal_entities: _legalEntities,
      reversal: _reversal,
      addresses: _addresses,
      ...earlier
    } = SAMPLE_STATUS;

    answers.push(toJsonObject(explained), {
      ...toJsonObject(earlier),
      errors: [{ row_no: 5, code: "allocation_sum" }],
    });

    await expect(read()).resolves.toEqual(explained);
    await expect(read()).resolves.toEqual({
      ...earlier,
      errors: [{ row_no: 5, code: "allocation_sum", detail: null }],
      source: null,
      created_at: null,
      legal_entities: {},
      reversal: null,
      addresses: null,
    });
  });

  it("forwards all four WorkerImports methods, handles null claims, and wraps RPC errors", async () => {
    let claimCount = 0;

    const fake = fakeRpcClient(async (fn) => {
      if (fn === "claim_import_chunk") {
        claimCount += 1;

        return { data: claimCount === 1 ? SAMPLE_CLAIM : null, error: null };
      }

      if (fn === "reverse_import_chunk") {
        return {
          data: null,
          error: {
            message: "Import chunk lease is stale or expired",
            code: "40001",
            details: null,
            hint: "retry",
          },
        };
      }

      return { data: SAMPLE_TICK, error: null };
    });

    const client: SupabaseClient<Database> = fake.client;
    const worker: WorkerImports = workerImports(client);

    await expect(
      worker.claim_import_chunk({ p_phase: "validate" }),
    ).resolves.toEqual(SAMPLE_CLAIM);
    await expect(
      worker.claim_import_chunk({ p_phase: "purge" }),
    ).resolves.toBeNull();

    await expect(
      worker.stage_import_chunk({
        p_batch_id: BATCH_ID,
        p_attempt: 1,
        p_offset: 0,
        p_next: 128,
        p_rows: [SAMPLE_PARSED],
        p_eof: false,
      }),
    ).resolves.toEqual(SAMPLE_TICK);

    await expect(
      worker.apply_import_chunk({ p_batch_id: BATCH_ID, p_attempt: 1 }),
    ).resolves.toEqual(SAMPLE_TICK);

    await expect(
      worker.reverse_import_chunk({ p_batch_id: BATCH_ID, p_attempt: 1 }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ImportRpcError &&
        error.code === "40001" &&
        error.hint === "retry" &&
        error.message === "Import chunk lease is stale or expired",
    );
  });

  it("purges both organizations when the first organization has an expired import", async () => {
    const due = ["00000000-0000-0000-0000-000000000001", TENANT_ID].map(
      (tenant_id, index) => ({
        tenant_id,
        batch_id: index === 0 ? BATCH_ID : REQUEST_ID,
        state: "committed" as const,
        purge_at: "2026-12-22T00:00:00+00:00",
        problem: null,
      }),
    );

    const claims: Claim[] = due.map(({ tenant_id, batch_id }) => ({
      ...SAMPLE_CLAIM,
      batch_id,
      phase: "purge",
      object_key: `${tenant_id}/${batch_id}/input.ndjson`,
    }));

    const pending = [...claims];

    const fake = fakeRpcClient(async (fn) => {
      if (fn === "report_import_purge") {
        return { data: { deletes: true, total: 2, due }, error: null };
      }

      return fn === "claim_import_purge"
        ? { data: pending.shift() ?? null, error: null }
        : { data: SAMPLE_TICK, error: null };
    });

    const store: ImportStore = {
      sign: vi.fn(),
      read: vi.fn(),
      remove: vi.fn(),
    };

    await expect(
      purgeImports(workerImports(fake.client), store),
    ).resolves.toEqual({
      deletes: true,
      total: 2,
      due,
      chunks: 2,
      failed: 0,
      unremoved: 0,
    });

    for (const claim of claims) {
      expect(store.remove).toHaveBeenCalledWith(claim);
    }
  });

  it("forwards the purge claim and step with the problem the worker recorded", async () => {
    const purgeClaim: Claim = { ...SAMPLE_CLAIM, phase: "purge" };
    const claims: (Claim | null)[] = [purgeClaim, null];

    const report: PurgeReport = {
      deletes: false,
      total: 1,
      due: [
        {
          batch_id: BATCH_ID,
          tenant_id: TENANT_ID,
          state: "committed",
          purge_at: "2027-01-01T00:00:00+00:00",
          problem: "file_not_removed",
        },
      ],
    };

    const fake = fakeRpcClient(async (fn) => {
      if (fn === "report_import_purge") {
        return { data: report, error: null };
      }

      return fn === "claim_import_purge"
        ? { data: claims.shift() ?? null, error: null }
        : { data: SAMPLE_TICK, error: null };
    });

    const client: SupabaseClient<Database> = fake.client;
    const worker: PurgeImports = workerImports(client);

    await expect(worker.report_import_purge()).resolves.toEqual(report);
    await expect(worker.claim_import_purge()).resolves.toEqual(purgeClaim);
    await expect(worker.claim_import_purge()).resolves.toBeNull();
    await expect(
      worker.purge_import_chunk({
        p_batch_id: BATCH_ID,
        p_attempt: 4,
        p_problem: "file_not_removed",
      }),
    ).resolves.toEqual(SAMPLE_TICK);
    expect(fake.rpc.mock.calls).toEqual([
      ["report_import_purge", {}],
      ["claim_import_purge", {}],
      ["claim_import_purge", {}],
      [
        "purge_import_chunk",
        { p_batch_id: BATCH_ID, p_attempt: 4, p_problem: "file_not_removed" },
      ],
    ]);
  });

  it("exposes compatible ImportApi, ImportStore, and ImportPostRequest contracts", async () => {
    const signed: SignedUpload = {
      batch_id: BATCH_ID,
      signedUrl: "https://storage.example.test/signed",
    };

    const store: ImportStore = {
      async sign() {
        return { signedUrl: signed.signedUrl };
      },
      async read() {
        return { bytes: new Uint8Array(), eof: true };
      },
      async remove() {},
    };

    const browserApi: ImportApi = {
      async read_active_import() {
        return { batch_id: BATCH_ID };
      },
      async issue_import_upload() {
        return signed;
      },
      async start_import_dry_run() {
        return SAMPLE_STATUS;
      },
      async read_import_batch() {
        return SAMPLE_STATUS;
      },
      async commit_import() {
        return SAMPLE_STATUS;
      },
      async reverse_import() {
        return SAMPLE_STATUS;
      },
      async resume_import() {
        return SAMPLE_STATUS;
      },
      async confirm_import_addresses() {
        return SAMPLE_STATUS;
      },
    };

    const request: ImportPostRequest = {
      method: "issue_import_upload",
      args: { p_source: "legacy-1", p_request_id: REQUEST_ID },
    };

    await expect(store.sign(SAMPLE_UPLOAD)).resolves.toEqual({
      signedUrl: signed.signedUrl,
    });
    await expect(browserApi.issue_import_upload(request.args)).resolves.toEqual(
      signed,
    );
  });
});
