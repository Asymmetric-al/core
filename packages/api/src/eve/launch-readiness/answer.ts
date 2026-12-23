import { z } from "zod";

import {
  eveLaunchManifestDocumentSchema,
  eveLaunchTargetSchema,
} from "./schema";
import { eveGovernanceSnapshotSchema } from "../governance/answer";

const review = z.object({
  createdAt: z.string(),
  decision: z.enum(["approved", "rejected"]),
  manifestId: z.string(),
  reviewerProfileId: z.string(),
  reviewerRole: z.enum(["release", "security"]),
  summary: z.string(),
});

const manifest = z.object({
  auditId: z.string(),
  contentHash: z.string(),
  createdAt: z.string(),
  createdByProfileId: z.string(),
  document: eveLaunchManifestDocumentSchema,
  evaluation: z.object({
    blockers: z.array(z.string()),
    evaluatedAt: z.string(),
    evidenceCount: z.number(),
    ready: z.boolean(),
  }),
  id: z.string(),
  reviews: z.array(review),
  status: z.enum([
    "not_ready",
    "evidence_passed",
    "ready",
    "active",
    "completed",
    "rolled_back",
    "expired",
  ]),
  tenantId: z.string(),
});

const launch = z.object({
  activatedAt: z.string(),
  activatedByProfileId: z.string(),
  canaryDeadline: z.string(),
  canaryResults: z.record(z.string(), z.boolean()).nullish(),
  closedAt: z.string().optional(),
  id: z.string(),
  manifestId: z.string(),
  status: z.enum(["active", "completed", "rolled_back"]),
});

export const eveLaunchReadinessAnswerSchema = z.object({
  canActivate: z.boolean(),
  canReview: z.boolean(),
  hasOlderManifests: z.boolean().optional(),
  latestLaunch: launch.optional(),
  manifests: z.array(manifest),
  runtimeTarget: eveLaunchTargetSchema.optional(),
  governance: eveGovernanceSnapshotSchema.nullable(),
  requestId: z.string(),
});

export type EveLaunchReadinessAnswer = z.infer<
  typeof eveLaunchReadinessAnswerSchema
>;
