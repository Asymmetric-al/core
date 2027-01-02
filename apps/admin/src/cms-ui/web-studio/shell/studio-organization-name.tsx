"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { cn } from "@asym/ui/lib/utils";
import { Building2 } from "lucide-react";

import { useWebStudioOrganization } from "./web-studio-document";

export function StudioOrganizationName({
  className,
  compact,
}: {
  className?: string;
  compact?: boolean;
}) {
  const organization = useWebStudioOrganization();

  if (!organization) {
    return null;
  }

  return (
    <p
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-muted-foreground",
        className,
      )}
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5 max-sm:basis-full">
        <Building2 aria-hidden="true" className="size-4 shrink-0" />
        <span
          className={cn(
            "min-w-0",
            compact ? "flex items-center gap-1.5" : "wrap-anywhere",
          )}
        >
          <span className="sr-only">Working in </span>
          <span
            className={
              compact ? "max-w-max shrink-0 grow basis-6 truncate" : undefined
            }
            title={organization.name}
          >
            {organization.name}
          </span>{" "}
          {organization.website ? (
            <>
              <span aria-hidden="true">/</span>{" "}
              <span className="sr-only">Website </span>
              <span
                className={cn(
                  "font-medium text-foreground",
                  compact && "truncate",
                )}
                title={organization.website.label}
              >
                {organization.website.label}
              </span>
            </>
          ) : (
            <span className="shrink-0 font-medium text-foreground">
              No website to edit
            </span>
          )}
        </span>
      </span>
      {organization.website ? <span lang="en">English</span> : null}
      {organization.testSystem === undefined ? null : (
        <Badge variant="outline" className="shrink-0">
          {organization.testSystem ? "Test system" : "Production"}
        </Badge>
      )}
    </p>
  );
}
