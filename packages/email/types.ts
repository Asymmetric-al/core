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

export type SuppressionType = "unsubscribe" | "bounce" | "spam" | "manual";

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
