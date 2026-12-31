import { z } from "zod";
import {
  partyKindSchema,
  partyLifecycleSchema,
  partyOrgTypeSchema,
} from "./crm-parties";

export const DERIVED_RELATIONSHIP_KINDS = [
  "supports",
  "household_member",
  "org_contact",
] as const;

export const relationshipFilterLabels = {
  board_member: "Board membership",
  church_membership: "Church membership",
  org_contact: "Organization contact",
  family: "Family",
  household_member: "Household membership",
  reports_to: "Reporting line",
  sending_church: "Sending church",
  staff_assignment: "Staff assignment",
  volunteer: "Volunteer",
};

export const RELATIONSHIP_PROVENANCE = [
  "stored",
  "derived_supports",
  "derived_household",
  "derived_org_contact",
] as const;

const timestamp = z.iso.datetime({ offset: true }).nullable();

export const relationshipEdgeSchema = z
  .strictObject({
    tenant_id: z.guid(),
    edge_key: z.string().min(1),
    from_party_id: z.guid(),
    to_party_id: z.guid(),
    type_key: z.string(),
    type_label: z.string(),
    relationship_role: z.string().nullable(),
    started_at: timestamp,
    ended_at: timestamp,
    provenance: z.enum(RELATIONSHIP_PROVENANCE),
    policy_id: z.literal("supports_policy_v1").nullable(),
    inverse_label: z.string(),
    is_primary: z.boolean(),
    from_name: z.string(),
    from_kind: partyKindSchema,
    from_org_type: z.string().nullable(),
    to_name: z.string(),
    to_kind: partyKindSchema,
    to_org_type: z.string().nullable(),
  })
  .refine((row) => {
    if (row.provenance === "stored") {
      return (
        row.policy_id === null &&
        row.edge_key.startsWith("stored:") &&
        !DERIVED_RELATIONSHIP_KINDS.some((k) => k === row.type_key)
      );
    }

    if (row.provenance === "derived_supports") {
      return (
        row.type_key === "supports" &&
        row.policy_id === "supports_policy_v1" &&
        row.edge_key === `supports:${row.from_party_id}:${row.to_party_id}`
      );
    }

    if (row.policy_id !== null) {
      return false;
    }

    return row.provenance === "derived_household"
      ? row.type_key === "household_member" &&
          row.edge_key.startsWith("household:")
      : row.type_key === "org_contact" &&
          row.edge_key.startsWith("org_contact:");
  });

const provenance = {
  donor: "ledger",
  missionary: "record",
  board_member: "edge",
  volunteer: "edge",
  reference: "edge",
  staff: "membership",
  partner: "tag",
} as const;

export const partyRoleSchema = z
  .strictObject({
    tenant_id: z.guid(),
    party_id: z.guid(),
    role_key: z.enum([
      "donor",
      "missionary",
      "board_member",
      "volunteer",
      "reference",
      "staff",
      "partner",
    ]),
    since: timestamp,
    until: timestamp,
    provenance: z.enum(provenance),
  })
  .refine((row) => row.provenance === provenance[row.role_key]);

export const relationshipPageSchema = z.object({
  party: z
    .strictObject({
      id: z.guid(),
      kind: partyKindSchema,
      orgType: partyOrgTypeSchema.nullable(),
      displayName: z.string(),
      lifecycleStatus: partyLifecycleSchema,
      donorId: z.guid().nullable(),
      workerId: z.guid().nullable(),
      roles: z.array(partyRoleSchema),
    })
    .nullable(),
  donorLinks: z.record(z.guid(), z.guid()),
  workerLinks: z.record(z.guid(), z.guid()).optional(),
  rows: z.array(relationshipEdgeSchema),
  supportsIncluded: z.boolean(),
  nextCursor: z.string().nullable(),
});

export type RelationshipPage = z.infer<typeof relationshipPageSchema>;

export type RelationshipEdge = z.infer<typeof relationshipEdgeSchema>;
