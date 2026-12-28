export const PENDING_LOCK_COLUMNS: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["audit_logs", ["details"]],
    [
      "donations",
      [
        "donor_id",
        "pledge_id",
        "stripe_payment_intent_id",
        "stripe_charge_id",
        "stripe_refund_ids",
        "provider_account_ref",
      ],
    ],
    ["donor_activities", ["donor_id"]],
    ["donor_pledges", ["donor_id", "payment_method", "stripe_subscription_id"]],
    ["donors", ["stripe_customer_id"]],
    ["email_send_logs", ["recipient_id", "recipient_kind"]],
    ["gift_receipt_facts", ["fact_reason"]],
    ["posted_gift_entries", ["entry_kind", "entry_reason", "source_key"]],
  ]);
