"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@asym/ui/components/shadcn/card";
import { cn } from "@asym/ui/lib/utils";
import * as React from "react";

interface SettingsPanelProps {
  title: string;
  description?: string;
  actions?: React.ReactElement;
  children: React.ReactNode;
  className?: string;
}

/**
 * Card-shaped panel primitive used across the support settings screens. Keeps
 * the Maia density consistent (bordered card, soft shadow, tight header).
 */
export function SettingsPanel({
  title,
  description,
  actions,
  children,
  className,
}: SettingsPanelProps) {
  const titleId = React.useId();

  return (
    <div className="@container/settings-panel min-w-0">
      <Card
        role="region"
        aria-labelledby={titleId}
        className={cn("min-w-0", className)}
      >
        <CardHeader className="flex flex-col gap-2 @lg/settings-panel:flex-row @lg/settings-panel:items-start @lg/settings-panel:justify-between">
          <div className="min-w-0 space-y-1 wrap-anywhere">
            <h2
              id={titleId}
              className="text-base font-semibold text-foreground"
            >
              {title}
            </h2>
            {description ? (
              <CardDescription>{description}</CardDescription>
            ) : null}
          </div>
          {actions ? (
            <div className="flex flex-wrap items-center gap-2">{actions}</div>
          ) : null}
        </CardHeader>
        <CardContent>
          <div className="flex min-w-0 flex-col gap-4 wrap-anywhere [&_[data-slot=item-title]]:max-w-full [&_[data-slot=item-title]]:flex-wrap [&_[data-slot=item-description]]:line-clamp-none @max-md/settings-panel:[&_[data-slot=item-actions]]:basis-full @max-md/settings-panel:[&_[data-slot=item-actions]]:justify-end">
            {children}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
