import { ANSWERS, NATIVE_POLICY } from "../issue-3702/native-books-answers";
import { seededRow } from "./foreign-id-organizations";
import type { Organization } from "./foreign-id-organizations";
import type { Json } from "@asym/database/types";

export type JsonArgument =
  | { names: (organization: Organization) => Json }
  | { namesNoRow: string; value: Json };

const idOf = (organization: Organization, name: string) =>
  String(seededRow(organization, name).id);

const uploadedImage = (organization: Organization) => [
  {
    type: "image",
    url: `/api/media/${idOf(organization, "missionary photo")}`,
  },
];

const fundCorrection = (organization: Organization) => ({
  fundId: idOf(organization, "public.funds"),
  lineId: idOf(organization, "public.posted_gift_lines"),
});

const tableLayout: JsonArgument = {
  namesNoRow:
    "A saved table layout: the command stores it and looks nothing up",
  value: {},
};

const templateBinding: JsonArgument = {
  namesNoRow: "A family key, a variant key and merge tag names",
  value: {
    family_key: "sweep",
    variant_key: "default",
    required_merge_tags: [],
  },
};

const receiptSnapshot: JsonArgument = {
  namesNoRow:
    "A record of what the staff person saw, stored and never looked up",
  value: {},
};

const automationPart = (value: Json): JsonArgument => ({
  namesNoRow: "A rule definition: the command stores it and looks nothing up",
  value,
});

const accountingChoices: JsonArgument = {
  namesNoRow:
    "Answers to the accounting policy questions, and other keys are refused",
  value: NATIVE_POLICY,
};

const entryByHand: JsonArgument = {
  names: (organization) => {
    const line = {
      account_id: String(
        seededRow(organization, "private.accounting_accounts").account_id,
      ),
      fund_id: idOf(organization, "public.funds"),
    };

    return {
      entry_date: `${organization.year}-02-01`,
      entry_kind: "ordinary",
      reason: "The foreign ID sweep corrects this entry",
      correction: "adjustment",
      corrects_entry_id: idOf(organization, "private.accounting_entries"),
      lines: [
        { ...line, debit_amount: 1 },
        { ...line, credit_amount: 1 },
      ],
    };
  },
};

const restrictionRelease: JsonArgument = {
  names: (organization) => ({
    entry_date: `${organization.year}-02-01`,
    entry_kind: "ordinary",
    reason: "The foreign ID sweep releases this money",
    fund_id: idOf(organization, "public.funds"),
    restriction_key: "no_words_saved",
    other_order: false,
    evidence: [
      {
        entry_id: idOf(organization, "private.accounting_entries"),
        ordinal: 1,
        amount: 1,
      },
    ],
  }),
};

const fundTransfer: JsonArgument = {
  names: (organization) => ({
    entry_date: `${organization.year}-02-01`,
    entry_kind: "ordinary",
    reason: "The foreign ID sweep moves this money",
    account_id: String(
      seededRow(organization, "private.accounting_accounts").account_id,
    ),
    from_fund_id: idOf(organization, "public.funds"),
    to_fund_id: idOf(organization, "worker fund"),
    restriction_key: "no_words_saved",
    same_terms: true,
    reference: null,
    amount: 1,
  }),
};

const namedEntry: JsonArgument = {
  names: (organization) => ({
    act: "gift_from_history",
    entry_date: `${organization.year}-02-01`,
    entry_kind: "ordinary",
    reason: "The foreign ID sweep records this gift",
    reference: null,
    file_id: idOf(organization, "kept opening file"),
    account_id: String(
      seededRow(organization, "private.accounting_accounts").account_id,
    ),
    gift_ids: [idOf(organization, "public.posted_gifts")],
    fee: null,
  }),
};

const settledPayout: JsonArgument = {
  names: (organization) => ({
    fact_id: idOf(organization, "payout that left"),
    shares: [{ fund_id: idOf(organization, "public.funds"), amount: 1 }],
  }),
};

const settledMoney: JsonArgument = {
  names: (organization) => ({
    money_id: idOf(organization, "movement at the processor"),
    role: "expense",
    account_id: String(
      seededRow(organization, "private.accounting_accounts").account_id,
    ),
    fund_id: idOf(organization, "public.funds"),
    expense_function: "management",
    activity_region: "united_states",
  }),
};

const deductibilityAnswer: JsonArgument = {
  namesNoRow: "A tax deductibility answer, checked by its shape",
  value: { deductibility_policy: "fully_deductible" },
};

const importFields: JsonArgument = {
  namesNoRow:
    "Keys of fields in the plan of the import, which name no row of any table",
  value: [],
};

const bankRows: JsonArgument = {
  namesNoRow: "The rows of a bank statement: a date, an amount and text",
  value: [
    {
      row: 1,
      date: "2026-02-15",
      direction: "money_in",
      amount: 5000,
      status: "posted",
      description: "Deposit",
      reference: null,
      sha256: "b".repeat(64),
      place: 1,
    },
  ],
};

const disconnectImpact: JsonArgument = {
  names: (organization) => ({
    revision: Number(
      seededRow(organization, "private.tenant_resend_receiving").revision,
    ),
    movedDomains: [
      String(
        seededRow(organization, "private.tenant_resend_moved_domains").domain,
      ),
    ],
    lookupSince: String(
      seededRow(organization, "private.tenant_resend_lookups").since,
    ),
    waitingMessages: 0,
  }),
};

const jsonArguments = {
  "activate_accounting_fund_mapping.changes": {
    names: (organization) => [
      {
        missionary_id: idOf(organization, "public.missionaries"),
        fund_id: idOf(organization, "public.funds"),
      },
    ],
  },
  "adopt_recurring_invoice_case.lines": {
    names: (organization) => [
      {
        line_id: idOf(organization, "public.recurring_lines"),
        amount_cents: 1,
      },
    ],
  },
  "append_eve_audit_event.event": {
    names: (organization) => ({
      runId: idOf(organization, "public.eve_run_summaries"),
      action: "sweep.checked",
      policyId: "sweep-policy",
      policyStatus: "active",
      result: "succeeded",
      decisionSummary: "Recorded by the foreign ID sweep",
    }),
  },
  "append_eve_shared_context_claim.claim": {
    names: (organization) => ({
      ...seededRow(organization, "public.eve_shared_context_claims"),
      id: null,
      created_at: null,
      relationship: "supports",
      related_claim_ids: [
        idOf(organization, "public.eve_shared_context_claims"),
      ],
    }),
  },
  "append_eve_shared_context_claim.conflict": {
    names: (organization) => ({
      ...seededRow(organization, "public.eve_shared_context_conflicts"),
      id: null,
      claim_ids: [idOf(organization, "public.eve_shared_context_claims")],
    }),
  },
  "apply_posted_gift_item.proposal": { names: fundCorrection },
  "apply_reviewed_gift_item.proposal": { names: fundCorrection },
  "change_imports_switch.gates": {
    namesNoRow: "Names of safety checks and of the switch each belongs to",
    value: [],
  },
  "change_bank_matches.matches": {
    names: (organization) => [
      {
        bank: [String(seededRow(organization, "live bank row").observation_id)],
        books: [
          {
            entry_id: idOf(organization, "private.accounting_entries"),
            ordinal: 1,
          },
          {
            open_item_id: idOf(
              organization,
              "private.bank_reconciliation_open_items",
            ),
          },
        ],
      },
    ],
  },
  "check_bank_statement.rows": bankRows,
  "checkout_giving_config.targets": {
    names: (organization) => [{ fund_id: idOf(organization, "public.funds") }],
  },
  "close_eve_launch_canary.results": {
    namesNoRow: "Six named true or false results, and other keys are refused",
    value: {
      state_visible: true,
      trigger_gate_current: true,
      audit_recorded: true,
      budget_enforced: true,
      notification_safe: true,
      non_destructive_canary: true,
    },
  },
  "commit_import.expected": {
    namesNoRow: "The row counts of the reviewed import, compared as one value",
    value: {},
  },
  "confirm_accounting_policy.choices": accountingChoices,
  "confirm_data_import.left_out_fields": importFields,
  "resume_data_import.left_out_fields": importFields,
  "confirm_data_import.omitted_rows": {
    namesNoRow:
      "Line numbers within the current plan. They cannot name another import or tenant.",
    value: [],
  },
  "count_data_import_people.left_out_fields": importFields,
  "correct_posted_gift.proposal": { names: fundCorrection },
  "create_crm_table_named_view.settings": tableLayout,
  "create_email_template.binding": templateBinding,
  "create_email_template.payload": {
    namesNoRow: "Template text and design: the command looks nothing up",
    value: {
      name: "Sweep template",
      builder: "react_email",
      design_json: {},
    },
  },
  "create_eve_launch_manifest.document": {
    namesNoRow: "A release description checked by its shape and content hash",
    value: {},
  },
  "create_eve_model_policy_draft.policy": {
    namesNoRow: "Model names and limits checked by their shape",
    value: {},
  },
  "create_ministry_update.media": { names: uploadedImage },
  "create_pdf_template.payload": {
    names: (organization) => ({
      name: "Sweep template",
      design: {},
      native_template_current_draft_version_id: idOf(
        organization,
        "public.pdf_template_versions",
      ),
    }),
  },
  "disconnect_tenant_email_after_review.impact": disconnectImpact,
  "disconnect_tenant_email_settings.impact": disconnectImpact,
  "duplicate_email_template.binding": templateBinding,
  "evaluate_eve_model_policy_draft.eval_summary": {
    namesNoRow: "Ignored: the command evaluates the stored policy itself",
    value: {},
  },
  "ministry_update_asset_ids.media": {
    namesNoRow: "The function reads only its own arguments and opens no table",
    value: [],
  },
  "missionary_task_command.patch": {
    names: (organization) => ({
      title: "Sweep task",
      status: "not_started",
      donor_id: idOf(organization, "public.donors"),
    }),
  },
  "missionary_task_command.place": {
    names: (organization) => ({
      before_id: idOf(organization, "other task"),
      after_id: null,
    }),
  },
  "missionary_task_page.after": {
    names: (organization) => ({
      done: false,
      sort: -1,
      created: "2100-01-01T00:00:00Z",
      id: idOf(organization, "other task"),
    }),
  },
  "decide_accounting_placed_gifts.lines": {
    names: (organization) => [
      {
        terms_key: `line:${idOf(organization, "public.posted_gift_lines")}`,
        expected_version: 0,
      },
    ],
  },
  "import_accounting_journals.request": {
    names: (organization) => ({
      action: "preview",
      source: "payroll",
      file: {
        size: 120,
        sha256: "a".repeat(64),
        version: 1,
        mapping: {
          columns: { account: "Account" },
          accounts: {
            rent: String(
              seededRow(organization, "private.accounting_accounts").account_id,
            ),
          },
          funds: { A: idOf(organization, "public.funds") },
          functions: {},
        },
        journals: [
          {
            reference: "June",
            date: `${organization.year}-02-01`,
            reason: "",
            reverse: false,
            lines: [
              {
                row: 2,
                account: "rent",
                fund: "A",
                cents: -100,
                fact: "payment",
                factId: idOf(
                  organization,
                  "private.external_payment_occurrences",
                ),
              },
            ],
          },
        ],
      },
    }),
  },
  "post_accounting_entry.entry": entryByHand,
  "post_fund_transfer.transfer": fundTransfer,
  "post_named_entry.act": namedEntry,
  "post_restriction_release.release": restrictionRelease,
  "prepare_native_books.answers": {
    namesNoRow:
      "Answers from a closed list and an opening date, and other keys are refused",
    value: ANSWERS,
  },
  "import_bank_statement.reading": {
    namesNoRow: "How a person said the columns of a file are read",
    value: {},
  },
  "import_bank_statement.rows": bankRows,
  "preview_settled_payout.payout": settledPayout,
  "settle_payout.payout": settledPayout,
  "preview_accounting_entry.entry": entryByHand,
  "preview_fund_transfer.transfer": fundTransfer,
  "preview_named_entry.act": namedEntry,
  "preview_restriction_release.release": restrictionRelease,
  "preview_settled_money.money": settledMoney,
  "settle_processor_money.money": settledMoney,
  "read_accounting_policy.choices": accountingChoices,
  "create_accounting_release.costs": {
    namesNoRow:
      "A release holds one kind of fact. This sweep sends gifts. The processor-fees test checks who can review and release costs.",
    value: null,
  },
  "create_accounting_release.payouts": {
    namesNoRow:
      "A release holds one kind of fact. This sweep sends gifts. The payout-release-routes test submits another organization's payout.",
    value: null,
  },
  "create_accounting_release.refunds": {
    namesNoRow:
      "A release holds gifts or refunds, never both. This call sends gifts. The AL-1091 refund-release-routes test submits another organization's refund.",
    value: null,
  },
  "read_accounting_refund_review.refunds": {
    names: (organization) => [
      { refund_id: idOf(organization, "recorded refund"), treatment: null },
    ],
  },
  "hard_close_accounting_period.attestation": {
    names: (organization) => ({
      confirmed: [],
      cards: [
        String(
          seededRow(organization, "private.accounting_accounts").account_id,
        ),
      ],
      cards_text: "The card statement agrees.",
      exceptions: [
        {
          account_id: String(
            seededRow(organization, "private.accounting_accounts").account_id,
          ),
          reason: "The bank owes us an answer.",
        },
      ],
    }),
  },
  "save_bank_reconciliation.statement": {
    names: (organization) => ({
      end_date: `${organization.year}-01-31`,
      closing_balance: organization.cents,
      opening_balance: null,
      opening_list: [
        {
          open_item_id: idOf(
            organization,
            "private.bank_reconciliation_open_items",
          ),
          date: `${organization.year}-01-10`,
          reference: "Check 104",
          amount: organization.cents,
        },
      ],
    }),
  },
  "record_eve_governance_decision.record": {
    names: (organization) => ({
      id: idOf(organization, "public.eve_run_summaries"),
      action: "sweep.checked",
      decision: "allowed",
      reason: "Recorded by the foreign ID sweep",
      status: "completed",
    }),
  },
  "preview_posted_gift_change.proposal": { names: fundCorrection },
  "request_contribution_change.proposal": { names: fundCorrection },
  "request_reviewed_gift_change.proposal": { names: fundCorrection },
  "request_gift_refund.lines": {
    names: (organization) => ({
      [idOf(organization, "public.posted_gift_lines")]: 1,
    }),
  },
  "request_receipt_resend.evidence": {
    names: (organization) => ({
      expectedFactsVersion: 1,
      kind: "provider_case",
      reference: idOf(organization, "public.payment_event_cases"),
      identifier: String(
        seededRow(organization, "receipt delivery").idempotency_key,
      ),
    }),
  },
  "request_receipt_resends.confirmation": receiptSnapshot,
  "request_receipt_resends.items": {
    names: (organization) => [
      {
        donation_id: idOf(organization, "public.donations"),
        staged_gift_id: idOf(organization, "public.staged_gifts"),
      },
    ],
  },
  "request_receipt_resends.preview": receiptSnapshot,
  "request_receipt_resends.selection": receiptSnapshot,
  "request_site_publish.navigation_body": {
    names: (organization) => ({
      href: `/workers/${idOf(organization, "public.missionaries")}`,
    }),
  },
  "request_site_publish.page_body": {
    names: (organization) => ({
      href: `/workers/${idOf(organization, "public.missionaries")}`,
    }),
  },
  "resolve_eve_shared_context_conflict.resolution": {
    names: (organization) => ({
      conflict_id: idOf(organization, "public.eve_shared_context_conflicts"),
      selected_claim_ids: [
        idOf(organization, "public.eve_shared_context_claims"),
      ],
      policy_id: "sweep-policy",
      evidence: [{ note: "observed" }],
      outcome: "resolved",
    }),
  },
  "record_data_import_columns.columns": {
    namesNoRow: "Column numbers, headings and field keys: nothing is looked up",
    value: [],
  },
  "resolve_parked_provider_work.lines": {
    names: (organization) => [
      { fund_id: idOf(organization, "public.funds"), amount_cents: 1 },
    ],
  },
  "restore_email_template_version.binding": templateBinding,
  "review_staged_gift_allocations.allocations": {
    names: (organization) => [
      {
        fund_id: idOf(organization, "public.funds"),
        amount: organization.cents,
      },
    ],
  },
  "save_crm_tenant_table_default.settings_patch": tableLayout,
  "save_crm_user_table_preference.settings_patch": tableLayout,
  "save_field_support_person.request": {
    names: (organization) => ({
      action: "add",
      support_assignment_id: idOf(
        organization,
        "private.field_support_assignments",
      ),
      worker_id: idOf(organization, "public.missionaries"),
      associate: true,
      give_access: false,
      starts_at: null,
    }),
  },
  "save_ministry_update.media": { names: uploadedImage },
  "save_mission_control_automation_rule.actions": automationPart([]),
  "save_mission_control_automation_rule.conditions": automationPart([]),
  "save_mission_control_automation_rule.trigger": automationPart({}),
  "save_workspace_guide_draft.draft": {
    namesNoRow: "The text of the guide, stored and never looked up",
    value: { title: "Sweep guide", introduction: "", suggestions: [] },
  },
  "save_workspace_resource_draft.draft": {
    namesNoRow: "The text of the resource, stored and never looked up",
    value: {
      title: "Sweep resource",
      description: "",
      link: "",
      category: "",
      language: "",
      format: "",
      size: "",
      audience: [],
    },
  },
  "set_fund_deductibility.answer": deductibilityAnswer,
  "set_gift_line_deductibility.answer": deductibilityAnswer,
  "set_recurring_pm.card": {
    names: (organization) => ({
      setup_intent_id: String(
        seededRow(organization, "public.recurring_pm_setups").setup_intent_id,
      ),
    }),
  },
  "staff_giving_report_snapshot.filters": {
    names: (organization) => ({ fundId: idOf(organization, "worker fund") }),
  },
  "stage_accounting_connection.companies": {
    namesNoRow:
      "Companies at the accounting provider, stored on the sign-in and never looked up in Core",
    value: [{ external_id: "9130347", name: "Sweep company" }],
  },
  "stage_data_import_rows.rows": {
    namesNoRow: "Checked file rows: stored by their number, nothing looked up",
    value: [],
  },
  "start_cms_media_upload.details": {
    namesNoRow:
      "Alt text, credit and folder are descriptive text on the receipt",
    value: { alt: "River crossing", credit: null, folder: null },
  },
  "submit_ministry_update.media": { names: uploadedImage },
  "support_admit_reply.message": {
    namesNoRow: "The finished text of the reply, stored on the new message",
    value: {
      document: { type: "doc" },
      subject: "Sweep reply",
      html: "<p>Sweep reply</p>",
      text: "Sweep reply",
    },
  },
  "support_admit_reply.frozen": {
    namesNoRow:
      "The sealed mail with its digests, compared with the row that the draft names",
    value: {},
  },
  "support_save_reply_draft.body": {
    namesNoRow: "The text of the draft, stored on the draft",
    value: { type: "doc" },
  },
  "support_send_reply.attachments": {
    namesNoRow: "File name, type, size and address, stored on the new message",
    value: [],
  },
  "support_send_reply.body_json": {
    namesNoRow: "The text of the reply, stored on the new message",
    value: {},
  },
  "set_field_support_source.sources": {
    names: (organization) => [
      { kind: "fund", id: idOf(organization, "public.funds"), version: 0 },
    ],
  },
  "record_reimbursement_payment.amounts": {
    names: (organization) => [
      {
        amount_id: idOf(organization, "private.reimbursement_obligations"),
        amount_minor: 1,
      },
    ],
  },
  "update_crm_table_named_view.settings": tableLayout,
  "update_donor_portal_profile.donor_patch": {
    names: (organization) => ({
      avatar_asset_id: idOf(organization, "donor photo"),
    }),
  },
  "update_donor_portal_profile.profile_patch": {
    namesNoRow: "The caller's own name and phone fields",
    value: { first_name: "Sweep" },
  },
  "update_email_template.binding": templateBinding,
  "update_email_template.patch": {
    namesNoRow: "Template text and design, and other keys are refused",
    value: { name: "Sweep template" },
  },
  "create_crm_household.household": {
    names: (organization) => ({
      name: "Sweep family",
      head_party_id: idOf(organization, "public.parties"),
      members: [{ party_id: idOf(organization, "public.parties") }],
    }),
  },
  "update_crm_household.values": {
    names: (organization) => ({
      head_party_id: idOf(organization, "public.parties"),
    }),
  },
  "create_crm_organization.organization": {
    namesNoRow: "A new organization with profile and contact fields only",
    value: { name: "Sweep organization" },
  },
  "update_crm_organization.values": {
    namesNoRow: "Only the profile of the organization named by the ID argument",
    value: { name: "Edited organization" },
  },
  "create_crm_person.values": {
    namesNoRow:
      "A list of contact fields and their texts, and other fields are refused",
    value: [{ field: "first_name", value: "Sweep" }],
  },
  "update_missionary_partner.patch": {
    namesNoRow: "Contact fields of the partner named by the ID argument",
    value: { phone: "555-0100" },
  },
  "update_own_profile.missionary_patch": {
    namesNoRow: "The caller's own phone, location, field and social links",
    value: {},
  },
  "update_own_profile.profile_patch": {
    names: (organization) => ({
      avatar_url: `https://files.example.test/storage/v1/object/public/profiles/avatars/${organization.side.tenant}/${organization.staff.user}/face.png`,
    }),
  },
  "update_pdf_template.patch": {
    names: (organization) => ({
      native_template_current_draft_version_id: idOf(
        organization,
        "public.pdf_template_versions",
      ),
    }),
  },
  "upsert_tenant_email_settings.settings": {
    namesNoRow: "Sender names, addresses and an encrypted key",
    value: {
      default_from_email: "sweep@example.test",
      default_from_name: "Sweep",
      resend_api_key_encrypted: "sealed",
      resend_api_key_hint: "1234",
    },
  },
  "upsert_workflow_notification_policy.overrides": {
    namesNoRow: "Two lists of workflow names, and other keys are refused",
    value: {},
  },
  "web_studio_menu_preview.body": {
    names: (organization) => ({
      items: [
        {
          label: "Page",
          href: "/",
          pageId: String(
            seededRow(organization, "public.site_releases").doc_id,
          ),
        },
      ],
    }),
  },
  "write_missionary_task.patch": {
    names: (organization) => ({
      title: "Sweep task",
      donor_id: idOf(organization, "public.donors"),
    }),
  },
} satisfies Record<string, JsonArgument>;

export const JSON_ARGUMENTS = new Map<string, JsonArgument>(
  Object.entries(jsonArguments),
);
