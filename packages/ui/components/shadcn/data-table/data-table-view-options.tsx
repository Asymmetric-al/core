"use client";

import { Settings2 } from "lucide-react";

import { cn } from "@asym/ui/lib/utils";

import { Button } from "../button";
import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../dropdown-menu";

import type { RowData, Table } from "./tanstack";

interface DataTableViewOptionsProps<TData extends RowData> {
  table: Table<TData>;
  className?: string;
  disabled?: boolean;
}

export function DataTableViewOptions<TData extends RowData>({
  table,
  className,
  disabled = false,
}: DataTableViewOptionsProps<TData>) {
  const columns = table
    .getAllColumns()
    .filter((column) => column.accessorFn !== undefined && column.getCanHide());

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Toggle columns"
            variant="outline"
            size="sm"
            disabled={disabled}
            className={cn(
              "ml-auto hidden h-9 lg:flex gap-2 rounded-xl",
              className,
            )}
          >
            <Settings2 className="size-4" aria-hidden="true" />
            View
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-48 rounded-xl">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Toggle columns</DropdownMenuLabel>

          <DropdownMenuSeparator />
          {columns.map((column) => {
            const columnMeta = column.columnDef.meta;

            return (
              <DropdownMenuCheckboxItem
                key={column.id}
                className="capitalize rounded-lg"
                checked={column.getIsVisible()}
                onCheckedChange={(value) => {
                  column.toggleVisibility(value);
                }}
              >
                {columnMeta?.label ?? column.id}
              </DropdownMenuCheckboxItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
