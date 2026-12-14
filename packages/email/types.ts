/**
 * Row, request and configuration types for the tenant-scoped Resend email
 * integration: settings, sender profiles, templates, campaigns, the send log,
 * events, suppressions, deliverability, analytics, preferences and webhooks.
 */

import type { EmailBuilderKind } from "./email-builder-types";

export type EmailJsonPrimitive = string | number | boolean | null;

export type EmailJsonValue =
  | EmailJsonPrimitive
  | EmailJsonObject
  | EmailJsonValue[];

export interface EmailJsonObject {
  [key: string]: EmailJsonValue | undefined;
}

export type EmailMessageType = "transactional" | "marketing";

export type EmailTemplateCategory = "transactional" | "campaign" | "system";

export type CampaignStatus =
  | "draft"
  | "scheduled"
  | "sending"
  | "paused"
  | "sent"
  | "partially_sent"
  | "cancelled";

export type CampaignAudienceType = "all" | "segment" | "list" | "manual";

export type EmailSendStatus = "pending" | "sent" | "failed" | "bounced";

export type SuppressionType = "unsubscribe" | "bounce" | "spam" | "manual";

export type SuppressionSource = "resend" | "user" | "admin" | "import";

export type BounceType = "hard" | "soft" | "blocked";

export type DMARCPolicy = "none" | "quarantine" | "reject";

export type DeliverabilityCheckStatus =
  | "passed"
  | "warning"
  | "failed"
  | "pending";

// Resend event types from webhook
export type ResendEventType =
  | "email.sent"
  | "email.delivered"
  | "email.delivery_delayed"
  | "email.bounced"
  | "email.complained"
  | "email.opened"
  | "email.clicked"
  | "email.suppressed"
  | "email.received";

export interface TenantEmailSettings {
  id: string;
  tenant_id: string;

  is_connected: boolean;
  connection_verified_at: string | null;
  last_error: string | null;

  // Sender defaults (not encrypted)
  default_from_email: string;
  default_from_name: string;
  reply_to_email: string | null;

  // API key hint (last 4 chars for display)
  resend_api_key_hint: string | null;

  domain_authenticated: boolean;
  dkim_verified: boolean;
  spf_verified: boolean;
  dmarc_policy: DMARCPolicy | null;
  deliverability_score: number | null;

  webhook_url: string | null;
  validation_snapshot: ResendValidationSnapshot | null;

  daily_send_limit: number;
  sends_today: number;
  limit_reset_at: string | null;

  created_at: string;
  updated_at: string;
  created_by: string | null;
}

export interface TenantEmailSettingsInsert {
  tenant_id: string;
  default_from_email: string;
  default_from_name: string;
  reply_to_email?: string | null;
}

export interface TenantEmailSettingsUpdate {
  default_from_email?: string;
  default_from_name?: string;
  reply_to_email?: string | null;
  is_connected?: boolean;
  connection_verified_at?: string | null;
  last_error?: string | null;
  domain_authenticated?: boolean;
  dkim_verified?: boolean;
  spf_verified?: boolean;
  dmarc_policy?: DMARCPolicy | null;
  deliverability_score?: number | null;
  webhook_url?: string | null;
  validation_snapshot?: ResendValidationSnapshot | null;
  daily_send_limit?: number;
  sends_today?: number;
  limit_reset_at?: string | null;
}

export interface EmailSenderProfile {
  id: string;
  tenant_id: string;
  name: string;
  from_email: string;
  from_name: string;
  reply_to_email: string | null;
  is_default: boolean;
  is_verified: boolean;
  created_at: string;
  updated_at: string;
}

export interface EmailSenderProfileInsert {
  tenant_id: string;
  name: string;
  from_email: string;
  from_name: string;
  reply_to_email?: string | null;
  is_default?: boolean;
}

export interface EmailSenderProfileUpdate {
  name?: string;
  from_name?: string;
  reply_to_email?: string | null;
  is_default?: boolean;
  is_verified?: boolean;
}

export interface EmailTemplate {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  category: EmailTemplateCategory;

  // Provider-neutral builder document (source of truth).
  builder: EmailBuilderKind;
  builder_version: string | null;
  design_json: EmailJsonObject;
  editor_metadata: EmailJsonObject;
  legacy_unlayer_project_id: number | null;

  // Exported content cache used for sending and previews.
  html_content: string | null;
  html_exported_at: string | null;
  text_content: string | null;
  text_exported_at: string | null;

  default_subject: string | null;
  default_preheader: string | null;

  is_active: boolean;
  is_system: boolean;

  version: number;

  created_at: string;
  updated_at: string;
  created_by: string | null;
}

export interface EmailTemplateInsert {
  tenant_id: string;
  name: string;
  description?: string | null;
  category?: EmailTemplateCategory;
  builder: EmailBuilderKind;
  builder_version?: string | null;
  design_json: EmailJsonObject;
  editor_metadata?: EmailJsonObject;
  legacy_unlayer_project_id?: number | null;
  html_content?: string | null;
  default_subject?: string | null;
  default_preheader?: string | null;
  text_content?: string | null;
  text_exported_at?: string | null;
  is_active?: boolean;
  is_system?: boolean;
  created_by?: string | null;
}

export interface EmailTemplateUpdate {
  name?: string;
  description?: string | null;
  category?: EmailTemplateCategory;
  builder?: EmailBuilderKind;
  builder_version?: string | null;
  design_json?: EmailJsonObject;
  editor_metadata?: EmailJsonObject;
  legacy_unlayer_project_id?: number | null;
  html_content?: string | null;
  html_exported_at?: string | null;
  text_content?: string | null;
  text_exported_at?: string | null;
  default_subject?: string | null;
  default_preheader?: string | null;
  is_active?: boolean;
  version?: number;
}

export interface EmailCampaign {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;

  template_id: string | null;
  subject: string;
  preheader_text: string | null;

  sender_profile_id: string | null;

  audience_type: CampaignAudienceType;
  audience_query: EmailJsonObject | null;
  recipient_count: number | null;

  status: CampaignStatus;
  scheduled_at: string | null;
  timezone: string;

  started_at: string | null;
  completed_at: string | null;
  sent_count: number;
  failed_count: number;

  track_opens: boolean;
  track_clicks: boolean;

  suppression_group_id: string | null;

  created_at: string;
  updated_at: string;
  created_by: string | null;
  version: number;
}

export interface EmailCampaignInsert {
  tenant_id: string;
  name: string;
  subject: string;
  description?: string | null;
  template_id?: string | null;
  preheader_text?: string | null;
  sender_profile_id?: string | null;
  audience_type: CampaignAudienceType;
  audience_query?: EmailJsonObject | null;
  recipient_count?: number | null;
  scheduled_at?: string | null;
  timezone?: string;
  track_opens?: boolean;
  track_clicks?: boolean;
  suppression_group_id?: string | null;
  created_by?: string | null;
}

export interface EmailCampaignUpdate {
  name?: string;
  description?: string | null;
  template_id?: string | null;
  subject?: string;
  preheader_text?: string | null;
  sender_profile_id?: string | null;
  audience_type?: CampaignAudienceType;
  audience_query?: EmailJsonObject | null;
  recipient_count?: number | null;
  status?: CampaignStatus;
  scheduled_at?: string | null;
  timezone?: string;
  started_at?: string | null;
  completed_at?: string | null;
  sent_count?: number;
  failed_count?: number;
  track_opens?: boolean;
  track_clicks?: boolean;
  suppression_group_id?: string | null;
  version?: number;
}

export interface EmailCampaignWithRelations extends EmailCampaign {
  template?: EmailTemplate | null;
  sender_profile?: EmailSenderProfile | null;
  suppression_group?: EmailSuppressionGroup | null;
}

export interface EmailCampaignRecipient {
  id: string;
  campaign_id: string;
  tenant_id: string;
  recipient_email: string;
  recipient_name: string | null;
  personalization_data: EmailJsonObject | null;
  status: EmailSendStatus;
  resend_message_id: string | null;
  sent_at: string | null;
  error_message: string | null;
  batch_number: number | null;
}

export interface EmailCampaignRecipientInsert {
  campaign_id: string;
  tenant_id: string;
  recipient_email: string;
  recipient_name?: string | null;
  personalization_data?: EmailJsonObject | null;
  batch_number?: number | null;
}

export interface EmailCampaignRecipientUpdate {
  status?: EmailSendStatus;
  resend_message_id?: string | null;
  sent_at?: string | null;
  error_message?: string | null;
}

export interface EmailSendLog {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  correlation_id: string;
  status: EmailSendStatus;
  resend_message_id: string | null;
  recipient_count: number;
  message_type: EmailMessageType;
  template_id: string | null;
  campaign_id: string | null;
  requested_at: string;
  sent_at: string | null;
  error_code: string | null;
  error_message: string | null;
  retry_count: number;
}

export interface EmailSendLogInsert {
  tenant_id: string;
  idempotency_key: string;
  correlation_id: string;
  status: EmailSendStatus;
  recipient_count: number;
  message_type: EmailMessageType;
  requested_at: string;
  template_id?: string | null;
  campaign_id?: string | null;
  resend_message_id?: string | null;
  error_code?: string | null;
  error_message?: string | null;
}

export interface EmailEvent {
  id: string;
  tenant_id: string;
  resend_message_id: string;
  event_type: ResendEventType;
  recipient_email: string;
  timestamp: string;
  bounce_type: BounceType | null;
  bounce_reason: string | null;
  click_url: string | null;
  user_agent: string | null;
  ip_address: string | null;
  campaign_id: string | null;
  raw_event: EmailJsonObject | null;
  created_at: string;
}

export interface EmailEventInsert {
  tenant_id: string;
  resend_message_id: string;
  event_type: ResendEventType;
  recipient_email: string;
  timestamp: string;
  bounce_type?: BounceType | null;
  bounce_reason?: string | null;
  click_url?: string | null;
  user_agent?: string | null;
  ip_address?: string | null;
  campaign_id?: string | null;
  raw_event?: EmailJsonObject | null;
}

export interface EmailSuppressionGroup {
  id: string;
  tenant_id: string;
  name: string;
  description: string | null;
  is_default: boolean;
  created_at: string;
}

export interface EmailSuppressionGroupInsert {
  tenant_id: string;
  name: string;
  description?: string | null;
  is_default?: boolean;
}

export interface EmailSuppression {
  id: string;
  tenant_id: string;
  email: string;
  suppression_type: SuppressionType;
  group_id: string | null;
  reason: string | null;
  source: SuppressionSource | null;
  created_at: string;
}

export interface EmailSuppressionInsert {
  tenant_id: string;
  email: string;
  suppression_type: SuppressionType;
  group_id?: string | null;
  reason?: string | null;
  source?: SuppressionSource | null;
}

export interface ConnectResendRequest {
  apiKey: string;
  defaultFromEmail: string;
  defaultFromName: string;
  replyToEmail?: string;
}

export interface ResendAccountInfo {
  type: "free" | "essentials" | "pro" | "premier";
  monthlyLimit: number;
  usedThisMonth: number;
}

export interface SenderIdentity {
  id: number;
  nickname: string;
  from_email: string;
  from_name: string;
  reply_to_email: string | null;
  verified: boolean;
}

export interface DomainAuthentication {
  id: number;
  domain: string;
  subdomain: string | null;
  valid: boolean;
  status?: string;
  region?: string | null;
  createdAt?: string;
  records?: {
    type?: string;
    name: string;
    value: string;
    status?: string;
    ttl?: string;
    record?: string;
    priority?: number;
  }[];
}

export interface DeliverabilityWarning {
  code: string;
  message: string;
  severity: "info" | "warning" | "error";
  helpUrl?: string;
}

export interface ResendValidationSnapshot {
  senderIdentities: SenderIdentity[];
  domainAuthentication: DomainAuthentication[];
  warnings: DeliverabilityWarning[];
  deliverabilityScore: number;
  validatedAt: string;
  domainAuthenticated: boolean;
  dkimVerified: boolean;
  spfVerified: boolean;
}

export type ResendInboundProof =
  | { status: "unproved"; domain: string | null }
  | { status: "proved"; domain: string; provedAt: string | null };

export interface ConnectResendResponse {
  inboundProof?: ResendInboundProof;
  success: boolean;
  sendReady: boolean;
  connectionId?: string;
  apiKeyHint?: string | null;
  validatedAt?: string;
  account?: ResendAccountInfo;
  senderIdentities?: SenderIdentity[];
  domainAuthentication?: DomainAuthentication[];
  deliverabilityScore?: number;
  warnings?: DeliverabilityWarning[];
  persisted?: boolean;
  error?: string;
}

export interface ResendConnectionStateResponse {
  inboundProof?: ResendInboundProof;
  success: boolean;
  connected: boolean;
  sendReady: boolean;
  apiKeyHint?: string | null;
  validatedAt?: string;
  defaultFromEmail?: string | null;
  defaultFromName?: string | null;
  replyToEmail?: string | null;
  senderIdentities?: SenderIdentity[];
  domainAuthentication?: DomainAuthentication[];
  deliverabilityScore?: number;
  warnings?: DeliverabilityWarning[];
  persisted?: boolean;
  error?: string;
}

export interface TestSendEmailResponse {
  success: boolean;
  messageId?: string;
  correlationId?: string;
  code?: string;
  error?: string;
  auditLogged?: boolean;
  warning?: string;
}

export interface EmailRecipient {
  email: string;
  name?: string;
  mergeTags?: Record<string, string>;
  metadata?: EmailJsonObject;
}

export interface EmailSendRequest {
  tenantId: string;
  messageType: EmailMessageType;

  // Content (one of these required)
  templateId?: string;
  designJson?: EmailJsonObject;
  html?: string;

  subject: string;
  preheaderText?: string;

  recipients: EmailRecipient[];

  globalMergeTags?: Record<string, string>;

  campaignId?: string;
  correlationId: string;
  idempotencyKey: string;

  sendAt?: string; // ISO date string
  trackOpens?: boolean;
  trackClicks?: boolean;
  bypassListManagement?: boolean;
}

export interface EmailError {
  email?: string;
  code: string;
  message: string;
}

export interface EmailSendResult {
  success: boolean;
  messageId?: string;
  correlationId: string;
  recipientCount: number;
  retryCount?: number;
  unansweredAttempts?: number;
  errors?: EmailError[];
  rateLimited?: boolean;
  retryAfter?: number;
  providerStatus?: number;
  providerErrorName?: string;
  refusedLocally?: boolean;
}

export interface DeliverabilityCheck {
  id: string;
  name: string;
  status: DeliverabilityCheckStatus;
  required: boolean;
  message: string;
  helpUrl: string;
  lastChecked: string | null;
}

export interface DeliverabilityStatus {
  score: number; // 0-100
  checks: DeliverabilityCheck[];
  passedCount: number;
  warningCount: number;
  failedCount: number;
  pendingCount: number;
  lastChecked: string | null;
}

export interface CampaignOverviewStats {
  sent: number;
  delivered: number;
  deliveryRate: number;
  bounced: number;
  bounceRate: number;
}

export interface CampaignEngagementStats {
  opened: number;
  openRate: number;
  uniqueOpens: number;
  clicked: number;
  clickRate: number;
  uniqueClicks: number;
  clickToOpenRate: number;
}

export interface CampaignIssueStats {
  unsubscribed: number;
  spamReports: number;
  softBounces: number;
  hardBounces: number;
}

export interface CampaignTimelinePoint {
  hour: string;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
}

export interface CampaignAnalytics {
  overview: CampaignOverviewStats;
  engagement: CampaignEngagementStats;
  issues: CampaignIssueStats;
  timeline: CampaignTimelinePoint[];
}

export interface TenantEmailAnalytics {
  period: {
    start: string;
    end: string;
  };
  totals: {
    sent: number;
    delivered: number;
    opened: number;
    clicked: number;
    bounced: number;
    unsubscribed: number;
    spamReports: number;
  };
  rates: {
    deliveryRate: number;
    openRate: number;
    clickRate: number;
    bounceRate: number;
    unsubscribeRate: number;
  };
  recentCampaigns: {
    id: string;
    name: string;
    sentAt: string;
    recipientCount: number;
    deliveryRate: number;
    openRate: number;
    clickRate: number;
  }[];
}

export type MergeTagType = "string" | "currency" | "date" | "url" | "number";

export interface MergeTagDefinition {
  type: MergeTagType;
  required: boolean;
  sample: string;
  auto?: boolean; // Auto-generated (e.g., unsubscribe_link)
  description?: string;
}

export interface MergeTagError {
  tag: string;
  message: string;
  position?: { line: number; column: number };
}

export interface MergeTagWarning {
  tag: string;
  message: string;
}

export interface MergeTagValidation {
  valid: boolean;
  errors: MergeTagError[];
  warnings: MergeTagWarning[];
  usedTags: string[];
  missingRequiredTags: string[];
}

export interface EmailPreferencesData {
  email: string;
  tenantName: string;
  tenantLogo?: string;
  subscriptions: {
    groupId: string;
    groupName: string;
    description: string | null;
    isSubscribed: boolean;
  }[];
  globalUnsubscribed: boolean;
}

export interface UpdatePreferencesRequest {
  subscriptions: {
    groupId: string;
    isSubscribed: boolean;
  }[];
  globalUnsubscribe?: boolean;
}

export interface ResendWebhookEnvelope<TData = EmailJsonObject> {
  type: string;
  created_at: string;
  data: TData;
}

export interface ResendWebhookHeaders {
  "svix-id": string | null;
  "svix-timestamp": string | null;
  "svix-signature": string | null;
}

export interface ResendOutboundEventData {
  email_id?: string;
  from?: string;
  to?: string[];
  subject?: string;
  created_at?: string;
  [key: string]: EmailJsonValue | undefined;
}

export interface ResendInboundEventData {
  email_id: string;
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  attachments?: {
    id: string;
    filename: string;
    content_type: string;
  }[];
  [key: string]: EmailJsonValue | undefined;
}

export interface ResendReceivedEmail {
  id?: string;
  from?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  html?: string | null;
  text?: string | null;
  headers?: Record<string, string> | { name: string; value: string }[];
  created_at?: string;
  [key: string]: EmailJsonValue | undefined;
}

export interface ResendReceivedAttachment {
  id: string;
  filename: string;
  content_type?: string;
  download_url: string;
  expires_at?: string;
  [key: string]: EmailJsonValue | undefined;
}

export interface RateLimitConfig {
  maxRequestsPerMinute: number;
  maxRecipientsPerRequest: number;
  maxDailyEmails: number;
  burstSize: number;
}

export interface RetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
  retryableStatuses: number[];
  retryableErrors: string[];
}

export interface BatchConfig {
  recipientsPerBatch: number;
  delayBetweenBatchesMs: number;
  maxConcurrentBatches: number;
  pauseOnErrorThreshold: number;
}

export interface AlertConfig {
  bounceRateThreshold: number;
  spamReportThreshold: number;
  alertRecipients: string[];
  pauseCampaignOnThreshold: boolean;
}

export interface EmailServiceConfig {
  rateLimit: RateLimitConfig;
  retry: RetryConfig;
  batch: BatchConfig;
  alerts: AlertConfig;
}

export const TRANSACTIONAL_EMAIL_TYPES = [
  "donation_receipt",
  "password_reset",
  "account_verification",
  "payment_failed",
  "scheduled_gift_reminder",
  "support_ticket_update",
] as const;

export type TransactionalEmailType = (typeof TRANSACTIONAL_EMAIL_TYPES)[number];

export const DEFAULT_RATE_LIMIT_CONFIG: RateLimitConfig = {
  maxRequestsPerMinute: 300,
  maxRecipientsPerRequest: 50,
  maxDailyEmails: 10_000,
  burstSize: 25,
};

export const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30_000,
  jitterRatio: 0.2,
  retryableStatuses: [429, 500, 502, 503, 504],
  retryableErrors: ["ETIMEDOUT", "ECONNRESET", "ENOTFOUND"],
};

export const DEFAULT_BATCH_CONFIG: BatchConfig = {
  recipientsPerBatch: 100,
  delayBetweenBatchesMs: 1000,
  maxConcurrentBatches: 1,
  pauseOnErrorThreshold: 0.1,
};

export const DEFAULT_ALERT_CONFIG: AlertConfig = {
  bounceRateThreshold: 0.05,
  spamReportThreshold: 0.001,
  alertRecipients: [],
  pauseCampaignOnThreshold: true,
};
