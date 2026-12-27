import type { JsonObject } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assert, describe, expect, it } from "vitest";

import {
  convergePendingContributionRefundWorkflow,
  loadContributionRefundAttemptByProviderReference,
} from "../../../../../packages/api/src/admin/contribution-operations/store";
import { correctionStatusForProviderOutcome } from "../../../../../packages/api/src/admin/contribution-operations/types";

import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { z } from "zod";

const providerOutcome = z.record(z.string(), z.json());

const TENANT_ID = "tenant-1";
const DONATION_ID = "donation-1";
const IDEMPOTENCY_KEY = "contribution-action/tenant-1/donation-1/refund/key-1";

type Row = JsonObject;

interface SupabaseStubOptions {
  donation: Row;
  refundAttempts?: Row[];
  corrections?: Row[];
}

function donationRow(overrides: Row = {}) {
  return {
    id: DONATION_ID,
    tenant_id: TENANT_ID,
    donor_id: null,
    missionary_id: null,
    fund_id: null,
    amount: 5000,
    currency: "usd",
    status: "completed",
    stripe_payment_intent_id: "pi_1",
    stripe_charge_id: "ch_1",
    intake_format: "legacy_header",
    refund_amount: 0,
    refunded_at: null,
    pledge_id: null,
    gift_date: "2026-06-01",
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function refundAttemptRow(overrides: Row = {}) {
  return {
    id: "refund-attempt-1",
    tenant_id: TENANT_ID,
    donation_id: DONATION_ID,
    idempotency_key: IDEMPOTENCY_KEY,
    requested_amount: 5000,
    state: "claimed",
    provider_outcome: null,
    provider_reference_id: null,
    correction_id: null,
    finalized_at: null,
    created_at: "2026-07-10T17:00:00.000Z",
    updated_at: "2026-07-10T17:00:00.000Z",
    ...overrides,
  };
}

class TableQuery {
  private filters: Row = {};
  private patch: Row | null = null;
  private upsertPayload: Row | null = null;
  private ignoreDuplicates = false;

  private readonly rows: Row[];

  constructor(rows: Row[]) {
    this.rows = rows;
  }

  update(patch: Row) {
    this.patch = patch;

    return this;
  }

  insert(row: Row) {
    this.rows.push(row);

    return Promise.resolve({ data: null, error: null });
  }

  upsert(payload: Row, options?: { ignoreDuplicates?: boolean }) {
    this.upsertPayload = payload;
    this.ignoreDuplicates = options?.ignoreDuplicates ?? false;

    return this;
  }

  where(column: string, value: string | null) {
    this.filters[column] = value;
  }

  private match(): Row[] {
    return this.rows.filter((row) =>
      Object.entries(this.filters).every(([key, value]) => {
        const jsonPath = /^(.+)->>(.+)$/.exec(key);

        if (!jsonPath) {
          return row[key] === value;
        }

        const [, column, field] = jsonPath;

        assert.isDefined(column);
        assert.isDefined(field);

        const jsonValue = row[column];

        return isRecord(jsonValue) && jsonValue[field] === value;
      }),
    );
  }

  result() {
    if (this.upsertPayload) {
      const existing = this.rows.find(
        (row) =>
          row.tenant_id === this.upsertPayload?.tenant_id &&
          row.idempotency_key === this.upsertPayload?.idempotency_key,
      );

      if (existing && this.ignoreDuplicates) {
        return { data: [], error: null };
      }

      const now = new Date().toISOString();

      const inserted = {
        id: `refund-attempt-${this.rows.length + 1}`,
        provider_outcome: null,
        provider_reference_id: null,
        finalized_at: null,
        created_at: now,
        updated_at: now,
        ...this.upsertPayload,
      };

      this.rows.push(inserted);

      return { data: [inserted], error: null };
    }

    if (this.patch) {
      const matchedRows = this.match();

      for (const row of matchedRows) {
        Object.assign(row, this.patch);
      }

      return { data: matchedRows, error: null };
    }

    return { data: this.match(), error: null };
  }
}

function createSupabaseStub(options: SupabaseStubOptions) {
  const refundAttempts = options.refundAttempts ?? [];
  const corrections = options.corrections ?? [];

  const tables = new Map<string, Row[]>(
    Object.entries({
      donations: [options.donation],
      contribution_corrections: corrections,
      contribution_refund_attempts: refundAttempts,
    }),
  );

  let claimTick = 0;
  const nextIso = () => new Date(Date.now() + ++claimTick).toISOString();

  function rpc(name: string, args: Row) {
    if (name === "converge_contribution_refund_attempt_locked") {
      const existing = refundAttempts.find(
        (row) =>
          row.tenant_id === args.p_tenant_id &&
          row.id === args.p_attempt_id &&
          row.state === "finalized",
      );

      const currentStatus = providerOutcome
        .nullish()
        .parse(existing?.provider_outcome)?.status;

      const nextOutcome = providerOutcome.parse(args.p_provider_outcome);

      if (
        !existing ||
        (currentStatus !== "pending" && currentStatus !== "requires_action")
      ) {
        return { data: false, error: null };
      }

      const corrId = args.p_correction_id ?? existing.correction_id;

      if (
        z.string().min(1).safeParse(corrId).success &&
        (nextOutcome.status === "succeeded" ||
          nextOutcome.status === "failed" ||
          nextOutcome.status === "canceled")
      ) {
        const corr = corrections.find(
          (c) => c.id === corrId && c.tenant_id === args.p_tenant_id,
        );

        const corrStatus =
          nextOutcome.status === "succeeded" ? "applied" : "failed";

        if (corr && corr.status === "pending") {
          const now = nextIso();
          corr.status = corrStatus;
          corr.provider_outcome = nextOutcome;
          corr.applied_at = corrStatus === "applied" ? now : null;
          corr.failed_at = corrStatus === "failed" ? now : null;
          corr.updated_at = now;
        }
      }

      existing.provider_outcome = nextOutcome;
      existing.updated_at = nextIso();

      return { data: true, error: null };
    }

    return { data: null, error: null };
  }

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const name = z.string().parse(pathname.split("/").at(-1));

    const values = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    if (pathname.includes("/rpc/")) {
      return Response.json(rpc(name, values).data);
    }

    const rows = tables.get(name);

    if (!rows) {
      throw new Error(`unexpected table ${name}`);
    }

    const query = new TableQuery(rows);

    const headers = new Headers(init?.headers);

    if (init?.method === "PATCH") {
      query.update(values);
    }

    if (init?.method === "POST") {
      const prefer = headers.get("prefer") ?? "";

      if (!prefer.includes("resolution=")) {
        await query.insert(values);

        return new Response(null, { status: 204 });
      }

      query.upsert(values, {
        ignoreDuplicates: prefer.includes("ignore-duplicates"),
      });
    }

    for (const [column, value] of searchParams) {
      if (value.startsWith("eq.")) {
        query.where(column, value.slice(3));
      }

      if (value === "is.null") {
        query.where(column, null);
      }
    }

    const { data } = query.result();

    if (headers.get("accept") === "application/vnd.pgrst.object+json") {
      if (!data?.[0]) {
        return Response.json({ message: "not found" }, { status: 406 });
      }

      return Response.json(data[0]);
    }

    return Response.json(data);
  });

  return {
    client,
    refundAttempts,
    corrections,
  };
}

describe("webhook refund store convergence and provider status classification", () => {
  it.each([
    ["succeeded", "applied"],
    ["failed", "failed"],
  ] as const)(
    "converges a linked pending attempt to %s without leaving its correction pending",
    async (providerStatus, correctionStatus) => {
      const correctionId = "correction-1";

      const stub = createSupabaseStub({
        donation: donationRow(),
        corrections: [
          {
            id: correctionId,
            tenant_id: TENANT_ID,
            donation_id: DONATION_ID,
            status: "pending",
            applied_at: null,
            failed_at: null,
          },
        ],
        refundAttempts: [
          refundAttemptRow({
            state: "finalized",
            provider_reference_id: "re_pending_1",
            correction_id: correctionId,
            provider_outcome: {
              provider: "stripe",
              status: "pending",
              referenceId: "re_pending_1",
            },
            finalized_at: "2026-07-10T17:01:00.000Z",
          }),
        ],
      });

      const attempt = await loadContributionRefundAttemptByProviderReference({
        supabaseAdmin: stub.client,
        tenantId: TENANT_ID,
        providerReferenceId: "re_pending_1",
      });

      assert.isNotNull(attempt);

      const result = await convergePendingContributionRefundWorkflow({
        supabaseAdmin: stub.client,
        attempt,
        providerOutcome: {
          provider: "stripe",
          status: providerStatus,
          referenceId: "re_pending_1",
        },
      });

      expect(result).toEqual({ converged: true });
      const timestamp: unknown = expect.any(String);
      expect(stub.corrections[0]).toMatchObject({
        status: correctionStatus,
        applied_at: correctionStatus === "applied" ? timestamp : null,
        failed_at: correctionStatus === "failed" ? timestamp : null,
      });
      const refundAttempt = stub.refundAttempts[0];
      assert.isDefined(refundAttempt);
      expect(refundAttempt.provider_outcome).toMatchObject({
        status: providerStatus,
        referenceId: "re_pending_1",
      });
    },
  );

  it("keeps terminal attempt and correction state monotonic on duplicate events", async () => {
    const stub = createSupabaseStub({
      donation: donationRow(),
      corrections: [
        {
          id: "correction-1",
          tenant_id: TENANT_ID,
          donation_id: DONATION_ID,
          status: "applied",
          applied_at: "2026-07-10T17:02:00.000Z",
          failed_at: null,
        },
      ],
      refundAttempts: [
        refundAttemptRow({
          state: "finalized",
          provider_reference_id: "re_terminal_1",
          correction_id: "correction-1",
          provider_outcome: {
            provider: "stripe",
            status: "succeeded",
            referenceId: "re_terminal_1",
          },
          finalized_at: "2026-07-10T17:01:00.000Z",
        }),
      ],
    });

    const attempt = await loadContributionRefundAttemptByProviderReference({
      supabaseAdmin: stub.client,
      tenantId: TENANT_ID,
      providerReferenceId: "re_terminal_1",
    });

    assert.isNotNull(attempt);

    const result = await convergePendingContributionRefundWorkflow({
      supabaseAdmin: stub.client,
      attempt,
      providerOutcome: {
        provider: "stripe",
        status: "failed",
        referenceId: "re_terminal_1",
      },
    });

    expect(result).toEqual({ converged: false });
    const correction = stub.corrections[0];
    assert.isDefined(correction);
    expect(correction.status).toBe("applied");
    const refundAttempt1 = stub.refundAttempts[0];
    assert.isDefined(refundAttempt1);
    expect(refundAttempt1.provider_outcome).toMatchObject({
      status: "succeeded",
    });
  });

  it("classifies provider outcome statuses three ways", () => {
    expect(correctionStatusForProviderOutcome("pending")).toBe("pending");
    expect(correctionStatusForProviderOutcome("failed")).toBe("failed");
    expect(correctionStatusForProviderOutcome("local_update_failed")).toBe(
      "failed",
    );
    expect(correctionStatusForProviderOutcome("canceled")).toBe("failed");
    expect(correctionStatusForProviderOutcome("requires_action")).toBe(
      "failed",
    );
    expect(correctionStatusForProviderOutcome("succeeded")).toBe("applied");
    expect(correctionStatusForProviderOutcome("queued_for_replay")).toBe(
      "applied",
    );
    expect(correctionStatusForProviderOutcome(null)).toBe("applied");
  });
});
