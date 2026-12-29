import { z } from "zod";

export const partyScopeSchema = z.enum([
  "all",
  "people",
  "churches",
  "organizations",
  "households",
]);

export const partyKindSchema = z
  .enum(["person", "org", "household"])
  .nullable();

export const partyOrgTypeSchema = z.enum([
  "church",
  "school",
  "foundation",
  "business",
  "daf_sponsor",
  "partner",
  "agency",
]);

export const partyLifecycleSchema = z.enum([
  "active",
  "inactive",
  "archived",
  "deceased",
  "merged",
]);

const sortableColumns = [
  "name",
  "kind",
  "lifecycleStatus",
  "lastTouchAt",
  "createdAt",
] as const;

export const partySortSchema = z.strictObject({
  field: z.enum([...sortableColumns, "hasLogin", "isWorker"]),
  dir: z.enum(["asc", "desc"]),
});

export const partyTextSchema = z
  .string()
  .min(1)
  .refine((value) => !value.includes("\0") && !/\p{Surrogate}/u.test(value));

export const partyInstantSchema = z.iso
  .datetime({ offset: true })
  .max(64)
  .refine(
    (value) =>
      !value.startsWith("0000-") &&
      !/[+-](?:1[6-9]|2[0-3]):[0-5]\d$/u.test(value),
  );

const inclusion = z.enum(["in", "notIn"]);

function uniqueValues(values: readonly unknown[]) {
  return new Set(values).size === values.length;
}

function choices<T extends z.ZodType>(schema: T) {
  return z.array(schema).min(1).max(50).refine(uniqueValues);
}

const predicate = z.discriminatedUnion("field", [
  z.strictObject({
    field: z.literal("kind"),
    op: inclusion,
    value: choices(partyKindSchema),
  }),
  z.strictObject({
    field: z.literal("orgType"),
    op: inclusion,
    value: choices(partyOrgTypeSchema.nullable()),
  }),
  z.strictObject({
    field: z.literal("lifecycleStatus"),
    op: inclusion,
    value: choices(partyLifecycleSchema),
  }),
  z.strictObject({
    field: z.literal("tags"),
    op: z.enum(["any", "none"]),
    value: choices(partyTextSchema),
  }),
  z.strictObject({
    field: z.enum(["portal", "worker"]),
    op: z.literal("is"),
    value: z.boolean(),
  }),
  z.strictObject({
    field: z.enum(["createdAt", "lastTouchAt"]),
    op: z.enum(["after", "before"]),
    value: partyInstantSchema,
  }),
]);

export type PartyScope = z.infer<typeof partyScopeSchema>;

export type PartySort = z.infer<typeof partySortSchema>;

export type PartyPredicate = z.infer<typeof predicate>;

export type PartyFilter = PartyPredicate | PartyFilters;

export type PartyFilters = { and: PartyFilter[] } | { or: PartyFilter[] };

const maxPredicates = 50;

function group(level: number): z.ZodType<PartyFilters> {
  const entry =
    level === 3 ? predicate : z.union([predicate, group(level + 1)]);

  const entries = z.array(entry).max(maxPredicates);

  return z.union([
    z.strictObject({ and: level === 1 ? entries : entries.min(1) }),
    z.strictObject({ or: entries.min(1) }),
  ]);
}

function countPredicates(filter: PartyFilter): number {
  if ("field" in filter) {
    return 1;
  }

  const children = "and" in filter ? filter.and : filter.or;

  return children.reduce((count, child) => count + countPredicates(child), 0);
}

export const partyFiltersSchema = group(1).refine(
  (filters) => countPredicates(filters) <= maxPredicates,
);

export const PARTY_FILTER_URL_LIMIT = 8000;

export function partyFilterFitsInUrl(filters: PartyFilters): boolean {
  const encoded = new URLSearchParams({ filter: JSON.stringify(filters) })
    .toString()
    .slice("filter=".length);

  return encoded.length <= PARTY_FILTER_URL_LIMIT;
}

const partyColumnSchema = z.enum([
  ...sortableColumns,
  "orgType",
  "tags",
  "email",
  "phone",
  "location",
  "portal",
  "worker",
  "household",
  "memberCount",
  "contactCount",
  "nextTaskSummary",
]);

export const partyDefinitionSchema = z.strictObject({
  version: z.literal(1),
  filters: partyFiltersSchema,
  sort: z.tuple([partySortSchema]),
  columns: z.array(partyColumnSchema).min(1).refine(uniqueValues),
  keepVisible: z.array(partyColumnSchema).refine(uniqueValues).optional(),
  viewType: z.enum(["table", "board"]),
});

export type PartyDefinition = z.infer<typeof partyDefinitionSchema>;

export const partyFacetsSchema = z.strictObject({
  kinds: z.array(partyKindSchema),
  orgTypes: z.array(partyOrgTypeSchema.nullable()),
  lifecycleStatuses: z.array(partyLifecycleSchema),
  tags: z.array(z.string()).max(500),
});

export type PartyFacets = z.infer<typeof partyFacetsSchema>;

export interface PartyListRow {
  id: string;
  donorId: string | null;
  displayName: string;
  kind: z.infer<typeof partyKindSchema>;
  orgType: z.infer<typeof partyOrgTypeSchema> | null;
  lifecycleStatus: z.infer<typeof partyLifecycleSchema>;
  tags: string[] | null;
  email: string | null;
  phone: string | null;
  location: string | null;
  hasLogin: boolean;
  isWorker: boolean;
  workerId: string | null;
  householdPartyId: string | null;
  householdName: string | null;
  memberCount: number | null;
  contactCount: number | null;
  lastTouchAt: string;
  createdAt: string;
  nextTaskSummary: null;
}

export interface PartyListResponse {
  rows: PartyListRow[];
  hasMore: boolean;
  nextCursor: string | null;
  limit: number;
}

export const partyViewTableSchema = z.enum([
  "crm.records",
  "crm.people",
  "crm.churches",
  "crm.organizations",
  "crm.households",
]);

export type PartyViewTableId = z.infer<typeof partyViewTableSchema>;

export type PartyView = {
  id: string;
  name: string;
  updatedAt: string;
  isSystem: boolean;
  systemKey: string | null;
  position: number | null;
} & (
  | { definition: PartyDefinition; visibility: "private"; viewType: "table" }
  | { definition: null; code: "view_unusable"; error: string }
);

export interface PartyViewsResponse {
  tableId: PartyViewTableId;
  views: PartyView[];
  defaultViewId: string;
  canManageTenantDefaults: boolean;
}
