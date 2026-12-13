"use client";

import { Trash2Icon } from "lucide-react";
import { useCallback, useMemo } from "react";

import { cn } from "@asym/ui/lib/utils";

import {
  FilterSelectInput,
  FilterMultiSelectInput,
} from "./filter-select-inputs";
import {
  FilterTextInput,
  FilterNumberInput,
  FilterCurrencyInput,
  FilterDateInput,
} from "./filter-value-inputs";
import {
  OPERATOR_LABELS,
  OPERATORS_BY_TYPE,
  VALUE_LESS_OPERATORS,
  getDefaultValue,
} from "./types";
import type {
  FilterCondition,
  FilterFieldDefinition,
  FilterOperator,
  FilterValue,
} from "./types";
import { Button } from "../../button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../select";

interface FilterRowProps {
  condition: FilterCondition;
  fields: FilterFieldDefinition[];
  onFieldChange: (fieldId: string) => void;
  onOperatorChange: (operator: FilterOperator) => void;
  onValueChange: (value: FilterValue) => void;
  onRemove: () => void;
  showRemove?: boolean;
  className?: string;
}

export function FilterRow({
  condition,
  fields,
  onFieldChange,
  onOperatorChange,
  onValueChange,
  onRemove,
  showRemove = true,
  className,
}: FilterRowProps) {
  const field = useMemo(
    () => fields.find((f) => f.id === condition.field),
    [fields, condition.field],
  );

  const availableOperators = useMemo(() => {
    if (!field) {
      return [];
    }

    return field.operators ?? OPERATORS_BY_TYPE[field.type] ?? [];
  }, [field]);

  const showValueInput = !VALUE_LESS_OPERATORS.includes(condition.operator);

  const handleFieldChange = useCallback(
    (newFieldId: string) => {
      onFieldChange(newFieldId);
    },
    [onFieldChange],
  );

  const handleOperatorChange = useCallback(
    (newOperator: string) => {
      const op = newOperator as FilterOperator;
      onOperatorChange(op);

      if (VALUE_LESS_OPERATORS.includes(op)) {
        onValueChange(null);
      } else if (field) {
        const needsReset =
          (op === "between" && condition.operator !== "between") ||
          (condition.operator === "between" && op !== "between") ||
          (["in", "not_in"].includes(op) &&
            !["in", "not_in"].includes(condition.operator)) ||
          (["in", "not_in"].includes(condition.operator) &&
            !["in", "not_in"].includes(op));

        if (needsReset) {
          onValueChange(getDefaultValue(field.type, op));
        }
      }
    },
    [field, condition.operator, onOperatorChange, onValueChange],
  );

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2",
        className,
      )}
    >
      <Select
        items={[...fields.map((f) => ({ value: f.id, label: f.label }))]}
        value={condition.field}
        onValueChange={(newFieldId) => {
          if (newFieldId === null) {
            return;
          }

          handleFieldChange(newFieldId);
        }}
      >
        <SelectTrigger aria-label="Filter field" size="sm">
          <SelectValue placeholder="Select field" />
        </SelectTrigger>
        <SelectContent>
          {fields.map((f) => (
            <SelectItem key={f.id} value={f.id}>
              {f.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        items={[
          ...availableOperators.map((op) => ({
            value: op,
            label: OPERATOR_LABELS[op],
          })),
        ]}
        value={condition.operator}
        onValueChange={(newOperator) => {
          if (newOperator === null) {
            return;
          }

          handleOperatorChange(newOperator);
        }}
      >
        <SelectTrigger aria-label="Filter operator" size="sm">
          <SelectValue placeholder="Select operator" />
        </SelectTrigger>
        <SelectContent>
          {availableOperators.map((op) => (
            <SelectItem key={op} value={op}>
              {OPERATOR_LABELS[op]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {showValueInput && field && (
        // The value takes the row's remaining width, so field, operator,
        // value and remove share one line wherever there is room.
        <div className="min-w-40 flex-1">
          <FilterValueInput
            field={field}
            operator={condition.operator}
            value={condition.value}
            onChange={onValueChange}
          />
        </div>
      )}

      {showRemove && (
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onRemove}
          aria-label={field ? `Remove ${field.label} filter` : "Remove filter"}
        >
          <Trash2Icon className="size-4" />
        </Button>
      )}
    </div>
  );
}

interface FilterValueInputProps {
  field: FilterFieldDefinition;
  operator: FilterOperator;
  value: FilterValue;
  onChange: (value: FilterValue) => void;
}

function FilterValueInput({
  field,
  operator,
  value,
  onChange,
}: FilterValueInputProps) {
  const isMultiSelect = ["in", "not_in"].includes(operator);

  switch (field.type) {
    case "text": {
      return (
        <FilterTextInput
          field={field}
          operator={operator}
          value={value}
          onChange={onChange}
        />
      );
    }

    case "number": {
      return (
        <FilterNumberInput
          field={field}
          operator={operator}
          value={value}
          onChange={onChange}
        />
      );
    }

    case "currency": {
      return (
        <FilterCurrencyInput
          field={field}
          operator={operator}
          value={value}
          onChange={onChange}
        />
      );
    }

    case "date":
    case "datetime": {
      return (
        <FilterDateInput
          field={field}
          operator={operator}
          value={value}
          onChange={onChange}
        />
      );
    }

    case "select": {
      if (isMultiSelect) {
        return (
          <FilterMultiSelectInput
            field={field}
            operator={operator}
            value={value}
            onChange={onChange}
          />
        );
      }

      return (
        <FilterSelectInput
          field={field}
          operator={operator}
          value={value}
          onChange={onChange}
        />
      );
    }

    case "multi-select": {
      return (
        <FilterMultiSelectInput
          field={field}
          operator={operator}
          value={value}
          onChange={onChange}
        />
      );
    }

    case "boolean": {
      return null;
    }

    default: {
      return (
        <FilterTextInput
          field={field}
          operator={operator}
          value={value}
          onChange={onChange}
        />
      );
    }
  }
}
