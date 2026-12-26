"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import type { LocaleFormatters } from "@asym/lib/hooks/use-locale-format";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { Checkbox } from "../checkbox";
import { Input } from "../input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../select";

import { isNumeric, isText } from "../../../lib/guards";
import { isFalsyRowFieldValue, rowFieldText } from "../data-table/row-field";

import type {
  DataGridCellType,
  DataGridCellValue,
  DataGridColumnOption,
} from "./types";

interface DataGridCellProps {
  label: string;
  value: DataGridCellValue;
  cellType: DataGridCellType;
  isEditing: boolean;
  isSelected: boolean;
  options?: DataGridColumnOption[];
  required?: boolean | undefined;
  validate?: ((value: DataGridCellValue) => boolean | string) | undefined;
  placeholder?: string;
  onChange: (value: DataGridCellValue) => void;
  onStartEdit: () => void;
  onEndEdit: () => void;
  className?: string;
}

function formatDataGridDisplayValue(
  cellType: DataGridCellType,
  value: DataGridCellValue,
  localeFormat: LocaleFormatters,
): string {
  switch (cellType) {
    case "number": {
      return isNumeric(value) ? value.toLocaleString() : rowFieldText(value);
    }

    case "date": {
      return isFalsyRowFieldValue(value)
        ? rowFieldText(value)
        : localeFormat.formatDate(rowFieldText(value));
    }

    case "text":
    case "select":
    case "checkbox":
    case "file":
    case "readonly": {
      return rowFieldText(value);
    }

    default: {
      const _exhaustive: never = cellType;

      return _exhaustive;
    }
  }
}

function dataGridInputType(
  cellType: DataGridCellType,
): "number" | "date" | "text" {
  switch (cellType) {
    case "number": {
      return "number";
    }

    case "date": {
      return "date";
    }

    case "text":
    case "select":
    case "checkbox":
    case "file":
    case "readonly": {
      return "text";
    }

    default: {
      const _exhaustive: never = cellType;

      return _exhaustive;
    }
  }
}

function DataGridReadonlyCell({
  value,
  className,
}: {
  value: DataGridCellValue;
  className: string;
}) {
  return (
    <div className={cn(className, "cursor-default select-none")}>
      {rowFieldText(value)}
    </div>
  );
}

function DataGridCheckboxCell({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: DataGridCellValue;
  onChange: (value: DataGridCellValue) => void;
  className: string;
}) {
  return (
    <div className={cn(className, "flex items-center justify-center")}>
      <Checkbox
        aria-label={label}
        checked={Boolean(value)}
        onCheckedChange={(checked) => onChange(checked)}
      />
    </div>
  );
}

function DataGridSelectCell({
  label,
  value,
  options,
  placeholder,
  isEditing,
  onChange,
  onStartEdit,
  onEndEdit,
  className,
}: {
  label: string;
  value: DataGridCellValue;
  options: DataGridColumnOption[];
  placeholder?: string;
  isEditing: boolean;
  onChange: (value: DataGridCellValue) => void;
  onStartEdit: () => void;
  onEndEdit: () => void;
  className: string;
}) {
  if (!isEditing) {
    const selectedOption = options.find((opt) => opt.value === value);

    return (
      <div
        role="presentation"
        className={cn(className, "block cursor-pointer text-left")}
        onClick={onStartEdit}
        onDoubleClick={onStartEdit}
      >
        {selectedOption?.label ?? rowFieldText(value)}
      </div>
    );
  }

  return (
    <Select
      items={options.map((option) => ({
        value: option.value,
        label: option.label,
      }))}
      value={rowFieldText(value)}
      onValueChange={(val) => {
        if (val === null) {
          return;
        }

        onChange(val);
        onEndEdit();
      }}
      open={isEditing}
      onOpenChange={(open) => {
        if (!open) {
          onEndEdit();
        }
      }}
    >
      <SelectTrigger
        aria-label={label}
        className={cn(className, "border-0 h-full")}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className="rounded-xl">
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className="rounded-lg"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DataGridDisplayCell({
  value,
  cellType,
  isSelected,
  onStartEdit,
  className,
}: {
  value: DataGridCellValue;
  cellType: DataGridCellType;
  isSelected: boolean;
  onStartEdit: () => void;
  className: string;
}) {
  const localeFormat = useLocaleFormat();

  return (
    <div
      role="presentation"
      className={cn(className, "block cursor-cell truncate text-left")}
      onDoubleClick={onStartEdit}
      onClick={isSelected ? onStartEdit : undefined}
    >
      {formatDataGridDisplayValue(cellType, value, localeFormat)}
    </div>
  );
}

export function dataGridValidation(
  value: DataGridCellValue,
  required?: boolean,
  validate?: (value: DataGridCellValue) => boolean | string,
): string | undefined {
  if (required && !rowFieldText(value).trim()) {
    return "A value is required.";
  }

  const result = validate?.(value);

  if (isText(result)) {
    return result;
  }

  return result === false ? "Check this value." : undefined;
}

function DataGridEditingInput({
  label,
  value,
  cellType,
  placeholder,
  onChange,
  onEndEdit,
  className,
  required,
  validate,
}: Omit<DataGridCellProps, "isSelected" | "isEditing" | "onStartEdit">) {
  const [draft, setDraft] = React.useState(rowFieldText(value));
  const [problem, setProblem] = React.useState<string>();
  const problemId = React.useId();
  const done = React.useRef(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const finish = (cancel: boolean, focus: boolean) => {
    if (done.current) {
      return;
    }

    const next = cellType === "number" && draft !== "" ? Number(draft) : draft;

    const invalid = cancel
      ? undefined
      : dataGridValidation(next, required, validate);

    if (invalid) {
      setProblem(invalid);

      return;
    }

    done.current = true;
    const cell = inputRef.current?.closest<HTMLElement>('[role="gridcell"]');

    if (!cancel && draft !== rowFieldText(value)) {
      onChange(next);
    }

    onEndEdit();

    if (focus) {
      cell?.focus();
    }
  };

  return (
    <>
      <Input
        aria-label={label}
        ref={inputRef}
        type={dataGridInputType(cellType)}
        value={draft}
        aria-invalid={problem !== undefined}
        aria-describedby={problem ? problemId : undefined}
        required={required}
        onChange={(event) => {
          setDraft(event.target.value);
          setProblem(undefined);
        }}
        onBlur={() => finish(false, false)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return;
          }

          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            finish(event.key === "Escape", true);
          }
        }}
        placeholder={placeholder}
        className={cn(
          className,
          "rounded-none bg-background",
          "focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-0",
        )}
      />
      {problem ? (
        <span
          role="alert"
          id={problemId}
          className="absolute z-10 block rounded-md border bg-popover px-2 py-1 text-sm text-destructive"
        >
          {problem}
        </span>
      ) : null}
    </>
  );
}

export function DataGridCell({
  label,
  required,
  validate,
  value,
  cellType,
  isEditing,
  isSelected,
  options,
  placeholder,
  onChange,
  onStartEdit,
  onEndEdit,
  className,
}: DataGridCellProps) {
  const cellClassName = cn(
    "h-full w-full px-3 py-2 text-sm border-0 outline-none",
    "focus:ring-2 focus:ring-primary focus:ring-inset",
    isSelected && "bg-primary/5 ring-2 ring-primary/30 ring-inset",
    className,
  );

  if (cellType === "readonly") {
    return <DataGridReadonlyCell value={value} className={cellClassName} />;
  }

  if (cellType === "checkbox") {
    return (
      <DataGridCheckboxCell
        label={label}
        value={value}
        onChange={onChange}
        className={cellClassName}
      />
    );
  }

  if (cellType === "select" && options) {
    return (
      <DataGridSelectCell
        label={label}
        value={value}
        options={options}
        placeholder={placeholder}
        isEditing={isEditing}
        onChange={onChange}
        onStartEdit={onStartEdit}
        onEndEdit={onEndEdit}
        className={cellClassName}
      />
    );
  }

  if (!isEditing) {
    return (
      <DataGridDisplayCell
        value={value}
        cellType={cellType}
        isSelected={isSelected}
        onStartEdit={onStartEdit}
        className={cellClassName}
      />
    );
  }

  return (
    <DataGridEditingInput
      required={required}
      validate={validate}
      label={label}
      value={value}
      cellType={cellType}
      placeholder={placeholder}
      onChange={onChange}
      onEndEdit={onEndEdit}
      className={cellClassName}
    />
  );
}
