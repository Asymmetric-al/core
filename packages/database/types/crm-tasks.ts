import { z } from "zod";
import { partyInstantSchema, partyTextSchema } from "./crm-parties";

export const crmTaskScopeSchema = z.enum(["mine", "all"]);

export type CrmTaskScope = z.infer<typeof crmTaskScopeSchema>;

export const crmTaskUrgencySchema = z.enum(["critical", "high", "normal"]);

export type CrmTaskUrgency = z.infer<typeof crmTaskUrgencySchema>;

export const crmTaskStatusSchema = z.enum(["open", "in_progress"]);

export type CrmTaskStatus = z.infer<typeof crmTaskStatusSchema>;

const sortableColumns = [
  "urgency",
  "dueAt",
  "lastSeenAt",
  "firstSeenAt",
  "summary",
] as const;

export const crmTaskSortSchema = z.strictObject({
  field: z.enum(sortableColumns),
  dir: z.enum(["asc", "desc"]),
});

export type CrmTaskSort = z.infer<typeof crmTaskSortSchema>;

const cursorToken = z.base64url().min(1).max(2048);

function withinCodePoints(value: string, max: number) {
  let count = 0;

  for (const _point of value) {
    count += 1;

    if (count > max) {
      return false;
    }
  }

  return true;
}

const summaryCursorText = z
  .string()
  .refine(
    (value) =>
      !value.includes("\0") &&
      !/\p{Surrogate}/u.test(value) &&
      withinCodePoints(value, 200),
  );

const cursorValues = {
  urgency: z.int().min(0).max(2),
  dueAt: partyInstantSchema.nullable(),
  lastSeenAt: partyInstantSchema,
  firstSeenAt: partyInstantSchema,
  summary: summaryCursorText,
};

export const crmTaskCursorSchema = z
  .strictObject({
    direction: crmTaskSortSchema.shape.dir,
    id: z.guid(),
    field: crmTaskSortSchema.shape.field,
    scope: crmTaskScopeSchema,
    value: z.union([z.string(), z.number()]).nullable(),
  })
  .refine(
    (cursor) => cursorValues[cursor.field].safeParse(cursor.value).success,
  );

export type CrmTaskCursor = z.infer<typeof crmTaskCursorSchema>;

export function readCrmTaskCursor(
  after: string | null,
  scope: CrmTaskScope,
  sort: CrmTaskSort,
) {
  if (!after || !cursorToken.safeParse(after).success) {
    return null;
  }

  try {
    const binary = atob(after.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);

    const cursor = crmTaskCursorSchema.parse(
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

const predicateSchema = z.discriminatedUnion("field", [
  z.strictObject({
    field: z.literal("urgency"),
    op: inclusion,
    value: choices(crmTaskUrgencySchema),
  }),
  z.strictObject({
    field: z.literal("status"),
    op: inclusion,
    value: choices(crmTaskStatusSchema),
  }),
]);

export type CrmTaskPredicate = z.infer<typeof predicateSchema>;

export type CrmTaskFilters = { and: CrmTaskFilter[] } | { or: CrmTaskFilter[] };

export type CrmTaskFilter = CrmTaskPredicate | CrmTaskFilters;

const maxDepth = 3;
const maxPredicates = 50;

function group(depth: number): z.ZodType<CrmTaskFilters> {
  const item =
    depth >= maxDepth
      ? predicateSchema
      : z.union([predicateSchema, z.lazy(() => group(depth + 1))]);

  const members = z.array(item).max(maxPredicates);
  const nonEmpty = members.min(1);

  return z.union([
    z.strictObject({ and: depth === 1 ? members : nonEmpty }),
    z.strictObject({ or: nonEmpty }),
  ]);
}

function countPredicates(filter: CrmTaskFilter): number {
  if ("field" in filter) {
    return 1;
  }

  const children = "and" in filter ? filter.and : filter.or;

  return children.reduce((count, child) => count + countPredicates(child), 0);
}

export const crmTaskFiltersSchema = group(1).refine(
  (filters) => countPredicates(filters) <= maxPredicates,
);

const crmTaskColumnSchema = z.enum([
  "summary",
  "urgency",
  "status",
  "assignment",
  "dueAt",
  "lastSeenAt",
  "firstSeenAt",
  "party",
]);

export type CrmTaskColumnId = z.infer<typeof crmTaskColumnSchema>;

export const crmTaskDefinitionSchema = z.strictObject({
  version: z.literal(1),
  filters: crmTaskFiltersSchema,
  sort: z.tuple([crmTaskSortSchema]),
  columns: z.array(crmTaskColumnSchema).min(1).refine(uniqueValues),
  viewType: z.enum(["table", "board"]),
});

export type CrmTaskDefinition = z.infer<typeof crmTaskDefinitionSchema>;

const nullableText = z.string().nullable();

export const crmTaskRowSchema = z.strictObject({
  id: z.string(),
  summary: partyTextSchema,
  issueType: z.string().min(1),
  issueLabel: z.string().min(1),
  urgency: crmTaskUrgencySchema,
  status: crmTaskStatusSchema,
  dueAt: nullableText,
  assignedToMe: z.boolean(),
  isAssigned: z.boolean(),
  partyId: z.null(),
  partyName: z.null(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const crmTaskPageSchema = z.strictObject({
  rows: z.array(crmTaskRowSchema),
  hasMore: z.boolean(),
  nextCursor: nullableText,
  limit: z.number().int().positive(),
});

export type CrmTaskListResponse = z.infer<typeof crmTaskPageSchema>;

export type CrmTaskRow = CrmTaskListResponse["rows"][number];
