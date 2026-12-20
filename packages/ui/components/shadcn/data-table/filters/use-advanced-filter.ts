"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  createEmptyFilterState,
  isFilterDateRange,
  isFilterNumberRange,
  serializeFilter,
  deserializeFilter,
} from "./types";
import type {
  AdvancedFilterState,
  FilterCondition,
  FilterFieldDefinition,
  FilterValue,
} from "./types";

import type { ColumnFiltersState } from "../tanstack";

import { isNumeric, isText } from "../../../../lib/guards";
import { rowFieldText } from "../row-field";
import type { RowFieldValue } from "../row-field";

function filterNeedle(value: FilterValue): string {
  return isFilterNumberRange(value) || isFilterDateRange(value)
    ? ""
    : rowFieldText(value).toLowerCase();
}

function filterDate(value: RowFieldValue | FilterValue): Date {
  if (value instanceof Date || isText(value) || isNumeric(value)) {
    return new Date(value);
  }

  if (Array.isArray(value)) {
    return new Date(rowFieldText(value));
  }

  return new Date(Number(value));
}

export interface UseAdvancedFilterOptions {
  fields: FilterFieldDefinition[];
  initialFilter?: AdvancedFilterState;
  onFilterChange?: (filter: AdvancedFilterState) => void;
}

export interface UseAdvancedFilterReturn {
  filter: AdvancedFilterState;
  setFilter: (filter: AdvancedFilterState) => void;
  resetFilter: () => void;
  addCondition: (fieldId: string) => void;
  removeCondition: (conditionId: string) => void;
  updateCondition: (
    conditionId: string,
    updates: Partial<FilterCondition>,
  ) => void;
  toColumnFilters: () => ColumnFiltersState;
  toUrlParam: () => string;
  fromUrlParam: (param: string) => void;
}

export function useAdvancedFilter({
  fields,
  initialFilter,
  onFilterChange,
}: UseAdvancedFilterOptions): UseAdvancedFilterReturn {
  const [filterState, setFilterState] = useState<AdvancedFilterState>(
    initialFilter ?? createEmptyFilterState(),
  );

  // Latest filter for event handlers. React may replay state updater
  // functions, so `onFilterChange` must not run inside them; deriving the
  // next state from this ref keeps updaters pure while still letting several
  // actions in one tick build on each other.
  const filterRef = useRef(filterState);

  useEffect(() => {
    filterRef.current = filterState;
  }, [filterState]);

  const commit = useCallback(
    (next: AdvancedFilterState) => {
      filterRef.current = next;
      setFilterState(next);
      onFilterChange?.(next);
    },
    [onFilterChange],
  );

  const setFilter = useCallback(
    (newFilter: AdvancedFilterState) => {
      commit(newFilter);
    },
    [commit],
  );

  const resetFilter = useCallback(() => {
    commit(createEmptyFilterState());
  }, [commit]);

  const addCondition = useCallback(
    (fieldId: string) => {
      const field = fields.find((f) => f.id === fieldId);

      if (!field) {
        return;
      }

      const newCondition: FilterCondition = {
        id: crypto.randomUUID(),
        field: fieldId,
        operator: field.defaultOperator ?? "equals",
        value: null,
      };

      const prev = filterRef.current;
      commit({
        ...prev,
        conditions: [...prev.conditions, newCondition],
      });
    },
    [fields, commit],
  );

  const removeCondition = useCallback(
    (conditionId: string) => {
      const prev = filterRef.current;
      commit({
        ...prev,
        conditions: prev.conditions.filter(
          (c: FilterCondition) => c.id !== conditionId,
        ),
      });
    },
    [commit],
  );

  const updateCondition = useCallback(
    (conditionId: string, updates: Partial<FilterCondition>) => {
      const prev = filterRef.current;
      commit({
        ...prev,
        conditions: prev.conditions.map((c: FilterCondition) =>
          c.id === conditionId ? { ...c, ...updates } : c,
        ),
      });
    },
    [commit],
  );

  const toColumnFilters = useCallback(
    (): ColumnFiltersState =>
      filterState.conditions.map((condition: FilterCondition) => ({
        id: condition.field,
        value: {
          operator: condition.operator,
          value: condition.value,
        },
      })),
    [filterState],
  );

  const toUrlParam = useCallback(
    (): string => serializeFilter(filterState),
    [filterState],
  );

  const fromUrlParam = useCallback(
    (param: string) => {
      const parsed = deserializeFilter(param);

      if (parsed) {
        commit(parsed);
      }
    },
    [commit],
  );

  return {
    filter: filterState,
    setFilter,
    resetFilter,
    addCondition,
    removeCondition,
    updateCondition,
    toColumnFilters,
    toUrlParam,
    fromUrlParam,
  };
}

export function advancedFilterFn(
  row: { getValue: (columnId: string) => RowFieldValue },
  columnId: string,
  filterValue: { operator: string; value: FilterValue },
): boolean {
  const { operator, value } = filterValue;
  const cellValue = row.getValue(columnId);

  switch (operator) {
    case "equals": {
      return cellValue === value;
    }

    case "not_equals": {
      return cellValue !== value;
    }

    case "contains": {
      return rowFieldText(cellValue)
        .toLowerCase()
        .includes(filterNeedle(value));
    }

    case "not_contains": {
      return !rowFieldText(cellValue)
        .toLowerCase()
        .includes(filterNeedle(value));
    }

    case "starts_with": {
      return rowFieldText(cellValue)
        .toLowerCase()
        .startsWith(filterNeedle(value));
    }

    case "ends_with": {
      return rowFieldText(cellValue)
        .toLowerCase()
        .endsWith(filterNeedle(value));
    }

    case "is_empty": {
      return cellValue === null || cellValue === undefined || cellValue === "";
    }

    case "is_not_empty": {
      return cellValue !== null && cellValue !== undefined && cellValue !== "";
    }

    case "gt": {
      return Number(cellValue) > Number(value);
    }

    case "gte": {
      return Number(cellValue) >= Number(value);
    }

    case "lt": {
      return Number(cellValue) < Number(value);
    }

    case "lte": {
      return Number(cellValue) <= Number(value);
    }

    case "between": {
      if (!isFilterNumberRange(value)) {
        return (
          value === null ||
          value === "" ||
          value === 0 ||
          value === false ||
          Number.isNaN(value)
        );
      }

      const num = Number(cellValue);
      const minOk = value.min === null || num >= value.min;
      const maxOk = value.max === null || num <= value.max;

      return minOk && maxOk;
    }

    case "in": {
      const cellString = String(cellValue);

      return Array.isArray(value) && value.some((item) => item === cellString);
    }

    case "not_in": {
      const cellString = String(cellValue);

      return Array.isArray(value) && !value.some((item) => item === cellString);
    }

    case "before": {
      return filterDate(cellValue) < filterDate(value);
    }

    case "after": {
      return filterDate(cellValue) > filterDate(value);
    }

    case "on_or_before": {
      return filterDate(cellValue) <= filterDate(value);
    }

    case "on_or_after": {
      return filterDate(cellValue) >= filterDate(value);
    }

    case "is_true": {
      return cellValue === true;
    }

    case "is_false": {
      return cellValue === false;
    }

    default: {
      return true;
    }
  }
}

export function createAdvancedFilterFn<TData>(
  filter: AdvancedFilterState,
): (
  row: TData,
  getRowValue: (row: TData, columnId: string) => RowFieldValue,
) => boolean {
  return (row, getRowValue) => {
    if (filter.conditions.length === 0) {
      return true;
    }

    const results = filter.conditions.map((condition: FilterCondition) => {
      const cellValue = getRowValue(row, condition.field);

      return advancedFilterFn({ getValue: () => cellValue }, condition.field, {
        operator: condition.operator,
        value: condition.value,
      });
    });

    if (filter.logic === "and") {
      return results.every(Boolean);
    }

    return results.some(Boolean);
  };
}
