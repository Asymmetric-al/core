import { z } from "zod";

export const ORGANIZATION_SEARCH_MAX = 200;

export const organizationStatusSchema = z.enum([
  "active",
  "suspended",
  "closed",
]);

export type OrganizationStatus = z.infer<typeof organizationStatusSchema>;

export const statusReasonSchema = z
  .string()
  .trim()
  .min(1, "Enter a reason.")
  .max(500, "Use 500 characters or fewer.");

export const organizationStatusAnswerSchema = z.object({
  tenantId: z.guid(),
  previousStatus: organizationStatusSchema,
  status: organizationStatusSchema,
  changed: z.boolean(),
  updatedAt: z.string().min(1),
});

export type OrganizationStatusAnswer = z.infer<
  typeof organizationStatusAnswerSchema
>;

export const organizationStatusRefusalSchema = z.object({
  error: z.string(),
  code: z.enum([
    "UNAUTHENTICATED",
    "FORBIDDEN",
    "NOT_FOUND",
    "INVALID_INPUT",
    "TENANT_HAS_ACTIVE_OBLIGATIONS",
    "TENANT_CLOSED_IS_TERMINAL",
    "CONFLICT",
  ]),
  requestId: z.string(),
});

const organizationStatusChangeSchema = z.object({
  id: z.guid(),
  from: organizationStatusSchema,
  to: organizationStatusSchema,
  reason: z.string(),
  changedBy: z.guid().nullable(),
  changedAt: z.iso.datetime({ offset: true }),
});

export type OrganizationStatusChange = z.infer<
  typeof organizationStatusChangeSchema
>;

const operatorOrganizationSchema = z.object({
  id: z.guid(),
  name: z.string(),
  slug: z.string(),
  status: organizationStatusSchema,
  history: z.array(organizationStatusChangeSchema),
});

export type OperatorOrganization = z.infer<typeof operatorOrganizationSchema>;

export const operatorOrganizationsAnswerSchema = z.object({
  organizations: z.array(operatorOrganizationSchema),
  more: z.boolean(),
});
