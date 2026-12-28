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

const cursorToken = z.base64url().min(1).max(2048);

const cursorValues = {
  name: partyTextSchema,
  hasLogin: z.boolean(),
  isWorker: z.boolean(),
  kind: partyKindSchema,
  lifecycleStatus: partyLifecycleSchema,
  createdAt: partyInstantSchema,
  lastTouchAt: partyInstantSchema,
};

export const partyCursorSchema = z
  .strictObject({
    direction: partySortSchema.shape.dir,
    id: z.guid(),
    field: partySortSchema.shape.field,
    scope: partyScopeSchema,
    value: z.union([z.string(), z.boolean()]).nullable(),
  })
  .refine(
    (cursor) => cursorValues[cursor.field].safeParse(cursor.value).success,
  );

export function readPartyCursor(
  after: string | null,
  scope: PartyScope,
  sort: PartySort,
) {
  if (!after || !cursorToken.safeParse(after).success) {
    return null;
  }

  try {
    const binary = atob(after.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);

    const cursor = partyCursorSchema.parse(
      JSON.parse(new TextDecoder().decode(bytes)),
    );

    return cursor.scope === scope &&
      cursor.field === sort.field &&
      cursor.direction === sort.dir
      ? cursor
      : null;
  } catch {
    return null;
  }
}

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

const text = z.string().nullable();

export const partyPageSchema = z.strictObject({
  rows: z.array(
    z.strictObject({
      id: z.string(),
      donorId: text,
      displayName: partyTextSchema,
      kind: partyKindSchema,
      orgType: partyOrgTypeSchema.nullable(),
      lifecycleStatus: partyLifecycleSchema,
      tags: z.array(z.string()).nullable(),
      email: text,
      phone: text,
      location: text,
      hasLogin: z.boolean(),
      isWorker: z.boolean(),
      workerId: text,
      householdPartyId: text,
      householdName: text,
      memberCount: z.number().int().nonnegative().nullable(),
      contactCount: z.number().int().nonnegative().nullable(),
      lastTouchAt: z.string(),
      createdAt: z.string(),
      nextTaskSummary: z.null(),
    }),
  ),
  hasMore: z.boolean(),
  nextCursor: text,
  limit: z.number().int().positive(),
});

export type PartyListResponse = z.infer<typeof partyPageSchema>;

export type PartyListRow = PartyListResponse["rows"][number];

export const partyViewTableSchema = z.enum([
  "crm.records",
  "crm.people",
  "crm.churches",
  "crm.organizations",
  "crm.households",
]);

export type PartyViewTableId = z.infer<typeof partyViewTableSchema>;

const partyViewHeader = z.object({
  id: z.guid(),
  name: z.string(),
  updatedAt: z.iso.datetime({ offset: true }),
  isSystem: z.boolean(),
  systemKey: z.string().nullable(),
  position: z.int().nullable(),
});

export const partyViewSchema = z.union([
  partyViewHeader.extend({
    definition: partyDefinitionSchema.refine(
      (definition) => definition.viewType === "table",
    ),
    visibility: z.literal("private"),
    viewType: z.literal("table"),
  }),
  partyViewHeader.extend({
    definition: z.null(),
    code: z.literal("view_unusable"),
    error: z.string(),
  }),
]);

export type PartyView = z.infer<typeof partyViewSchema>;

export const partyViewsResponseSchema = z.object({
  tableId: partyViewTableSchema,
  views: z.array(partyViewSchema),
  defaultViewId: z.guid(),
  userDefaultViewId: z.guid().nullable(),
  tenantDefaultViewId: z.guid().nullable(),
  canManageTenantDefaults: z.boolean(),
});

export type PartyViewsResponse = z.infer<typeof partyViewsResponseSchema>;
