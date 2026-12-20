import {
  filterGroupsOf,
  filterStateOfGroups,
} from "@asym/ui/components/shadcn/data-table";
import { isFieldDisabled } from "payload/shared";
import { z } from "zod";

import {
  isBoolean,
  isFiniteNumber,
  isJsonBodyArray,
  isJsonBodyRecord,
  isNumber,
  isPlainObject,
  isString,
} from "../../../../../../lib/value-guards";
import { columnLabel } from "./payload-list-grid";

import type {
  JsonBodyObject,
  JsonBodyValue,
} from "../../../../../../lib/value-guards";
import type {
  AdvancedFilterState,
  FilterCondition,
  FilterFieldDefinition,
  FilterOperator,
  FilterOption,
  FilterValue,
} from "@asym/ui/components/shadcn/data-table";
import type { ClientField, Where, WhereField } from "payload";

/**
 * Bridges Core's shared filter builder and Payload's list query.
 *
 * The Studio list used Payload's `WhereBuilder` through a deep import. That
 * module tree reads Payload's providers from separate files, not from the
 * client bundle the admin providers come from, so it saw no translations and
 * no permissions: operators showed raw keys ("operators:equals") and only the
 * ID field was offered. The shared `FilterBuilder` is Core's owner for this
 * UI; these helpers describe a collection's fields to it and translate its
 * state to and from Payload's `where`.
 */

const fieldLabelSchema = z.union([
  z.string(),
  z.record(z.string(), z.string().optional().catch(undefined)),
  z.literal(false),
]);

type FieldLabel = z.infer<typeof fieldLabelSchema>;

const fieldOptionSchema = z.union([
  z.string(),
  z.object({
    label: fieldLabelSchema.optional().catch(undefined),
    value: z.string(),
  }),
]);

type FieldOptionEntry = z.infer<typeof fieldOptionSchema>;

const payloadFieldLikeSchema = z.object({
  type: z.string().optional().catch(undefined),
  name: z.string().optional().catch(undefined),
  label: fieldLabelSchema.optional().catch(undefined),
  hasMany: z.boolean().optional().catch(undefined),
  options: z
    .array(fieldOptionSchema.optional().catch(undefined))
    .optional()
    .catch(undefined),
  relationTo: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .catch(undefined),
  fields: z.array(z.unknown()).optional().catch(undefined),
  tabs: z.array(z.unknown()).optional().catch(undefined),
  admin: z
    .object({
      hidden: z.boolean().optional().catch(undefined),
      /** Payload 4: `true`, or per area (`filter`, `groupBy`, `column`). */
      disabled: z.unknown().optional(),
    })
    .nullish()
    .catch(undefined),
});

type PayloadFieldLike = z.infer<typeof payloadFieldLikeSchema>;

export type PayloadFilterFieldInput = ClientField | JsonBodyValue;

const TEXT_OPERATORS: FilterOperator[] = [
  "contains",
  "equals",
  "not_equals",
  "not_contains",
  "is_empty",
  "is_not_empty",
];

const NUMBER_OPERATORS: FilterOperator[] = [
  "equals",
  "not_equals",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "is_empty",
  "is_not_empty",
];

const DATE_OPERATORS: FilterOperator[] = [
  "after",
  "before",
  "on_or_after",
  "on_or_before",
  "between",
  "is_empty",
  "is_not_empty",
];

const SELECT_OPERATORS: FilterOperator[] = [
  "equals",
  "not_equals",
  "in",
  "not_in",
  "is_empty",
  "is_not_empty",
];

const MULTI_SELECT_OPERATORS: FilterOperator[] = [
  "in",
  "not_in",
  "is_empty",
  "is_not_empty",
];

const TEXT_TYPES = new Set(["text", "textarea", "email", "code"]);
const SELECT_TYPES = new Set(["select", "radio"]);
const LAYOUT_TYPES = new Set(["row", "collapsible"]);

const STATUS_OPTIONS: FilterOption[] = [
  { label: "Draft", value: "draft" },
  { label: "Published", value: "published" },
];

function humanize(name: string): string {
  const words = name
    .replace(/^_+/, "")
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll(/[_-]+/g, " ")
    .trim()
    .toLowerCase();

  return words.charAt(0).toUpperCase() + words.slice(1);
}

function readLabel(label: FieldLabel | undefined, fallback: string): string {
  if (isString(label) && label.trim()) {
    return label;
  }

  if (label !== false && label !== undefined && !isString(label)) {
    const value = label.en ?? Object.values(label)[0];

    if (isString(value) && value.trim()) {
      return value;
    }
  }

  return humanize(fallback);
}

function readOptions(
  options: readonly (FieldOptionEntry | undefined)[] | undefined,
): FilterOption[] {
  return (options ?? []).flatMap((option) => {
    if (option === undefined) {
      return [];
    }

    if (isString(option)) {
      return [{ label: humanize(option), value: option }];
    }

    return [
      { label: readLabel(option.label, option.value), value: option.value },
    ];
  });
}

/** Related documents offered for each relationship field, by field name. */
export type RelationshipFilterOptions = Readonly<
  Record<string, readonly FilterOption[]>
>;

function toDefinition(
  field: PayloadFieldLike,
  relationshipOptions?: RelationshipFilterOptions,
): FilterFieldDefinition | null {
  const optionsByField = relationshipOptions ?? {};
  const { name, type } = field;

  if (!name || !type) {
    return null;
  }

  if (field.admin?.hidden || isFieldDisabled(field, "filter")) {
    return null;
  }

  // The same label the grid's column shows (sentence case for Payload's
  // generated labels, "Page type" not "Page Type").
  const label = name === "_status" ? "Status" : columnLabel(field, name);

  // A relationship to one collection filters by the related document (its
  // id); a polymorphic relationship has no single list to choose from.
  if (type === "relationship" && isString(field.relationTo)) {
    const options = [...(optionsByField[name] ?? [])];

    return field.hasMany
      ? {
          id: name,
          label,
          type: "multi-select",
          options,
          operators: MULTI_SELECT_OPERATORS,
        }
      : {
          id: name,
          label,
          type: "select",
          options,
          operators: SELECT_OPERATORS,
        };
  }

  if (TEXT_TYPES.has(type)) {
    return { id: name, label, type: "text", operators: TEXT_OPERATORS };
  }

  if (type === "number") {
    return { id: name, label, type: "number", operators: NUMBER_OPERATORS };
  }

  if (type === "date") {
    return { id: name, label, type: "date", operators: DATE_OPERATORS };
  }

  if (type === "checkbox") {
    return { id: name, label, type: "boolean" };
  }

  if (SELECT_TYPES.has(type)) {
    const options =
      name === "_status" ? STATUS_OPTIONS : readOptions(field.options);

    return field.hasMany
      ? {
          id: name,
          label,
          type: "multi-select",
          options,
          operators: MULTI_SELECT_OPERATORS,
        }
      : {
          id: name,
          label,
          type: "select",
          options,
          operators: SELECT_OPERATORS,
        };
  }

  return null;
}

/**
 * A collection's named top-level fields: layout fields (row, collapsible,
 * unnamed tabs) are flattened; named tabs and groups nest their fields under
 * their own name, so they are not top-level paths.
 */
function topLevelFields(
  fields: readonly PayloadFilterFieldInput[],
): PayloadFieldLike[] {
  const out: PayloadFieldLike[] = [];

  const visit = (list: readonly unknown[]) => {
    for (const raw of list) {
      const parsed = payloadFieldLikeSchema.safeParse(raw);

      if (!parsed.success) {
        continue;
      }

      const field = parsed.data;

      if (field.type && LAYOUT_TYPES.has(field.type) && !field.name) {
        visit(field.fields ?? []);
        continue;
      }

      if (field.type === "tabs") {
        for (const tab of field.tabs ?? []) {
          const parsedTab = payloadFieldLikeSchema.safeParse(tab);

          if (parsedTab.success && !parsedTab.data.name) {
            visit(parsedTab.data.fields ?? []);
          }
        }

        continue;
      }

      if (field.name && !out.some((existing) => existing.name === field.name)) {
        out.push(field);
      }
    }
  };

  visit(fields);

  return out;
}

function collect(
  fields: readonly PayloadFilterFieldInput[],
  into: FilterFieldDefinition[],
  relationshipOptions: RelationshipFilterOptions,
): void {
  for (const field of topLevelFields(fields)) {
    const definition = toDefinition(field, relationshipOptions);

    if (definition) {
      into.push(definition);
    }
  }
}

/** The filterable top-level fields of a collection, for `FilterBuilder`. */
export function payloadFilterFields(
  fields: readonly PayloadFilterFieldInput[],
  {
    hasDrafts,
    relationshipOptions,
  }: { hasDrafts: boolean; relationshipOptions?: RelationshipFilterOptions },
): FilterFieldDefinition[] {
  const definitions: FilterFieldDefinition[] = [];

  collect(
    fields.filter((field) => {
      const parsed = payloadFieldLikeSchema.safeParse(field);

      return !parsed.success || parsed.data.name !== "_status";
    }),
    definitions,
    relationshipOptions ?? {},
  );

  if (hasDrafts) {
    const status = toDefinition({
      name: "_status",
      type: "select",
      options: [],
    });

    if (status) {
      definitions.push(status);
    }
  }

  return definitions;
}

function startOfDay(value: Date): Date {
  const day = new Date(value);
  day.setHours(0, 0, 0, 0);

  return day;
}

function endOfDay(value: Date): Date {
  const day = new Date(value);
  day.setHours(23, 59, 59, 999);

  return day;
}

function asDate(value: FilterValue | JsonBodyValue): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (isString(value) && value) {
    const parsed = new Date(value);

    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  return null;
}

function asNumber(value: FilterValue | JsonBodyValue): number | null {
  return isFiniteNumber(value) ? value : null;
}

function numberOperatorWhereField(
  operator: FilterOperator,
  value: number,
): WhereField | null {
  if (operator === "equals") {
    return { equals: value };
  }

  if (operator === "not_equals") {
    return { not_equals: value };
  }

  if (operator === "gt") {
    return { greater_than: value };
  }

  if (operator === "gte") {
    return { greater_than_equal: value };
  }

  if (operator === "lt") {
    return { less_than: value };
  }

  if (operator === "lte") {
    return { less_than_equal: value };
  }

  return null;
}

/** One condition as a Payload operator object, or null while incomplete. */
function toOperatorObject(
  condition: FilterCondition,
  definition: FilterFieldDefinition,
): WhereField | null {
  const { operator, value } = condition;

  if (operator === "is_empty") {
    return { exists: false };
  }

  if (operator === "is_not_empty") {
    return { exists: true };
  }

  if (operator === "is_true") {
    return { equals: true };
  }

  if (operator === "is_false") {
    return { equals: false };
  }

  if (definition.type === "date") {
    if (operator === "between") {
      if (!isPlainObject(value)) {
        return null;
      }

      const from =
        "from" in value && (value.from instanceof Date || isString(value.from))
          ? asDate(value.from)
          : null;

      const to =
        "to" in value && (value.to instanceof Date || isString(value.to))
          ? asDate(value.to)
          : null;

      if (!from || !to) {
        return null;
      }

      return {
        greater_than_equal: startOfDay(from).toISOString(),
        less_than_equal: endOfDay(to).toISOString(),
      };
    }

    const day = asDate(value);

    if (!day) {
      return null;
    }

    if (operator === "before") {
      return { less_than: startOfDay(day).toISOString() };
    }

    if (operator === "after") {
      return { greater_than: endOfDay(day).toISOString() };
    }

    if (operator === "on_or_before") {
      return { less_than_equal: endOfDay(day).toISOString() };
    }

    if (operator === "on_or_after") {
      return { greater_than_equal: startOfDay(day).toISOString() };
    }

    return null;
  }

  if (definition.type === "number") {
    if (operator === "between") {
      if (!isPlainObject(value)) {
        return null;
      }

      const min =
        "min" in value && isFiniteNumber(value.min) ? value.min : null;

      const max =
        "max" in value && isFiniteNumber(value.max) ? value.max : null;

      if (min === null || max === null) {
        return null;
      }

      return { greater_than_equal: min, less_than_equal: max };
    }

    const number = asNumber(value);

    if (number === null) {
      return null;
    }

    return numberOperatorWhereField(operator, number);
  }

  if (operator === "in" || operator === "not_in") {
    const list = Array.isArray(value)
      ? value.filter((item) => item !== "")
      : [];

    if (list.length === 0) {
      return null;
    }

    return operator === "in" ? { in: list } : { not_in: list };
  }

  const text = isString(value) ? value.trim() : "";

  if (!text) {
    return null;
  }

  if (operator === "equals") {
    return { equals: text };
  }

  if (operator === "not_equals") {
    return { not_equals: text };
  }

  if (operator === "contains") {
    return { like: text };
  }

  if (operator === "not_contains") {
    return { not_like: text };
  }

  return null;
}

/**
 * The filter state as a Payload `where`, in Payload's own `or`/`and` shape
 * (an OR of AND groups): AND joins every condition in one group, OR gives
 * each condition its own group, and the grouped builder's groups each stay
 * one group. Conditions still missing a value are left out, and so is a
 * group left with none.
 */
export function filterStateToWhere(
  state: AdvancedFilterState,
  definitions: readonly FilterFieldDefinition[],
): Where {
  const byId = new Map(definitions.map((field) => [field.id, field]));

  const groups = filterGroupsOf(state).flatMap((group) => {
    const clauses: Where[] = group.conditions.flatMap((condition) => {
      const definition = byId.get(condition.field);

      const operatorObject = definition
        ? toOperatorObject(condition, definition)
        : null;

      return operatorObject ? [{ [condition.field]: operatorObject }] : [];
    });

    return clauses.length > 0 ? [{ and: clauses }] : [];
  });

  return groups.length > 0 ? { or: groups } : {};
}

function readDateOperator(key: string): FilterOperator | null {
  switch (key) {
    case "less_than": {
      return "before";
    }

    case "greater_than": {
      return "after";
    }

    case "less_than_equal": {
      return "on_or_before";
    }

    case "greater_than_equal": {
      return "on_or_after";
    }

    default: {
      return null;
    }
  }
}

function readNumberOperator(key: string): FilterOperator | null {
  switch (key) {
    case "equals": {
      return "equals";
    }

    case "not_equals": {
      return "not_equals";
    }

    case "greater_than": {
      return "gt";
    }

    case "greater_than_equal": {
      return "gte";
    }

    case "less_than": {
      return "lt";
    }

    case "less_than_equal": {
      return "lte";
    }

    default: {
      return null;
    }
  }
}

function readCondition(
  field: string,
  operatorObject: JsonBodyValue,
  definition: FilterFieldDefinition,
): Omit<FilterCondition, "id"> | null {
  if (!isJsonBodyRecord(operatorObject)) {
    return null;
  }

  const entries = Object.entries(operatorObject);

  const make = (operator: FilterOperator, value: FilterValue) => ({
    field,
    operator,
    value,
  });

  if (
    entries.length === 2 &&
    "greater_than_equal" in operatorObject &&
    "less_than_equal" in operatorObject
  ) {
    if (definition.type === "date") {
      const from = asDate(operatorObject.greater_than_equal);
      const to = asDate(operatorObject.less_than_equal);

      return from && to ? make("between", { from, to }) : null;
    }

    if (definition.type === "number") {
      const min = asNumber(operatorObject.greater_than_equal);
      const max = asNumber(operatorObject.less_than_equal);

      return min !== null && max !== null
        ? make("between", { min, max })
        : null;
    }

    return null;
  }

  const firstEntry = entries[0];

  if (entries.length !== 1 || !firstEntry) {
    return null;
  }

  const [key, value] = firstEntry;

  if (key === "exists" && isBoolean(value)) {
    return make(value ? "is_not_empty" : "is_empty", null);
  }

  if (definition.type === "boolean") {
    return key === "equals" && isBoolean(value)
      ? make(value ? "is_true" : "is_false", null)
      : null;
  }

  if (definition.type === "date") {
    const operator = readDateOperator(key);
    const day = asDate(value);

    return operator && day ? make(operator, day) : null;
  }

  if (definition.type === "number") {
    const operator = readNumberOperator(key);
    const number = asNumber(value);

    return operator && number !== null ? make(operator, number) : null;
  }

  // Choices hold string values; Payload's numeric document ids (from a link
  // or a saved preference) read as the same choice.
  const choice = (item: JsonBodyValue): JsonBodyValue =>
    isNumber(item) &&
    (definition.type === "select" || definition.type === "multi-select")
      ? String(item)
      : item;

  if ((key === "in" || key === "not_in") && isJsonBodyArray(value)) {
    const items = value.map(choice);

    if (!items.every((item): item is string => isString(item))) {
      return null;
    }

    return make(key, items);
  }

  const text = choice(value);

  if (!isString(text)) {
    return null;
  }

  switch (key) {
    case "equals":
    case "not_equals": {
      return make(key, text);
    }

    case "like":
    case "contains": {
      return definition.type === "text" ? make("contains", text) : null;
    }

    case "not_like": {
      return definition.type === "text" ? make("not_contains", text) : null;
    }

    default: {
      return null;
    }
  }
}

type ReadClausesResult = {
  pairs: [string, JsonBodyValue][];
  lossy: boolean;
};

type ReadWhereResult = {
  state: AdvancedFilterState;
  exact: boolean;
};

/**
 * The field clauses of a list of where clauses. A clause that nests its own
 * `and`/`or` cannot be shown as one flat row, so it marks the read as lossy.
 */
function readClauses(clauses: readonly JsonBodyValue[]): ReadClausesResult {
  let lossy = false;

  const pairs = clauses.flatMap((clause) => {
    if (!isJsonBodyRecord(clause)) {
      lossy = true;

      return [];
    }

    return Object.entries(clause).filter(([key]) => {
      const nested = key === "and" || key === "or";

      if (nested) {
        lossy = true;
      }

      return !nested;
    });
  });

  return { pairs, lossy };
}

function readWhere(
  where: Where | JsonBodyValue,
  definitions: readonly FilterFieldDefinition[],
): ReadWhereResult {
  const byId = new Map(definitions.map((field) => [field.id, field]));
  // The where as an OR of AND groups of field clauses: Payload's own shape,
  // which the grouped builder shows group by group.
  let pairGroups: [string, JsonBodyValue][][] = [];
  let exact = true;

  if (isJsonBodyRecord(where)) {
    // A clause beside an `or` or `and` list (a root `_status` next to the
    // groups, a key next to a group's `and`) has no row in the builder;
    // editing would silently drop it, so such a where is not editable.
    const besideList = (value: JsonBodyObject, list: "or" | "and") =>
      Object.keys(value).some((key) => key !== list);

    const clauseGroups: (readonly JsonBodyValue[])[] = isJsonBodyArray(where.or)
      ? where.or.map((group): readonly JsonBodyValue[] => {
          if (isJsonBodyRecord(group) && isJsonBodyArray(group.and)) {
            if (besideList(group, "and")) {
              exact = false;
            }

            return group.and;
          }

          return [group];
        })
      : [isJsonBodyArray(where.and) ? where.and : [where]];

    if (isJsonBodyArray(where.or) && besideList(where, "or")) {
      exact = false;
    }

    if (
      !isJsonBodyArray(where.or) &&
      isJsonBodyArray(where.and) &&
      besideList(where, "and")
    ) {
      exact = false;
    }

    const read = clauseGroups.map((group) => readClauses(group));

    if (read.some((group) => group.lossy)) {
      exact = false;
    }

    // An empty group beside others matches every document; dropping it
    // would narrow the list, so such a where is not shown as editable.
    if (read.length > 1 && read.some((group) => group.pairs.length === 0)) {
      exact = false;
    }

    pairGroups = read.map((group) => group.pairs);
  }

  let index = 0;

  const groups = pairGroups.map((pairs, groupIndex) => ({
    id: `where-group-${groupIndex}`,
    conditions: pairs.flatMap(([field, operatorObject]): FilterCondition[] => {
      const id = `where-${index++}-${field}`;
      const definition = byId.get(field);

      const condition = definition
        ? readCondition(field, operatorObject, definition)
        : null;

      if (!condition) {
        exact = false;

        return [];
      }

      return [{ id, ...condition }];
    }),
  }));

  return { state: filterStateOfGroups(groups), exact };
}

/**
 * The filter state a Payload `where` describes, for the shapes the Studio
 * writes and plain field queries a URL may carry. Clauses the builder cannot
 * show (unknown fields, operators, nesting) are dropped rather than misread;
 * check `canEditWhere` before letting the builder rewrite such a where.
 */
export function whereToFilterState(
  where: Where | JsonBodyValue,
  definitions: readonly FilterFieldDefinition[],
): AdvancedFilterState {
  return readWhere(where, definitions).state;
}

/**
 * Whether the builder shows this where exactly. When it does not (nesting
 * deeper than an OR of AND groups, an empty group, or clauses it cannot
 * show), editing it in the builder would change its meaning, so the list
 * offers to clear it instead.
 */
export function canEditWhere(
  where: Where | JsonBodyValue,
  definitions: readonly FilterFieldDefinition[],
): boolean {
  return readWhere(where, definitions).exact;
}

/** Field types Payload's list can group by (its own GroupBy element's set). */
/**
 * Field types that form groups. Payload can also group by free text (text,
 * textarea, email), but nearly every document would then be its own group.
 */
const GROUP_BY_TYPES = new Set([
  "number",
  "select",
  "relationship",
  "date",
  "checkbox",
  "radio",
  "upload",
]);

/** A field the list can be grouped by. */
export interface GroupByFieldOption {
  id: string;
  label: string;
}

/** The fields a collection's list can be grouped by, for the Group by menu. */
export function payloadGroupByFields(
  fields: readonly PayloadFilterFieldInput[],
  { hasDrafts }: { hasDrafts: boolean },
): GroupByFieldOption[] {
  const options = topLevelFields(
    fields.filter((field) => {
      const parsed = payloadFieldLikeSchema.safeParse(field);

      return !parsed.success || parsed.data.name !== "_status";
    }),
  ).flatMap((field) =>
    field.name &&
    field.type &&
    GROUP_BY_TYPES.has(field.type) &&
    !field.admin?.hidden &&
    !isFieldDisabled(field, "groupBy")
      ? [{ id: field.name, label: columnLabel(field, field.name) }]
      : [],
  );

  return hasDrafts ? [...options, { id: "_status", label: "Status" }] : options;
}
