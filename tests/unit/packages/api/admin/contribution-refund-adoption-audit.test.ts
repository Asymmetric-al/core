import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  adoptLegacyRefundForReview,
  listLegacyRefundsForReview,
} from "../../../../../packages/api/src/admin/contribution-operations/store";
import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import type { ContributionRefundAttempt } from "../../../../../packages/api/src/admin/contribution-operations/store";

type Row = Record<string, unknown>;

type AuditMode = "ok" | "error" | "unclear";

type Filter = { column: string; op: "eq" | "is" | "in"; value: unknown };

const handedOffContext = z.strictObject({
  legacy: z.literal(true),
  needsPerson: z.literal(true),
  reason: z.string(),
});

function read(row: Row, column: string) {
  const separator = column.indexOf("->>");
  const base = separator === -1 ? column : column.slice(0, separator);
  const key = separator === -1 ? "" : column.slice(separator + 3);
  const nested = row[base];
  let value = nested;

  if (key) {
    value = isRecord(nested) ? nested[key] : undefined;
  }

  return value === undefined || value === null ? null : String(value);
}

function matches(row: Row, filters: Filter[]) {
  return filters.every(({ column, op, value }) => {
    const actual = read(row, column);

    if (op === "is") {
      return actual === value;
    }

    if (op === "in") {
      const options = z.array(z.unknown()).parse(value).map(String);

      return actual !== null && options.includes(actual);
    }

    return actual === String(value);
  });
}

function fakeDatabase(row: Row) {
  const db = {
    attempts: [row],
    audits: [] as Row[],
    auditMode: "ok" as AuditMode,
    beforeAuditInsert: undefined as (() => Promise<void>) | undefined,
  };

  const client = {
    from(table: string) {
      const rows =
        table === "contribution_refund_attempts" ? db.attempts : db.audits;

      const filters: Filter[] = [];
      let op = "select";
      let values: Row = {};
      let limit = Infinity;

      const run = async () => {
        if (op === "insert") {
          await db.beforeAuditInsert?.();

          if (values.id && db.audits.some((audit) => audit.id === values.id)) {
            return {
              data: null,
              error: { code: "23505", message: "duplicate primary key" },
            };
          }

          if (db.auditMode === "error") {
            return { data: null, error: { message: "audit unavailable" } };
          }

          const inserted = { id: `audit-${db.audits.length + 1}`, ...values };
          db.audits.push(inserted);

          return db.auditMode === "unclear"
            ? { data: null, error: { message: "connection reset" } }
            : { data: [inserted], error: null };
        }

        const found = rows.filter((r) => matches(r, filters)).slice(0, limit);

        if (op === "update") {
          for (const r of found) {
            Object.assign(r, values);
          }
        }

        return { data: found.map((r) => ({ ...r })), error: null };
      };

      const chain: Row = {
        update(next: Row) {
          op = "update";
          values = next;

          return chain;
        },
        insert(next: Row) {
          op = "insert";
          values = next;

          return chain;
        },
        select: () => chain,
        eq(column: string, value: unknown) {
          filters.push({ column, op: "eq", value });

          return chain;
        },
        is(column: string, value: unknown) {
          filters.push({ column, op: "is", value });

          return chain;
        },
        in(column: string, value: unknown) {
          filters.push({ column, op: "in", value });

          return chain;
        },
        limit(count: number) {
          limit = count;

          return chain;
        },
        maybeSingle: async () => {
          const { data, error } = await run();

          return { data: data?.[0] ?? null, error };
        },
        single: async () => {
          const { data, error } = await run();

          return data?.[0]
            ? { data: data[0], error: null }
            : { data: null, error: error ?? { message: "no row" } };
        },
        then(resolve: (value: unknown) => unknown) {
          return Promise.resolve(run()).then(resolve);
        },
      };

      return chain;
    },
  };

  return { db, client: client as never };
}

const row = () => ({
  id: "attempt-1",
  tenant_id: "tenant-1",
  donation_id: "donation-1",
  state: "finalized",
  provider_outcome: { status: "pending" },
  recovery_context: { legacy: true },
  updated_at: "2026-12-01T00:00:00.000Z",
});

const relisted = (current: Row): ContributionRefundAttempt => ({
  id: String(current.id),
  tenantId: String(current.tenant_id),
  donationId: String(current.donation_id),
  idempotencyKey: "refund-idempotency-1",
  requestedAmount: 1000,
  state: current.state === "claimed" ? "claimed" : "finalized",
  providerOutcome:
    (current.provider_outcome as ContributionRefundAttempt["providerOutcome"]) ??
    null,
  recoveryContext:
    (current.recovery_context as ContributionRefundAttempt["recoveryContext"]) ??
    null,
  providerReferenceId: null,
  correctionId: null,
  claimedAt: "2026-12-01T00:00:00.000Z",
  finalizedAt: "2026-12-01T00:00:00.000Z",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: String(current.updated_at),
});

function deferred() {
  let release!: () => void;

  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, resolve: release };
}

describe("adopting a finalized legacy refund for staff review (AL-2681 WP8c-2 Piece 7b)", () => {
  it("writes one automation audit event for the gift and organization of the row it updated", async () => {
    const { db, client } = fakeDatabase(row());
    const stale = { ...relisted(row()), donationId: "donation-stale" };
    await expect(
      adoptLegacyRefundForReview({ supabaseAdmin: client, attempt: stale }),
    ).resolves.toBe(true);
    expect(db.audits).toHaveLength(1);
    const audit = db.audits[0];
    assert.isDefined(audit);
    expect(audit).toMatchObject({
      tenant_id: "tenant-1",
      donation_id: "donation-1",
      resource_id: "donation-1",
      operation: "refund",
      source_surface: "automation",
      actor_profile_id: null,
      downstream_effects: { refundAttemptId: "attempt-1", needsPerson: true },
    });
    expect(z.string().parse(audit.reason)).toContain("Do not resend");
    const attempt1 = db.attempts[0];
    assert.isDefined(attempt1);
    expect(handedOffContext.parse(attempt1.recovery_context).reason).toContain(
      "Do not resend",
    );
  });

  it("records the staff handoff alongside the execution audit for an automation-finalized pending refund", async () => {
    const attempt = row();

    const execution = {
      id: "execution-1",
      tenant_id: attempt.tenant_id,
      donation_id: attempt.donation_id,
      operation: "refund",
      source_surface: "automation",
      correction_id: "correction-1",
      provider_outcome: { status: "pending" },
      downstream_effects: {
        refundAttemptId: attempt.id,
        correctionRequestId: null,
      },
    };

    const { db, client } = fakeDatabase({
      ...attempt,
      recovery_context: { executionAuditId: execution.id },
    });

    db.audits.push(execution);

    const current = db.attempts[0];
    assert.isDefined(current);

    await adoptLegacyRefundForReview({
      supabaseAdmin: client,
      attempt: relisted(current),
    });

    expect(db.audits).toContainEqual(execution);
    expect(
      db.audits.filter(
        (audit) => read(audit, "downstream_effects->>needsPerson") === "true",
      ),
    ).toHaveLength(1);
    const attempt2 = db.attempts[0];
    assert.isDefined(attempt2);
    expect(attempt2.recovery_context).not.toHaveProperty("auditPending");
  });

  it("records one handoff when a relisted finisher completes before the first insertion", async () => {
    const { db, client } = fakeDatabase(row());
    const atInsert = deferred();
    const release = deferred();
    db.beforeAuditInsert = () => {
      db.beforeAuditInsert = undefined;
      atInsert.resolve();

      return release.promise;
    };

    const finish = () => {
      const current = db.attempts[0];
      assert.isDefined(current);

      return adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: relisted(current),
      });
    };

    const first = finish();
    await atInsert.promise;

    try {
      await finish();
    } finally {
      release.resolve();
    }

    await first;

    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({
      downstream_effects: { refundAttemptId: row().id, needsPerson: true },
    });
    const attempt3 = db.attempts[0];
    assert.isDefined(attempt3);
    expect(attempt3.recovery_context).not.toHaveProperty("auditPending");
  });

  it("writes no audit event when another holder changed the attempt first", async () => {
    const { db, client } = fakeDatabase({
      ...row(),
      updated_at: "2026-12-02T00:00:00.000Z",
    });

    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: relisted(row()),
      }),
    ).resolves.toBe(false);
    expect(db.audits).toHaveLength(0);
    const attempt4 = db.attempts[0];
    assert.isDefined(attempt4);
    expect(attempt4.recovery_context).toEqual({ legacy: true });
  });

  it("keeps the mark when the audit insert answers unclearly, and the next sweep finishes it without a second event", async () => {
    const { db, client } = fakeDatabase(row());
    db.auditMode = "unclear";
    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: relisted(row()),
      }),
    ).rejects.toThrow("Could not record the legacy refund review.");
    expect(db.audits).toHaveLength(1);
    const attempt5 = db.attempts[0];
    assert.isDefined(attempt5);
    expect(attempt5.recovery_context).toMatchObject({
      needsPerson: true,
      auditPending: true,
    });

    db.auditMode = "ok";
    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: relisted(attempt5),
      }),
    ).resolves.toBe(true);
    expect(db.audits).toHaveLength(1);
    const attempt6 = db.attempts[0];
    assert.isDefined(attempt6);
    expect(handedOffContext.parse(attempt6.recovery_context).reason).toContain(
      "Do not resend",
    );
  });

  it("finishes a mark whose audit insert failed on a later sweep", async () => {
    const { db, client } = fakeDatabase(row());
    db.auditMode = "error";
    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: relisted(row()),
      }),
    ).rejects.toThrow("Could not record the legacy refund review.");
    expect(db.audits).toHaveLength(0);
    const attempt7 = db.attempts[0];
    assert.isDefined(attempt7);
    expect(attempt7.recovery_context).toMatchObject({
      needsPerson: true,
      auditPending: true,
    });

    db.auditMode = "ok";
    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: relisted(attempt7),
      }),
    ).resolves.toBe(true);
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({
      tenant_id: "tenant-1",
      donation_id: "donation-1",
      downstream_effects: { refundAttemptId: "attempt-1", needsPerson: true },
    });
    const attempt8 = db.attempts[0];
    assert.isDefined(attempt8);
    expect(attempt8.recovery_context).not.toHaveProperty("auditPending");
  });

  it("lists a mark that still waits for its audit event, so later sweeps do not skip it", async () => {
    const ors: string[] = [];
    const isFilters: [string, unknown][] = [];

    const chain: Row = {
      select: () => chain,
      or(filter: string) {
        ors.push(filter);

        return chain;
      },
      is(column: string, value: unknown) {
        isFilters.push([column, value]);

        return chain;
      },
      lte: () => chain,
      gt: () => chain,
      order: () => chain,
      limit: () => chain,
      then(resolve: (value: unknown) => unknown) {
        return Promise.resolve({ data: [], error: null }).then(resolve);
      },
    };

    await listLegacyRefundsForReview({
      supabaseAdmin: { from: () => chain } as never,
      afterId: null,
      cutoff: "2026-12-07T00:00:00.000Z",
    });
    expect(isFilters).not.toContainEqual([
      "recovery_context->>needsPerson",
      null,
    ]);
    expect(ors).toContain(
      "recovery_context->>needsPerson.is.null,recovery_context->>auditPending.eq.true",
    );
  });
});
