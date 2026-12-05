import { z } from "zod";

const senderIdentity = z.object({
  id: z.number(),
  nickname: z.string(),
  from_email: z.string(),
  from_name: z.string(),
  reply_to_email: z.string().nullable(),
  verified: z.boolean(),
});

const domainAuthentication = z.object({
  id: z.number(),
  domain: z.string(),
  subdomain: z.string().nullable(),
  valid: z.boolean(),
  status: z.string().optional(),
  region: z.string().nullable().optional(),
  createdAt: z.string().optional(),
  records: z
    .array(
      z.object({
        type: z.string().optional(),
        name: z.string(),
        value: z.string(),
        status: z.string().optional(),
        ttl: z.string().optional(),
        record: z.string().optional(),
        priority: z.number().optional(),
      }),
    )
    .optional(),
});

const warning = z.object({
  code: z.string(),
  message: z.string(),
  severity: z.enum(["info", "warning", "error"]),
  helpUrl: z.string().optional(),
});

const validation = {
  apiKeyHint: z.string().nullable().optional(),
  validatedAt: z.string().optional(),
  senderIdentities: z.array(senderIdentity).optional(),
  domainAuthentication: z.array(domainAuthentication).optional(),
  deliverabilityScore: z.number().optional(),
  warnings: z.array(warning).optional(),
  persisted: z.boolean().optional(),
  error: z.string().optional(),
};

export const resendConnectAnswerSchema = z.object({
  success: z.boolean(),
  sendReady: z.boolean(),
  connectionId: z.string().optional(),
  account: z.unknown().optional(),
  ...validation,
});

export const resendConnectionStateAnswerSchema = z.object({
  success: z.boolean(),
  connected: z.boolean(),
  sendReady: z.boolean(),
  defaultFromEmail: z.string().nullable().optional(),
  defaultFromName: z.string().nullable().optional(),
  replyToEmail: z.string().nullable().optional(),
  ...validation,
});

export const resendTestSendAnswerSchema = z.object({
  success: z.boolean(),
  messageId: z.string().optional(),
  correlationId: z.string().optional(),
  code: z.string().optional(),
  error: z.string().optional(),
  auditLogged: z.boolean().optional(),
  warning: z.string().optional(),
  warnings: z.unknown().optional(),
});

export type ResendConnectAnswer = z.infer<typeof resendConnectAnswerSchema>;
export type ResendConnectionStateAnswer = z.infer<
  typeof resendConnectionStateAnswerSchema
>;
export type ResendTestSendAnswer = z.infer<typeof resendTestSendAnswerSchema>;
