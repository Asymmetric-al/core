import {
  isNumeric,
  isObjectValue,
  isText,
  isTruthValue,
} from "../../../../lib/guards";

export type FilterOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "is_empty"
  | "is_not_empty"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "in"
  | "not_in"
  | "before"
  | "after"
  | "on_or_before"
  | "on_or_after"
  | "is_true"
  | "is_false";

export type FilterFieldType =
  | "text"
  | "number"
  | "date"
  | "datetime"
  | "select"
  | "multi-select"
  | "boolean"
  | "currency";

export type FilterLogicOperator = "and" | "or";

export interface FilterOption {
  value: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  color?: string;
  count?: number;
}

export interface FilterFieldDefinition {
  id: string;
  label: string;
  type: FilterFieldType;
  options?: FilterOption[];
  placeholder?: string;
  operators?: FilterOperator[];
  defaultOperator?: FilterOperator;
  currency?: string;
  locale?: string;
  min?: number;
  max?: number;
  step?: number;
}

export interface FilterCondition {
  id: string;
  field: string;
  operator: FilterOperator;
  value: FilterValue;
}

export interface FilterDateRange {
  from: Date | null;
  to: Date | null;
}

export interface FilterNumberRange {
  min: number | null;
  max: number | null;
}

export type FilterValue =
  | string
  | number
  | boolean
  | Date
  | string[]
  | number[]
  | FilterDateRange
  | FilterNumberRange
  | null;

export function isFilterNumberRange(
  value: FilterValue,
): value is FilterNumberRange {
  return isObjectValue(value) && "min" in value && "max" in value;
}

export function isFilterDateRange(
  value: FilterValue,
): value is FilterDateRange {
  return isObjectValue(value) && "from" in value && "to" in value;
}

export interface FilterGroup {
  id: string;
  logic: FilterLogicOperator;
  conditions: FilterCondition[];
  groups?: FilterGroup[];
}

export interface AdvancedFilterState {
  logic: FilterLogicOperator;
  conditions: FilterCondition[];
  groups: FilterGroup[];
}

export interface SavedFilter {
  id: string;
  name: string;
  description?: string;
  filter: AdvancedFilterState;
  isDefault?: boolean;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface DateRangePreset {
  id: string;
  label: string;
  getValue: () => { from: Date; to: Date };
}

export const OPERATOR_LABELS: Record<FilterOperator, string> = {
  equals: "equals",
  not_equals: "does not equal",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  gt: "greater than",
  gte: "greater than or equal",
  lt: "less than",
  lte: "less than or equal",
  between: "is between",
  in: "is any of",
  not_in: "is none of",
  before: "is before",
  after: "is after",
  on_or_before: "is on or before",
  on_or_after: "is on or after",
  is_true: "is true",
  is_false: "is false",
};

export const OPERATORS_BY_TYPE: Record<FilterFieldType, FilterOperator[]> = {
  text: [
    "equals",
    "not_equals",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "is_empty",
    "is_not_empty",
  ],
  number: [
    "equals",
    "not_equals",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "is_empty",
    "is_not_empty",
  ],
  currency: [
    "equals",
    "not_equals",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "is_empty",
    "is_not_empty",
  ],
  date: [
    "equals",
    "not_equals",
    "before",
    "after",
    "on_or_before",
    "on_or_after",
    "between",
    "is_empty",
    "is_not_empty",
  ],
  datetime: [
    "equals",
    "not_equals",
    "before",
    "after",
    "on_or_before",
    "on_or_after",
    "between",
    "is_empty",
    "is_not_empty",
  ],
  select: ["equals", "not_equals", "in", "not_in", "is_empty", "is_not_empty"],
  "multi-select": ["in", "not_in", "is_empty", "is_not_empty"],
  boolean: ["is_true", "is_false"],
};

export const VALUE_LESS_OPERATORS: FilterOperator[] = [
  "is_empty",
  "is_not_empty",
  "is_true",
  "is_false",
];

export function getDefaultOperator(type: FilterFieldType): FilterOperator {
  switch (type) {
    case "text": {
      return "contains";
    }

    case "number":
    case "currency": {
      return "equals";
    }

    case "date":
    case "datetime": {
      return "after";
    }

    case "select": {
      return "equals";
    }

    case "multi-select": {
      return "in";
    }

    case "boolean": {
      return "is_true";
    }

    default: {
      return "equals";
    }
  }
}

export function getDefaultValue(
  type: FilterFieldType,
  operator?: FilterOperator,
): FilterValue {
  if (operator && VALUE_LESS_OPERATORS.includes(operator)) {
    return null;
  }

  switch (type) {
    case "text": {
      return "";
    }

    case "number":
    case "currency": {
      return null;
    }

    case "date":
    case "datetime": {
      return null;
    }

    case "select": {
      return "";
    }

    case "multi-select": {
      return [];
    }

    case "boolean": {
      return true;
    }

    default: {
      return null;
    }
  }
}

export function createFilterCondition(
  field: FilterFieldDefinition,
  operator?: FilterOperator,
  value?: FilterValue,
): FilterCondition {
  return {
    id: crypto.randomUUID(),
    field: field.id,
    operator:
      operator ?? field.defaultOperator ?? getDefaultOperator(field.type),
    value: value ?? getDefaultValue(field.type, operator),
  };
}

export function createEmptyFilterState(): AdvancedFilterState {
  return {
    logic: "and",
    conditions: [],
    groups: [],
  };
}

export function createFilterGroup(
  logic: FilterLogicOperator = "and",
): FilterGroup {
  return {
    id: crypto.randomUUID(),
    logic,
    conditions: [],
    groups: [],
  };
}

/**
 * One AND group of an OR of AND groups: a row matches the filter when it
 * matches every condition of at least one group.
 */
export interface FilterConditionGroup {
  id: string;
  conditions: FilterCondition[];
}

/**
 * The filter read as an OR of AND groups, the shape the grouped builder
 * edits. A flat AND list is one group; a flat OR list is one group per
 * condition. Top-level conditions beside groups each form their own group.
 */
export function filterGroupsOf(
  filter: AdvancedFilterState,
): FilterConditionGroup[] {
  const single = (condition: FilterCondition): FilterConditionGroup => ({
    id: `group-${condition.id}`,
    conditions: [condition],
  });

  if (filter.groups.length === 0) {
    const [first] = filter.conditions;

    if (!first) {
      return [];
    }

    if (filter.logic === "or") {
      return filter.conditions.map(single);
    }

    return [{ id: `group-${first.id}`, conditions: filter.conditions }];
  }

  return [
    ...filter.conditions.map(single),
    ...filter.groups.map((group) => ({
      id: group.id,
      conditions: group.conditions,
    })),
  ];
}

/**
 * The filter state for an OR of AND groups, in the simplest shape that
 * says it: nothing, a flat AND list (one group), a flat OR list (every
 * group one condition), or OR-joined AND groups. Empty groups are dropped.
 * Flat lists stay flat so consumers that only read `conditions` still work.
 */
export function filterStateOfGroups(
  groups: readonly FilterConditionGroup[],
): AdvancedFilterState {
  const filled = groups.filter((group) => group.conditions.length > 0);
  const [first] = filled;

  if (!first) {
    return createEmptyFilterState();
  }

  if (filled.length === 1) {
    return { logic: "and", conditions: first.conditions, groups: [] };
  }

  if (filled.every((group) => group.conditions.length === 1)) {
    return {
      logic: "or",
      conditions: filled.flatMap((group) => group.conditions),
      groups: [],
    };
  }

  return {
    logic: "or",
    conditions: [],
    groups: filled.map((group) => ({
      id: group.id,
      logic: "and",
      conditions: group.conditions,
    })),
  };
}

export function serializeFilter(filter: AdvancedFilterState): string {
  return JSON.stringify(filter, (_key, raw) => {
    const value: unknown = raw;

    if (value instanceof Date) {
      return { __type: "Date", value: value.toISOString() };
    }

    return value;
  });
}

interface SerializedDate {
  __type: "Date";
  value: string;
}

function isSerializedDate(value: unknown): value is SerializedDate {
  return (
    isObjectValue(value) &&
    "__type" in value &&
    value.__type === "Date" &&
    "value" in value &&
    isText(value.value)
  );
}

function isNullableDate(value: unknown): value is Date | null {
  return value === null || value instanceof Date;
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || isNumeric(value);
}

function isParsedFilterValue(value: unknown): value is FilterValue {
  if (
    value === null ||
    isText(value) ||
    isNumeric(value) ||
    isTruthValue(value) ||
    value instanceof Date
  ) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isText) || value.every(isNumeric);
  }

  if (!isObjectValue(value)) {
    return false;
  }

  if ("from" in value && "to" in value) {
    return isNullableDate(value.from) && isNullableDate(value.to);
  }

  return (
    "min" in value &&
    "max" in value &&
    isNullableNumber(value.min) &&
    isNullableNumber(value.max)
  );
}

function isFilterOperator(value: unknown): value is FilterOperator {
  return isText(value) && Object.hasOwn(OPERATOR_LABELS, value);
}

function isFilterLogic(value: unknown): value is FilterLogicOperator {
  return value === "and" || value === "or";
}

function isParsedCondition(value: unknown): value is FilterCondition {
  return (
    isObjectValue(value) &&
    "id" in value &&
    isText(value.id) &&
    "field" in value &&
    isText(value.field) &&
    "operator" in value &&
    isFilterOperator(value.operator) &&
    "value" in value &&
    isParsedFilterValue(value.value)
  );
}

function isParsedGroup(value: unknown): value is FilterGroup {
  if (
    !isObjectValue(value) ||
    !("id" in value && isText(value.id)) ||
    !("logic" in value && isFilterLogic(value.logic)) ||
    !("conditions" in value && Array.isArray(value.conditions)) ||
    !value.conditions.every(isParsedCondition)
  ) {
    return false;
  }

  if (!("groups" in value) || value.groups === undefined) {
    return true;
  }

  return Array.isArray(value.groups) && value.groups.every(isParsedGroup);
}

function isParsedFilterState(value: unknown): value is AdvancedFilterState {
  return (
    isObjectValue(value) &&
    "logic" in value &&
    isFilterLogic(value.logic) &&
    "conditions" in value &&
    Array.isArray(value.conditions) &&
    value.conditions.every(isParsedCondition) &&
    "groups" in value &&
    Array.isArray(value.groups) &&
    value.groups.every(isParsedGroup)
  );
}

function isStoredDateRange(
  value: unknown,
): value is { from: string | null; to: string | null } {
  return (
    isObjectValue(value) &&
    "from" in value &&
    (value.from === null || isText(value.from)) &&
    "to" in value &&
    (value.to === null || isText(value.to))
  );
}

function storedDate(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

const reviveFilterJson: NonNullable<Parameters<typeof JSON.parse>[1]> = (
  _key,
  raw,
) => {
  const value: unknown = raw;

  if (isSerializedDate(value)) {
    return new Date(value.value);
  }

  return isStoredDateRange(value)
    ? { from: storedDate(value.from), to: storedDate(value.to) }
    : value;
};

export function deserializeFilter(str: string): AdvancedFilterState | null {
  try {
    const parsed: unknown = JSON.parse(str, reviveFilterJson);

    return isParsedFilterState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isOptionalText(value: unknown): value is string | undefined {
  return value === undefined || isText(value);
}

function isSavedTimestamp(value: unknown): value is Date | string {
  return isText(value) || value instanceof Date;
}

function isParsedSavedFilter(value: unknown): value is SavedFilter {
  return (
    isObjectValue(value) &&
    "id" in value &&
    isText(value.id) &&
    "name" in value &&
    isText(value.name) &&
    isOptionalText("description" in value ? value.description : undefined) &&
    "filter" in value &&
    isParsedFilterState(value.filter) &&
    (!("isDefault" in value) ||
      value.isDefault === undefined ||
      isTruthValue(value.isDefault)) &&
    "createdAt" in value &&
    isSavedTimestamp(value.createdAt) &&
    "updatedAt" in value &&
    isSavedTimestamp(value.updatedAt)
  );
}

export function parseSavedFilters(stored: string): SavedFilter[] {
  const parsed: unknown = JSON.parse(stored, reviveFilterJson);

  return Array.isArray(parsed) ? parsed.filter(isParsedSavedFilter) : [];
}

export function isFilterActive(filter: AdvancedFilterState): boolean {
  return filter.conditions.length > 0 || filter.groups.length > 0;
}

function countActiveFiltersInGroup(group: FilterGroup): number {
  let count = group.conditions.length;

  if (group.groups) {
    for (const g of group.groups) {
      count += countActiveFiltersInGroup(g);
    }
  }

  return count;
}

export function countActiveFilters(filter: AdvancedFilterState): number {
  let count = filter.conditions.length;

  for (const group of filter.groups) {
    count += countActiveFiltersInGroup(group);
  }

  return count;
}
