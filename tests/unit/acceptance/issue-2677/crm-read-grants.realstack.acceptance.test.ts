import { Client } from "pg";
import { expect, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";
import { readBoolean, readColumn } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrate database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const readColumns = {
  staged_gifts:
    "created_at crm_post_status donation_id fund_id gift_date id missionary_id paid_at posted_at receipt_status review_reason status tenant_id twenty_record_id updated_at",
  staged_gift_allocations:
    "amount created_at fund_id id is_fee_cover line_number memo missionary_id staged_gift_id tenant_id",
  donation_crm_links:
    "allocation_id created_at donation_id id last_error link_status scope staged_gift_id tenant_id twenty_record_id updated_at",
  missionaries:
    "created_at id location party_id profile_id tenant_id updated_at",
  contribution_approval_policies:
    "ownership_mode stronger_approval_categories suppressed_gates tenant_id",
  contribution_corrections:
    "correction_type created_at donation_id id status tenant_id",
  contribution_correction_requests:
    "action_type created_at donation_id id payload reason requested_by_profile_id status tenant_id",
  contribution_adjustments:
    "actor_profile_id adjustment_type created_at donation_id effective_values id reason source_surface status tenant_id",
  donor_merge_candidates:
    "existing_donor_id id incoming_donor_id status tenant_id",
  crm_table_user_preferences:
    "pinned_action_id profile_id schema_version settings table_id tenant_id",
  crm_table_tenant_defaults:
    "pinned_action_id schema_version settings table_id tenant_id",
  crm_table_named_views:
    "id is_default is_system name pinned_action_id position profile_id schema_version settings system_key table_id tenant_id updated_at view_type visibility",
  posted_gifts:
    "amount auto_posting_policy_version created_at currency donation_id entry_surface fee_cover_amount_cents gift_date gift_date_time_zone id import_batch_id is_anonymous legal_entity_id payment_account_binding_id posted_at posted_by_assignment_id posted_by_mode posted_by_user_id posting_kind receipt_eligibility receipt_ineligibility_reason recorded_outside_asym site_id source_code_id source_occurrence_key staged_gift_id tenant_id",
  donor_pledges:
    "amount billing_day_of_month billing_timezone created_at currency end_date failed_charge_count frequency fund_id id last_charge_at last_charge_attempt missionary_id next_charge_at next_payment_date pause_reason paused_at payments_completed payments_remaining retry_count start_date status tenant_id total_expected total_paid updated_at",
  gift_receipt_facts:
    "created_at currency facts_version gift_date gift_date_time_zone id issued_at issuer_country_code issuer_legal_name legal_entity_id posted_gift_id receipt_number tax_deductible_amount_cents tenant_id total_amount_cents",
};

test.skipIf(!ADMIN_URL)(
  "grants exactly the columns the CRM and staff contribution operations query, without direct writes or anonymous access (D-18, AL-2678 WP5-Expand: the CRM's worker labels reach a worker's login through missionaries.party_id and its account link; D-18, AL-2681 / AL-2671: 20270175010000 grants caller-session staff read columns on staged_gifts, donation_crm_links, contribution_corrections, and contribution_correction_requests; AL-2681 / AL-2671: 20270193010000 grants staged_gift_allocations.is_fee_cover, so a staff session names a fee-cover line whose reserved fund row it cannot read; D-18, AL-2681 / AL-2671: 20270204010000 grants staged_gift_allocations.line_number and contribution_adjustments.actor_profile_id, adjustment_type, reason and source_surface, because the staff gift detail reads them on the caller's session, and rows stay limited by the staff read policy; AL-2671 FR-01: 20270257010000 grants staged_gifts.gift_date and paid_at, because the staff gift detail and the CRM gift row read them on the caller's session to say why an undated gift cannot be approved; AL-2671: 20270323010000 grants posted_gifts and donor_pledges by column and leaves out the donor on a posted gift and its receipt facts, the donor's legal name and address on those facts, and a pledge's saved payment method, which no caller reads on its session; AL-2671: the close of the direct reads takes the donor, the payment method and the subscription of a pledge and the reason of a receipt fact, which the gated readers serve)",
  async () => {
    const db = new Client({ connectionString: ADMIN_URL });
    await db.connect();

    try {
      for (const [table, columns] of Object.entries(readColumns)) {
        const { rows } = await db.query<{
          attname: string;
          readable: boolean;
          public_read: boolean;
          writable: boolean;
        }>(
          `select a.attname, has_column_privilege('authenticated',a.attrelid,a.attnum,'select') as readable,
         has_column_privilege('anon',a.attrelid,a.attnum,'select') as public_read,
         has_column_privilege('authenticated',a.attrelid,a.attnum,'insert,update') as writable
         from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
         order by a.attname`,
          [`public.${table}`],
        );

        expect(
          rows
            .filter((row) => readBoolean(readColumn(row, "readable")))
            .map((row) => row.attname),
          table,
        ).toEqual(columns.split(" "));
        expect(
          rows.some((row) => row.public_read || row.writable),
          table,
        ).toBe(false);
        expect(
          readColumn(
            (
              await db.query(
                "select has_table_privilege('authenticated',$1,'delete') as can_delete",
                [`public.${table}`],
              )
            ).rows[0],
            "can_delete",
          ),
          table,
        ).toBe(false);
      }
    } finally {
      await db.end();
    }
  },
);
