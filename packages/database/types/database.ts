import type { CurrencyFoundationTables } from "./currency-foundation.generated";
import type { JsonObject } from "./json";

/**
 * MULTI-TENANCY APPROACH
 *
 * asymmetric.al Platform uses Row Level Security (RLS) with tenant_id for data isolation.
 *
 * Architecture:
 * - All tenant-scoped tables include a `tenant_id` column (UUID)
 * - Memberships are modeled in `authz.memberships` (user_id + tenant_id + role)
 * - Supabase RLS policies enforce tenant isolation at the database level
 * - BFF route and handler checks provide primary permission enforcement
 * - Database RLS policies provide defense-in-depth backup enforcement
 *
 * Example RLS Policy (to be created in Supabase):
 * ```sql
 * CREATE POLICY "Users can only view their tenant's data"
 * ON public.donations
 * FOR SELECT
 * USING (tenant_id = (auth.jwt() -> 'app_metadata' ->> 'tenant_id')::uuid);
 * ```
 *
 * Benefits:
 * - Data isolation enforced at database layer (not application layer)
 * - Single database, single schema (simpler operations)
 * - Automatic filtering on all queries
 * - No risk of cross-tenant data leaks from application bugs
 */

export interface ReceiptReissueDue {
  tenant_id: string;
  staged_gift_id: string;
  facts_id: string;
}

export type UserRole =
  | "donor"
  | "missionary"
  | "admin"
  | "staff"
  | "super_admin";

export type MembershipRole = "donor" | "missionary" | "staff";

export type StaffSubrole =
  | "finance"
  | "mobilizer"
  | "development"
  | "hr"
  | "member_care";

export type DonationStatus =
  | "pending"
  | "processing"
  | "completed"
  | "failed"
  | "refunded";

export type GivingFrequency =
  | "weekly"
  | "biweekly"
  | "monthly"
  | "quarterly"
  | "yearly";

export type DonationSource = string;

export type MoneyCents = number;

export interface Profile {
  id: string;
  tenant_id: string;
  user_id: string;
  role: UserRole;
  first_name: string;
  last_name: string;
  display_name: string | null;
  email: string;
  avatar_url: string | null;
  phone: string | null;
  created_at: string;
  updated_at: string;
}

export interface Membership {
  user_id: string;
  tenant_id: string;
  role: MembershipRole;
  staff_role: StaffSubrole | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export type OrgPostVisibility = "all_donors" | "followers_only";

export interface Tenant {
  id: string;
  status: "active" | "suspended" | "closed";
  name: string;
  slug: string;
  org_post_visibility: OrgPostVisibility;
  org_settings: JsonObject;
  billing_email: string | null;
  default_timezone: string;
  locale: string;
  created_at: string;
  updated_at: string;
}

export interface LegalEntity {
  id: string;
  tenant_id: string;
  name: string;
  created_at: string;
}

export interface PaymentAccountBinding {
  id: string;
  tenant_id: string;
  legal_entity_id: string;
  created_at: string;
}

export interface GivingTargetEntityLock {
  id: string;
  tenant_id: string;
  legal_entity_id: string;
  fund_id: string | null;
  missionary_id: string | null;
}

export interface Site {
  id: string;
  tenant_id: string;
  name: string;
  is_default: boolean;
  status: "active" | "inactive";
  primary_domain: string | null;
  footer_credit: boolean;
}

export interface SiteDomain {
  host: string;
  tenant_id: string;
  generation: number;
  surfaces: ("website" | "donor_account" | "staff" | "missionary")[];
  site_id: string | null;
  expected_project: "donor" | "admin" | "missionary";
  control_proved_at: string;
  attached_at: string | null;
  attached_by: string | null;
  routing_proved_at: string | null;
  https_proved_at: string | null;
  sign_in_ready_at: string | null;
  activation_proved_at: string | null;
  activation_proved_by: string | null;
  state: "claimed" | "ready" | "active";
}

export interface DonorPortalHost {
  id: string;
  tenant_id: string;
  primary_domain: string | null;
}

export interface DonorAccountBrand {
  tenant_id: string;
  display_name: string;
}

export interface SiteFunctions {
  resolve_verified_host: {
    Args: { p_host: string };
    Returns: (Pick<
      SiteDomain,
      "tenant_id" | "site_id" | "generation" | "surfaces"
    > & {
      state: Exclude<SiteDomain["state"], "claimed">;
      is_home: boolean;
    })[];
  };
  resolve_donor_account_name: {
    Args: { p_label: string };
    Returns: {
      tenant_id: string;
      display_name: string;
      current_label: string;
    }[];
  };
  donor_account_label: {
    Args: { p_tenant_id: string };
    Returns: string | null;
  };
  resolve_home_host: {
    Args: { p_host: string };
    Returns: { primary_domain: string }[];
  };
  check_website_hand_off: {
    Args: { p_site_id: string; p_host: string | null };
    Returns: { tenant_id: string; host_admitted: boolean }[];
  };
  admit_public_request: {
    Args: { p_host: string; p_path: string | null };
    Returns: {
      tenant_id: string;
      release_id: string | null;
      listed: boolean | null;
      site_id: string;
      generation: number;
    }[];
  };
  admit_public_request_v2: {
    Args: { p_host: string; p_path: string | null };
    Returns: {
      tenant_id: string | null;
      release_id: string | null;
      listed: boolean | null;
      site_id: string;
      generation: number;
    }[];
  };
  read_public_release: {
    Args: { p_host: string; p_path: string; p_release_id: string };
    Returns: { body: unknown }[];
  };
  read_public_page_trail: {
    Args: { p_host: string; p_path: string };
    Returns: { path: string; title: string }[];
  };
  read_public_worker_frame: {
    Args: { p_host: string; p_path: string; p_release_id: string };
    Returns: {
      worker_id: string;
      name: string | null;
      tagline: string | null;
      story: string | null;
      updates: unknown;
      photo_asset_id: string | null;
    }[];
  };
  admit_public_media: {
    Args: { p_host: string; p_asset_id: string };
    Returns: { tenant_id: string }[];
  };
  read_public_project_frame: {
    Args: { p_host: string; p_path: string; p_release_id: string };
    Returns: { fund_id: string; name: string; public_note: string | null }[];
  };
  read_public_site: {
    Args: { p_host: string };
    Returns: {
      name: string;
      navigation: unknown;
      footer_credit: boolean;
      site_id: string;
      generation: number;
    }[];
  };
  organization_website_host: {
    Args: Record<string, never>;
    Returns: { host: string }[];
  };
  tenant_site_settings: {
    Args: { p_tenant_id: string };
    Returns: {
      sites: Pick<
        Site,
        "id" | "name" | "is_default" | "status" | "primary_domain"
      >[];
      brand: Pick<DonorAccountBrand, "display_name"> | null;
    };
  };
  tenant_site_settings_v2: {
    Args: { p_tenant_id: string };
    Returns: {
      sites: Pick<
        Site,
        | "id"
        | "name"
        | "is_default"
        | "status"
        | "primary_domain"
        | "footer_credit"
      >[];
      brand: Pick<DonorAccountBrand, "display_name"> | null;
    };
  };
  create_site: {
    Args: { p_tenant_id: string; p_name: string };
    Returns: Omit<Site, "footer_credit">;
  };
  set_site_status: {
    Args: { p_tenant_id: string; p_site_id: string; p_status: Site["status"] };
    Returns: Omit<Site, "footer_credit">;
  };
  set_site_identity: {
    Args: {
      p_tenant_id: string;
      p_site_id: string;
      p_name: string | null;
      p_footer_credit: boolean | null;
    };
    Returns: Site;
  };
  set_account_brand: {
    Args: { p_tenant_id: string; p_display_name: string };
    Returns: DonorAccountBrand;
  };
  designate_home: {
    Args: { p_tenant_id: string; p_host: string };
    Returns: DonorPortalHost;
  };
}

export interface DonorPortalGiftPageArgs {
  p_tenant_id: string;
  p_donor_id: string;
  p_login_id: string;
  p_after: string;
  p_limit: number;
}

export interface DonorPortalGiftPageRow<GiftDonation, PostedLine> {
  gift_key: string;
  donation: GiftDonation | null;
  posted_lines: PostedLine[];
  intakes_complete: boolean;
}

export interface DonorFeedPreferences {
  id: string;
  donor_id: string;
  tenant_id: string;
  show_org_posts: boolean;
  show_missionary_posts: boolean;
  follow_org: boolean;
  email_org_posts: boolean;
  email_missionary_posts: boolean;
  push_org_posts: boolean;
  push_missionary_posts: boolean;
  created_at: string;
  updated_at: string;
}

export interface Missionary {
  id: string;
  legal_entity_id: string;
  tenant_id: string;
  profile_id: string;
  bio: string | null;
  mission_field: string | null;
  funding_goal: MoneyCents;
  current_funding: MoneyCents;
  phone: string | null;
  location: string | null;
  tagline: string | null;
  timezone: string;
  region:
    | "Africa"
    | "SE Asia"
    | "Europe"
    | "Latin America"
    | "Middle East"
    | "North America";
  health_status: "healthy" | "needs_attention" | "at_risk" | "crisis";
  last_check_in: string | null;
  manual_attention: boolean;
  health_signals: {
    emotional: number;
    spiritual: number;
    physical: number;
    financial: number;
  };
  birth_date: string | null;
  social_links: {
    facebook?: string;
    instagram?: string;
    twitter?: string;
    youtube?: string;
    website?: string;
  };
  created_at: string;
  updated_at: string;
}

export interface MissionaryWithProfile extends Missionary {
  profile: Profile;
}

export interface Donor {
  id: string;
  tenant_id: string;
  profile_id: string | null;
  ministry_assignment_id: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  work_phone: string | null;
  preferred_contact: string | null;
  avatar_url: string | null;
  location: string | null;
  type: string | null;
  status: string | null;
  giving_preferences: JsonObject;
  total_given: MoneyCents;
  first_gift_date: string | null;
  last_gift_date: string | null;
  last_gift_amount: MoneyCents | null;
  gift_count: number;
  frequency: string | null;
  joined_date: string | null;
  tags: string[] | null;
  score: number | null;
  address: JsonObject | null;
  work_address: JsonObject | null;
  website: string | null;
  organization: string | null;
  title: string | null;
  birthday: string | null;
  anniversary: string | null;
  spouse: string | null;
  notes: string | null;
  do_not_contact: boolean;
  do_not_email: boolean;
  receipt_email_frequency: string;
  default_update_frequency: string | null;
  preferred_language: string;
  has_active_pledge: boolean | null;
  stripe_customer_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DonorWithProfile extends Donor {
  profile: Profile;
}

export interface Fund {
  id: string;
  legal_entity_id: string;
  system_purpose: "fee_cover" | null;
  tenant_id: string;
  name: string;
  description: string | null;
  target_amount: MoneyCents;
  goal_amount: MoneyCents;
  current_amount: MoneyCents;
  currency: string | null;
  missionary_id: string | null;
  is_active: boolean;
  start_date: string | null;
  end_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface Follow {
  id: string;
  tenant_id: string | null;
  donor_id: string | null;
  ministry_assignment_id: string | null;
  status: string;
  is_donor: boolean;
  approved_at: string | null;
  notification_frequency: string | null;
  muted: boolean;
  created_at: string;
}

export interface Donation {
  id: string;
  tenant_id: string | null;
  donor_id: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  amount: MoneyCents;
  currency: string;
  status: DonationStatus;
  donation_type: string | null;
  payment_method: string | null;
  is_recurring: boolean | null;
  recurring_interval: string | null;
  notes: string | null;
  stripe_payment_intent_id: string | null;
  gift_date: string;
  campaign_id: string | null;
  pledge_id: string | null;
  processed_at: string | null;
  completed_at: string | null;
  failed_at: string | null;
  error_code: string | null;
  error_message: string | null;
  stripe_charge_id: string | null;
  /** Convergent set of observed Stripe refund ids (provider proof only). */
  stripe_refund_ids: string[];
  refunded_at: string | null;
  refund_amount: MoneyCents;
  source: DonationSource | null;
  created_at: string;
  updated_at: string;
}

export interface ParkedProviderResolution {
  tenant_id: string;
  item_kind: "operation" | "event_case" | "event";
  item_id: string;
  attempt_generation: number;
  outcome: "retried" | "abandoned" | "adopted";
  reason: string;
  actor_user_id: string;
  assignment_id: string;
  resolved_at: string;
  source_donation_id: string | null;
  donation_id: string | null;
  evidence_event_id: string | null;
  provider_account_ref: string;
  livemode: boolean;
  payment_object_id: string | null;
}

export type ParkedMessageSettlement =
  | "already_recorded"
  | "refunds_fit"
  | "outside_core"
  | "no_money_moved"
  | "superseded";

export interface KnownRefundOfMessage {
  amount?: MoneyCents;
  on?: string;
  state: string;
}

export interface ParkedProviderMessage {
  what: "refund" | "refund_total" | "dispute";
  told?:
    | "pending"
    | "succeeded"
    | "failed"
    | "warning"
    | "open"
    | "lost"
    | "won"
    | "closed";
  toldAt: string;
  testMode: boolean;
  cause: string;
  settle?: ParkedMessageSettlement;
  canRetry: boolean;
  canIdentify: boolean;
  requestOpen?: boolean;
  amount?: MoneyCents;
  currency?: string;
  core?: {
    state: string;
    amount?: MoneyCents;
    currency?: string;
    sameGift?: boolean;
  };
  giftAmount?: MoneyCents;
  giftCurrency?: string;
  giftLowered?: boolean;
  countedRefunds?: KnownRefundOfMessage[];
  otherRefunds?: KnownRefundOfMessage[];
  returnedBy?: { amount?: MoneyCents; failedAt?: string };
  contributionId?: string;
  seen: string;
}

export interface ParkedProviderWorkItem {
  id: string;
  kind: ParkedProviderResolution["item_kind"];
  provenance?: "event" | "reconciliation";
  state: string;
  generation: number;
  attempt?: number;
  createdAt: string;
  eventType?: string;
  requestKind?: "create_payment" | "cancel_payment" | "refund";
  refundCanRetry?: boolean;
  refundCanAbandon?: boolean;
  canDismiss?: boolean;
  refundCheck?:
    | "scheduled"
    | "checking"
    | "retry"
    | "absent"
    | "adopted"
    | "pending"
    | "failed"
    | "restricted"
    | "disconnected"
    | "exhausted"
    | "conflict";
  donationId?: string;
  decisionOperationId?: string;
  evidenceEventId?: string;
  evidenceStatus?: "succeeded" | "canceled";
  requiresLines?: boolean;
  amount?: MoneyCents;
  currency?: string;
  collectedAmount?: MoneyCents;
  collectedCurrency?: string;
  account?: string;
  paymentObject?: string;
  message?: ParkedProviderMessage;
}

export interface ParkedProviderWorkPage {
  items: ParkedProviderWorkItem[];
  next: { createdAt: string; id: string } | null;
}

export type ContributionOperationSourceSurface =
  | "contribution_hub"
  | "donor_crm_record"
  | "automation"
  | "bulk_action"
  | "api";

export type ContributionCorrectionType =
  | "resend_receipt"
  | "approve_staged_gift"
  | "retry_staged_gift"
  | "crm_repost"
  | "metadata_update"
  | "refund"
  | "donor_relink"
  | "amount_correction"
  | "designation_correction"
  | "fund_correction"
  | "allocation_correction"
  | "receipt_correction"
  | "statement_correction"
  | "payment_state_correction"
  | "stripe_replay";

export type ContributionCorrectionStatus =
  | "pending"
  | "applied"
  | "failed"
  | "voided";

export interface ContributionOperationPromptSettings {
  tenant_id: string;
  default_reason_mode: "optional" | "required";
  allow_user_reason_prompt_reduction: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}

export interface ContributionOperationUserPreference {
  id: string;
  tenant_id: string;
  profile_id: string;
  reduce_reason_prompts: boolean;
  created_at: string;
  updated_at: string;
}

export interface ContributionCorrection {
  id: string;
  tenant_id: string;
  donation_id: string;
  staged_gift_id: string | null;
  correction_type: ContributionCorrectionType;
  status: ContributionCorrectionStatus;
  reason: string;
  source_surface: ContributionOperationSourceSurface;
  actor_profile_id: string | null;
  before_summary: JsonObject;
  after_summary: JsonObject;
  provider_outcome: JsonObject;
  donor_visible_effect: JsonObject;
  receipt_effect: JsonObject;
  statement_effect: JsonObject;
  audit_event_id: string | null;
  created_at: string;
  applied_at: string | null;
  failed_at: string | null;
}

export interface ContributionOperationAuditEvent {
  id: string;
  tenant_id: string;
  actor_profile_id: string | null;
  donation_id: string | null;
  staged_gift_id: string | null;
  donor_id: string | null;
  correction_id: string | null;
  operation: string;
  resource_type: string;
  resource_id: string | null;
  source_surface: ContributionOperationSourceSurface;
  reason: string | null;
  confirmation_label: string | null;
  policy_snapshot: JsonObject;
  before_snapshot: JsonObject;
  after_snapshot: JsonObject;
  provider_outcome: JsonObject;
  downstream_effects: JsonObject;
  related_task_ids: string[];
  related_batch_id: string | null;
  correlation_id: string;
  created_at: string;
}

export interface ContributionAdjustment {
  id: string;
  tenant_id: string;
  donation_id: string;
  correction_id: string | null;
  adjustment_type: string;
  status: "applied" | "reversed";
  effective_values: JsonObject;
  reason: string;
  actor_profile_id: string | null;
  source_surface: ContributionOperationSourceSurface;
  base_revision: string | null;
  idempotency_key: string | null;
  created_at: string;
}

export interface ContributionApprovalPolicy {
  tenant_id: string;
  ownership_mode:
    | "no_approval_required"
    | "one_approver"
    | "separation_of_duties";
  suppressed_gates: string[];
  stronger_approval_categories: string[];
  reminder_hours: number;
  escalation_hours: number | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContributionCorrectionRequest {
  id: string;
  tenant_id: string;
  donation_id: string | null;
  posted_gift_id: string | null;
  requester_assignment_id: string | null;
  request_command_id: string | null;
  action_type: string;
  payload: JsonObject;
  reason: string;
  requested_by_profile_id: string | null;
  source_surface: ContributionOperationSourceSurface;
  status:
    | "pending"
    | "approved"
    | "rejected"
    | "superseded"
    | "decision_pending"
    | "decision_approved"
    | "decision_refused";
  expected_revision: string | null;
  idempotency_key: string | null;
  receipt_delivery_proposal: JsonObject;
  decided_by_profile_id: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  applied_adjustment_id: string | null;
  approval_task_id: string | null;
  follow_up_task_id: string | null;
  last_reminder_at: string | null;
  escalated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContributionApprovalNotificationSettings {
  tenant_id: string;
  create_approval_task: boolean;
  in_app_enabled: boolean;
  email_enabled: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContributionApprovalNotificationPreference {
  id: string;
  tenant_id: string;
  profile_id: string;
  in_app_enabled: boolean;
  email_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface ContributionApprovalNotification {
  id: string;
  tenant_id: string;
  correction_request_id: string;
  recipient_profile_id: string | null;
  channel: "in_app" | "email";
  kind: "approval_requested" | "reminder" | "escalation" | "outcome";
  dedupe_key: string;
  payload: JsonObject;
  created_at: string;
}

export type ContributionNotificationMode =
  | "auto_notify"
  | "always_ask"
  | "staff_chooses";

export type ContributionNotificationDecision =
  | "sent"
  | "suppressed"
  | "blocked"
  | "failed"
  | "not_required";

export interface EmailTemplateSystemBinding {
  id: string;
  tenant_id: string;
  template_id: string;
  family_key: string;
  variant_key: string;
  required_merge_tags: string[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ContributionNotificationSetting {
  id: string;
  tenant_id: string;
  action_type: string;
  mode: ContributionNotificationMode;
  suppression_reason_required: boolean;
  task_assignment_mode: "actor_only" | "queue_only" | "actor_and_queue";
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}

export interface ContributionNotificationEvent {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  operation_audit_event_id: string | null;
  correction_id: string | null;
  action_type: string;
  template_id: string | null;
  template_version_id: string | null;
  template_family: string | null;
  template_variant: string | null;
  template_version: number | null;
  decision: ContributionNotificationDecision;
  policy_snapshot: JsonObject;
  suppression_reason: string | null;
  personal_note_present: boolean;
  recipient_donor_id: string | null;
  recipient_email: string | null;
  email_send_log_id: string | null;
  provider_status: string | null;
  provider_message_id: string | null;
  error_code: string | null;
  error_message: string | null;
  task_ids: string[];
  created_at: string;
  sent_at: string | null;
}

export type MissionControlTaskStatus =
  | "open"
  | "in_progress"
  | "completed"
  | "dismissed"
  | "suppressed";

export type MissionControlTaskUrgency = "normal" | "high" | "critical";

export type MissionControlAttentionStatus =
  | "open"
  | "resolved"
  | "dismissed"
  | "suppressed";

export interface MissionControlQueue {
  id: string;
  tenant_id: string;
  key: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface MissionControlTask {
  id: string;
  tenant_id: string;
  title: string;
  description: string | null;
  status: MissionControlTaskStatus;
  urgency: MissionControlTaskUrgency;
  queue_id: string | null;
  assignee_profile_id: string | null;
  source_module: string;
  issue_type: string;
  created_by_profile_id: string | null;
  created_by_kind: "human" | "system";
  due_at: string | null;
  completed_at: string | null;
  dismissed_at: string | null;
  dismissed_reason: string | null;
  suppressed_at: string | null;
  suppressed_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface MissionControlTaskLink {
  id: string;
  tenant_id: string;
  task_id: string;
  record_type: string;
  record_id: string;
  relationship: string | null;
  metadata: JsonObject;
  created_at: string;
}

export interface MissionControlAttentionItem {
  id: string;
  tenant_id: string;
  dedupe_key: string;
  issue_type: string;
  urgency: MissionControlTaskUrgency;
  status: MissionControlAttentionStatus;
  task_id: string | null;
  summary: string;
  details: JsonObject;
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
  dismissed_at: string | null;
  suppressed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type MissionControlAutomationMode = "simple" | "advanced";

export type MissionControlAutomationRunMode = "automatic" | "review_first";

export interface MissionControlAutomationRule {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  mode: MissionControlAutomationMode;
  trigger: JsonObject;
  conditions: unknown[];
  actions: unknown[];
  run_mode: MissionControlAutomationRunMode;
  reviewer_policy: JsonObject;
  failure_policy: JsonObject;
  activity_log_policy: JsonObject;
  enabled: boolean;
  activation_status: string;
  version: number;
  last_preview_id: string | null;
  last_test_run_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  disabled_at: string | null;
  disabled_by: string | null;
}

export interface MissionControlAutomationActivityLog {
  id: string;
  tenant_id: string;
  rule_id: string | null;
  run_id: string | null;
  trigger: JsonObject;
  matched_records: unknown[];
  attempted_actions: unknown[];
  completed_actions: unknown[];
  skipped_actions: unknown[];
  failures: unknown[];
  notifications: unknown[];
  created_tasks: string[];
  actor_profile_id: string | null;
  actor_kind: "human" | "system";
  created_at: string;
}

export type ContributionOperationBatchStatus =
  | "running"
  | "complete"
  | "complete_with_issues"
  | "failed"
  | "cancelled";

export type ContributionOperationBatchExecutionMode =
  | "immediate"
  | "background";

export type ContributionOperationBatchItemStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "skipped"
  | "failed";

export interface ContributionOperationBatch {
  id: string;
  tenant_id: string;
  operation: string;
  risk_level: "low" | "high";
  source_surface: string;
  selection_snapshot: JsonObject;
  preview_snapshot: JsonObject;
  preview_skipped: boolean;
  confirmation_snapshot: JsonObject;
  reason: string | null;
  status: ContributionOperationBatchStatus;
  execution_mode: ContributionOperationBatchExecutionMode;
  total_count: number;
  processed_count: number;
  succeeded_count: number;
  skipped_count: number;
  failed_count: number;
  follow_up_task_count: number;
  created_by_profile_id: string | null;
  activity_audit_event_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  cancelled_at: string | null;
}

export interface ContributionOperationBatchItem {
  id: string;
  batch_id: string;
  tenant_id: string;
  record_index: number;
  resource_type: string;
  resource_id: string | null;
  donation_id: string | null;
  staged_gift_id: string | null;
  status: ContributionOperationBatchItemStatus;
  skip_reason: string | null;
  error_code: string | null;
  error_message: string | null;
  payload: JsonObject;
  result: JsonObject;
  operation_audit_event_id: string | null;
  task_id: string | null;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Campaign {
  currency: CurrencyFoundationTables["campaigns"]["Row"]["currency"];
  id: string;
  tenant_id: string;
  title: string;
  story: string | null;
  channel: string;
  status: string;
  audience_filter: JsonObject;
  metadata: JsonObject;
  goal_amount: MoneyCents;
  current_amount: MoneyCents;
  share_url: string | null;
  slug: string | null;
  creator_donor_id: string;
  missionary_id: string;
  start_date: string | null;
  end_date: string | null;
  scheduled_for: string | null;
  sent_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotificationQueueItem {
  id: string;
  tenant_id: string;
  campaign_id: string | null;
  donor_id: string | null;
  recipient_donor_id: string;
  profile_id: string | null;
  notification_type: string;
  channel: string;
  template_key: string | null;
  payload: JsonObject;
  dedupe_key: string | null;
  status: string;
  attempts: number;
  scheduled_for: string;
  available_at: string;
  processed_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface DonorActivity {
  id: string;
  donor_id: string | null;
  type: string;
  title: string;
  description: string | null;
  date: string | null;
  amount: MoneyCents | null;
  status: string | null;
  gift_type: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface DonorPledge {
  id: string;
  tenant_id: string | null;
  donor_id: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  amount: MoneyCents;
  currency: string;
  frequency: string | null;
  status: string | null;
  start_date: string | null;
  end_date: string | null;
  next_payment_date: string | null;
  stripe_subscription_id: string | null;
  billing_day_of_month: number | null;
  billing_timezone: string | null;
  stripe_payment_method_id: string | null;
  retry_count: number;
  last_charge_at: string | null;
  last_charge_attempt: string | null;
  failed_charge_count: number;
  pause_reason: string | null;
  paused_at: string | null;
  next_charge_at: string | null;
  total_paid: MoneyCents;
  total_expected: MoneyCents;
  payments_completed: number | null;
  payments_remaining: number | null;
  payment_method: string | null;
  created_at: string;
  updated_at: string;
}

export interface PledgeChargeAttempt {
  id: string;
  tenant_id: string;
  pledge_id: string;
  donor_id: string | null;
  donation_id: string | null;
  attempt_number: number;
  status: string;
  amount: MoneyCents;
  currency: string;
  scheduled_for_date: string;
  stripe_payment_intent_id: string | null;
  gateway_response: JsonObject;
  error_code: string | null;
  error_message: string | null;
  attempted_at: string;
  created_at: string;
  updated_at: string;
}

export interface MediaItem {
  url: string;
  type: "image" | "video";
  width?: number;
  height?: number;
}

export interface Post {
  id: string;
  tenant_id: string;
  ministry_assignment_id: string | null;
  content: string;
  media: MediaItem[];
  like_count: number;
  prayer_count: number;
  fires_count: number;
  comment_count: number;
  created_at: string;
  updated_at: string;
}

export interface PostComment {
  id: string;
  post_id: string;
  user_id: string;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface PostWithAuthor extends Post {
  author: {
    id: string;
    avatar_url: string | null;
  } | null;
  post_author_public_name: string | null;
  user_liked?: boolean;
  user_prayed?: boolean;
}
