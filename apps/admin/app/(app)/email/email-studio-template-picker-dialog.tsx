"use client";

import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { ChevronRight, FolderOpen } from "lucide-react";

import type { EmailTemplateListEntry } from "./email-studio-types";

export interface EmailStudioTemplatePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: EmailTemplateListEntry[];
  isLoading: boolean;
  isError: boolean;
  refreshFailed?: boolean;
  onRetry: () => void;
  onSelect: (template: EmailTemplateListEntry) => void;
}

export function EmailStudioTemplatePickerDialog({
  open,
  onOpenChange,
  templates,
  isLoading,
  isError,
  refreshFailed,
  onRetry,
  onSelect,
}: EmailStudioTemplatePickerDialogProps) {
  let content: React.ReactNode;

  if (isError) {
    content = (
      <Alert variant="destructive">
        <AlertDescription>
          Templates couldn’t be loaded. Try again.
        </AlertDescription>
        <Button variant="outline" onClick={onRetry}>
          Try again
        </Button>
      </Alert>
    );
  } else if (isLoading) {
    content = (
      <div role="status" className="space-y-2">
        <span className="sr-only">Loading templates…</span>
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    );
  } else if (templates.length === 0) {
    content = (
      <Empty className="py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderOpen />
          </EmptyMedia>
          <EmptyTitle>No saved templates yet</EmptyTitle>
          <EmptyDescription>
            Save an email template in this studio to open it here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else {
    content = (
      <ul className="flex max-h-90 flex-col overflow-y-auto">
        {templates.map((template) => (
          <li key={template.id} className="flex">
            <Item
              render={(props) => (
                <button
                  {...props}
                  type="button"
                  onClick={() => onSelect(template)}
                />
              )}
              size="sm"
              className="w-full"
            >
              <ItemMedia variant="icon">
                <FolderOpen />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="truncate">{template.name}</ItemTitle>
                <ItemDescription>
                  {template.builder === "react_email"
                    ? "Editable template"
                    : "Older template (read-only)"}{" "}
                  · Version {template.version}
                </ItemDescription>
              </ItemContent>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Item>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable className="sm:max-w-140">
        <DialogHeader>
          <DialogTitle>Open template</DialogTitle>
          <DialogDescription>
            Choose a saved email template to load into the editor.
          </DialogDescription>
        </DialogHeader>
        {refreshFailed ? (
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: "Couldn’t refresh email templates",
              message: "This is the last loaded list. It may be out of date.",
              onRetry,
            }}
          />
        ) : null}
        {content}
      </DialogContent>
    </Dialog>
  );
}
