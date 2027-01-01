"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { LifeBuoy, RotateCcw } from "lucide-react";

import { SetUpAddressLink } from "./address/SetUpAddressLink";

interface SupportInboxEmptyStateProps {
  onResetFilters?: () => void;
  settingsHref?: string;
  /** Primary line. Defaults to a filtered-search wording. */
  title?: string;
  /** Secondary line. Defaults to a filter-tweaking suggestion. */
  description?: string;
}

/**
 * Inbox empty state. The default copy is for filters that match nothing;
 * `SupportInbox` passes an `onResetFilters` that moves focus to the inbox
 * search field (this view unmounts) and then clears every inbox search param
 * at once. For an inbox with no conversations at all the caller overrides
 * the copy and links to inbox settings instead.
 */
export function SupportInboxEmptyState({
  onResetFilters,
  settingsHref,
  title = "No conversations match your filters",
  description = "Adjust the view or the filters above to widen the search.",
}: SupportInboxEmptyStateProps) {
  return (
    <Empty role="status" className="py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <LifeBuoy aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>
          <h3>{title}</h3>
        </EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {settingsHref ? (
          <div className="flex flex-wrap justify-center gap-2">
            <SetUpAddressLink />
            <Link
              href={settingsHref}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Inbox settings
            </Link>
          </div>
        ) : null}
        {onResetFilters ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onResetFilters}
          >
            <RotateCcw aria-hidden="true" />
            Reset filters
          </Button>
        ) : null}
      </EmptyContent>
    </Empty>
  );
}
