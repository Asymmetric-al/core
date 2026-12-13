import { z } from "zod";

import type { ResendInboundProof } from "@asym/email/types";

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

const inboundProof = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unproved"), domain: z.string().nullable() }),
  z.object({
    status: z.literal("proved"),
    domain: z.string(),
    provedAt: z.string().nullable(),
  }),
]) satisfies z.ZodType<ResendInboundProof>;

const validation = {
  inboundProof: inboundProof.optional(),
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
  success: z.literal(true),
  sendReady: z.boolean(),
  connectionId: z.string().optional(),
  ...validation,
});

export const resendConnectRefusalSchema = z.object({
  success: z.literal(false),
  sendReady: z.literal(false),
  error: z.string(),
  warnings: z.array(warning).optional(),
});

export const resendConnectionStateAnswerSchema = z.object({
  success: z.literal(true),
  connected: z.boolean(),
  sendReady: z.boolean(),
  defaultFromEmail: z.string().nullable().optional(),
  defaultFromName: z.string().nullable().optional(),
  replyToEmail: z.string().nullable().optional(),
  ...validation,
});

export const resendDisconnectAnswerSchema = z.object({
  success: z.literal(true),
  connected: z.literal(false),
  sendReady: z.literal(false),
  persisted: z.boolean(),
});

export const resendTestSendAnswerSchema = z.object({
  success: z.literal(true),
  messageId: z.string().optional(),
  auditLogged: z.literal(true),
  warnings: z.unknown().optional(),
});

export const resendTestSendRefusalSchema = z.object({
  success: z.literal(false),
  error: z.string(),
  code: z.string().optional(),
  auditLogged: z.boolean().optional(),
});

export const RESEND_TEST_SEND_UNANSWERED = "provider_unanswered";

export type ResendConnectAnswer =
  | z.infer<typeof resendConnectAnswerSchema>
  | z.infer<typeof resendConnectRefusalSchema>;

export type ResendConnectionStateAnswer = z.infer<
  typeof resendConnectionStateAnswerSchema
>;

export type ResendDisconnectAnswer = z.infer<
  typeof resendDisconnectAnswerSchema
>;

export type ResendTestSendAnswer =
  | z.infer<typeof resendTestSendAnswerSchema>
  | z.infer<typeof resendTestSendRefusalSchema>;
