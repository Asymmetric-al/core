"use client";

import { motion } from "@asym/lib/motion";
import { Button } from "@asym/ui/components/shadcn/button";
import { Plus, ListTodo, FilterX } from "lucide-react";
import * as React from "react";

interface EmptyStateProps {
  filter: string;
  hasFilters?: boolean;
  onClearFilters?: () => void;
  onCreateTask: () => void;
}

const emptyViewHeadings = new Map([
  ["all", "No tasks yet"],
  ["my_tasks", "No active tasks"],
  ["due_today", "No tasks due today"],
  ["overdue", "No overdue tasks"],
  ["upcoming", "No upcoming tasks"],
  ["completed", "No completed tasks"],
]);

function emptyStateMessage(hasFilters: boolean | undefined, filter: string) {
  if (hasFilters) {
    return "We couldn't find any tasks matching your current filters. Try adjusting your search or clearing filters.";
  }

  if (filter === "all") {
    return "Get started by creating your first task to track partner engagements and follow-ups.";
  }

  return "Choose All to see tasks in other views.";
}

export function EmptyState({
  filter,
  hasFilters,
  onClearFilters,
  onCreateTask,
}: EmptyStateProps) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.98 }}
      className="flex flex-col items-center justify-center py-16 px-4 text-center"
    >
      <div className="size-16 rounded-2xl bg-muted flex items-center justify-center mb-6">
        {hasFilters ? (
          <FilterX className="size-8 text-muted-foreground" />
        ) : (
          <ListTodo className="size-8 text-muted-foreground" />
        )}
      </div>

      <h3 className="text-lg font-semibold text-foreground mb-2">
        {hasFilters
          ? "No matching tasks"
          : (emptyViewHeadings.get(filter) ?? "No tasks in this view")}
      </h3>

      <p className="text-sm text-muted-foreground max-w-sm mb-6">
        {emptyStateMessage(hasFilters, filter)}
      </p>

      <div className="flex items-center gap-3">
        {hasFilters && onClearFilters && (
          <Button variant="outline" onClick={onClearFilters}>
            Clear filters
          </Button>
        )}
        <Button onClick={onCreateTask}>
          <Plus className="mr-2 size-4" />
          New Task
        </Button>
      </div>
    </motion.div>
  );
}
