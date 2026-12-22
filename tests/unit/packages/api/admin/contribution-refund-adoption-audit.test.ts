import type { JsonObject } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  adoptLegacyRefundForReview,
  listLegacyRefundsForReview,
} from "../../../../../packages/api/src/admin/contribution-operations/store";
import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import type { ContributionRefundAttempt } from "../../../../../packages/api/src/admin/contribution-operations/store";

type Row = JsonObject;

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
  let value: unknown = nested;

  if (key) {
    value = isRecord(nested) ? nested[key] : undefined;
  }

  return value === undefined || value === null
    ? null
    : String(z.union([z.string(), z.number(), z.boolean()]).parse(value));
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

interface RefundDatabase {
  attempts: Row[];
  audits: Row[];
  auditMode: AuditMode;
  beforeAuditInsert: (() => Promise<void>) | undefined;
}

function fakeDatabase(row: Row) {
  const db: RefundDatabase = {
    attempts: [row],
    audits: [],
    auditMode: "ok",
    beforeAuditInsert: undefined,
  };

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.split("/").at(-1);

    const rows =
      table === "contribution_refund_attempts" ? db.attempts : db.audits;

    const filters: Filter[] = [];

    for (const [column, value] of searchParams) {
      if (value.startsWith("eq.")) {
        filters.push({ column, op: "eq", value: value.slice(3) });
      } else if (value.startsWith("in.(")) {
        filters.push({
          column,
          op: "in",
          value: value.slice(4, -1).split(","),
        });
      } else if (value === "is.null") {
        filters.push({ column, op: "is", value: null });
      } else if (!["select", "limit"].includes(column)) {
        throw new Error(`Unexpected filter ${column}=${value}`);
      }
    }

    const values = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    const limit = searchParams.has("limit")
      ? Number(searchParams.get("limit"))
      : Infinity;

    const run = async () => {
      if (init?.method === "POST") {
        await db.beforeAuditInsert?.();

        if (
          z.string().min(1).safeParse(values.id).success &&
          db.audits.some((audit) => audit.id === values.id)
        ) {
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

      if (init?.method === "PATCH") {
        for (const r of found) {
          Object.assign(r, values);
        }
      }

      return { data: found.map((r) => ({ ...r })), error: null };
    };

    const { data, error } = await run();

    if (error) {
      return Response.json(error, { status: 400 });
    }

    if (
      new Headers(init?.headers).get("accept") ===
      "application/vnd.pgrst.object+json"
    ) {
      if (!data[0]) {
        return Response.json({ message: "no row" }, { status: 406 });
      }

      return Response.json(data[0]);
    }

    return Response.json(data);
  });

  return { db, client };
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

async function relisted(current: Row): Promise<ContributionRefundAttempt> {
  const supabaseAdmin = createFakeSupabaseClient(async () =>
    Response.json([
      {
        idempotency_key: "refund-idempotency-1",
        requested_amount: 1000,
        provider_reference_id: null,
        correction_id: null,
        claimed_at: "2026-12-01T00:00:00.000Z",
        finalized_at: "2026-12-01T00:00:00.000Z",
        created_at: "2026-12-01T00:00:00.000Z",
        ...current,
      },
    ]),
  );

  const [attempt] = await listLegacyRefundsForReview({
    supabaseAdmin,
    afterId: null,
    cutoff: "2026-12-07T00:00:00.000Z",
  });

  assert.isDefined(attempt);

  if ("error" in attempt) {
    throw attempt.error;
  }

  return attempt;
}

describe("adopting a finalized legacy refund for staff review (AL-2681 WP8c-2 Piece 7b)", () => {
  it("writes one automation audit event for the gift and organization of the row it updated", async () => {
    const { db, client } = fakeDatabase(row());
    const stale = { ...(await relisted(row())), donationId: "donation-stale" };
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
      attempt: await relisted(current),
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
    const atInsert = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    db.beforeAuditInsert = () => {
      db.beforeAuditInsert = undefined;
      atInsert.resolve(undefined);

      return release.promise;
    };

    const finish = async () => {
      const current = db.attempts[0];
      assert.isDefined(current);

      return await adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: await relisted(current),
      });
    };

    const first = finish();
    await atInsert.promise;

    try {
      await finish();
    } finally {
      release.resolve(undefined);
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
        attempt: await relisted(row()),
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
        attempt: await relisted(row()),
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
        attempt: await relisted(attempt5),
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
        attempt: await relisted(row()),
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
        attempt: await relisted(attempt7),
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

    const supabaseAdmin = createFakeSupabaseClient(async (input) => {
      const { searchParams } = postgrestRequestUrl(input);

      for (const [key, value] of searchParams) {
        if (key === "or") {
          ors.push(value.slice(1, -1));
        }

        if (value === "is.null") {
          isFilters.push([key, null]);
        }
      }

      return Response.json([]);
    });

    await listLegacyRefundsForReview({
      supabaseAdmin,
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
