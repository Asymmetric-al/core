"use client";

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import * as React from "react";

interface SupportEmptySectionProps {
  icon?: React.ReactElement;
  title: string;
  description?: string;
  action?: React.ReactElement;
  className?: string;
}

/**
 * Empty state for the support settings lists.
 */
export function SupportEmptySection({
  icon,
  title,
  description,
  action,
  className,
}: SupportEmptySectionProps) {
  return (
    <Empty className={className}>
      <EmptyHeader>
        {icon ? (
          <EmptyMedia variant="icon" aria-hidden="true">
            {icon}
          </EmptyMedia>
        ) : null}
        <EmptyTitle>{title}</EmptyTitle>
        {description ? (
          <EmptyDescription>{description}</EmptyDescription>
        ) : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
