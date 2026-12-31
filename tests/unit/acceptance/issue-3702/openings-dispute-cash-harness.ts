import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect } from "vitest";

import {
  GIVEN,
  LAST_MOMENT_BEFORE,
  OPENING,
  disputesKit,
} from "./openings-disputes-harness";
import { saved, simple } from "./openings-harness";

export const REFUND = {
  at: "2025-08-01T12:00:00Z",
  cents: 4000,
  status: "succeeded",
};

export const YEAR = Number(OPENING.slice(0, 4));
export const PAID = `${YEAR}-01-02T12:00:00Z`;
export const RETURNED = `${YEAR}-01-03T12:00:00Z`;

export function disputeCashKit(db: Client) {
  const kit = disputesKit(db);
  const { giving, ready } = kit;

  async function staffRefund(
    tenant: string,
    donation: string,
    finalized: string,
    status: string,
  ) {
    const key = randomUUID();
    const id = `re_${key.replaceAll("-", "")}`;

    await giving.machine(
      "SELECT to_jsonb(a) r FROM public.claim_contribution_refund_attempt_locked($1,$2,$3,$4) a",
      [tenant, donation, REFUND.cents, key],
    );

    if (status === "succeeded") {
      await giving.rows(
        `UPDATE public.donations
              SET refund_amount = $3, refunded_at = $4, stripe_refund_ids = ARRAY[$5::text]
            WHERE tenant_id = $1 AND id = $2`,
        [tenant, donation, REFUND.cents, finalized, id],
      );
    }

    await expect(
      giving.machine(
        `SELECT to_jsonb(f) r FROM public.contribution_refund_attempts a
            CROSS JOIN LATERAL public.finalize_contribution_refund_attempt_locked(
              a.tenant_id, a.idempotency_key, a.updated_at, $2::jsonb, $3) f
            WHERE a.idempotency_key = $1`,
        [key, { status, referenceId: id }, id],
      ),
    ).resolves.toMatchObject({ applied: true });
    await giving.rows(
      `UPDATE public.contribution_refund_attempts
            SET claimed_at = $3::timestamptz - interval '1 second', finalized_at = $3, updated_at = $3
          WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenant, key, finalized],
    );

    return id;
  }

  async function converge(tenant: string, id: string, status: string) {
    await expect(
      giving.machine(
        `SELECT jsonb_build_object('converged', public.converge_contribution_refund_attempt_locked(
             a.tenant_id, a.id, $3::jsonb)) AS r
           FROM public.contribution_refund_attempts AS a
           WHERE a.tenant_id = $1 AND a.provider_reference_id = $2`,
        [tenant, id, { status, referenceId: id }],
      ),
    ).resolves.toEqual({ converged: true });
  }

  async function legacyDebit() {
    const org = await ready();
    await saved(db, org, simple(org.fund), { attested: true });
    const stage = await giving.given(org, GIVEN);

    const id = await staffRefund(
      org.tenant,
      stage.donation,
      LAST_MOMENT_BEFORE,
      "pending",
    );

    await converge(org.tenant, id, "local_update_failed");
    await expect(
      giving.rows(
        `UPDATE public.contribution_corrections c SET failed_at = NULL
           FROM public.contribution_refund_attempts a
           WHERE a.tenant_id = $1 AND a.provider_reference_id = $2
             AND c.tenant_id = a.tenant_id AND c.id = a.correction_id
           RETURNING c.status`,
        [org.tenant, id],
      ),
    ).resolves.toEqual([{ status: "failed" }]);
    await giving.rows(
      `UPDATE public.contribution_refund_attempts
            SET recovery_context = recovery_context || '{"needsPerson":true}'::jsonb,
                updated_at = clock_timestamp()
          WHERE tenant_id = $1 AND provider_reference_id = $2`,
      [org.tenant, id],
    );
    await giving.rows("SELECT set_config('app.current_tenant_id', $1, true)", [
      org.tenant,
    ]);

    const balance = (day: string) =>
      giving.rows(
        `SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents,
                  private.accounting_gift_changes_since($1, $2, $3) AS changed`,
        [org.tenant, org.entity, day, stage.donation],
      );

    return { org, stage, id, balance };
  }

  return { ...kit, staffRefund, converge, legacyDebit };
}
