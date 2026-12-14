"use client";

import { Checkbox } from "../checkbox";

interface PageRowSelection {
  getIsAllPageRowsSelected: () => boolean;
  getIsSomePageRowsSelected: () => boolean;
  toggleAllPageRowsSelected: (value?: boolean) => void;
}

interface RowSelection {
  getIsSelected: () => boolean;
  toggleSelected: (value?: boolean) => void;
}

interface EligibleRowSelection extends RowSelection {
  getCanSelect: () => boolean;
}

export function SelectAllPageRowsHeader({
  table,
}: {
  table: PageRowSelection;
}) {
  return (
    <Checkbox
      checked={table.getIsAllPageRowsSelected()}
      indeterminate={
        table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected()
      }
      onCheckedChange={(value) => {
        table.toggleAllPageRowsSelected(value);
      }}
      aria-label="Select all"
      className="translate-y-0.5"
    />
  );
}

export function SelectRowCell({ row }: { row: RowSelection }) {
  return (
    <Checkbox
      checked={row.getIsSelected()}
      onCheckedChange={(value) => {
        row.toggleSelected(value);
      }}
      aria-label="Select row"
      className="translate-y-0.5"
      onClick={(event) => {
        event.stopPropagation();
      }}
    />
  );
}

export function SelectEligibleRowCell({ row }: { row: EligibleRowSelection }) {
  return (
    <Checkbox
      checked={row.getIsSelected()}
      onCheckedChange={(value) => {
        row.toggleSelected(value);
      }}
      aria-label="Select row"
      className="translate-y-0.5"
      disabled={!row.getCanSelect()}
      onClick={(event) => {
        event.stopPropagation();
      }}
    />
  );
}
