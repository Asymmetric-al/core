"use client";

import { TrendingUp, TrendingDown, AlertCircle, Inbox } from "lucide-react";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { isEmptyNode } from "../../lib/react-node";
import { Badge } from "../shadcn/badge";
import { Button } from "../shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardFooter,
  CardAction,
} from "../shadcn/card";
import { Skeleton } from "../shadcn/skeleton";

// --- ChartCard ---

interface ChartCardProps extends React.ComponentProps<typeof Card> {
  title: string;
  description?: string;
  /**
   * A sentence or two that says what the chart shows, for people who cannot
   * see it. Read out with the chart; visually hidden.
   */
  summary?: React.ReactNode;
  /**
   * A visible caveat when the chart does not show the whole picture, such as
   * a capped or partial data set. Never chart partial data without one.
   */
  note?: React.ReactNode;
  /** Makes the title a heading at this level; omit to keep it plain text. */
  headingLevel?: 2 | 3 | 4;
  /** Shows a "Try again" button in the error state. */
  onRetry?: () => void;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  isLoading?: boolean;
  isEmpty?: boolean;
  isError?: boolean;
  errorTitle?: string;
  errorMessage?: string;
  emptyMessage?: string;
  emptyCTA?: React.ReactNode;
  children: React.ReactNode;
}

export function ChartCard({
  title,
  description,
  summary,
  note,
  headingLevel,
  onRetry,
  actions,
  footer,
  isLoading,
  isEmpty,
  isError,
  errorTitle = "The chart could not load",
  errorMessage,
  emptyMessage = "No data to show yet.",
  emptyCTA,
  children,
  className,
  ...props
}: ChartCardProps) {
  const titleId = React.useId();
  const summaryId = React.useId();
  const noteId = React.useId();
  const hasActions = !isEmptyNode(actions);

  const describedBy =
    [isEmptyNode(summary) ? null : summaryId, isEmptyNode(note) ? null : noteId]
      .filter(Boolean)
      .join(" ") || undefined;

  let content: React.ReactNode;

  if (isLoading) {
    content = (
      <div className="space-y-2" role="status" aria-atomic="true">
        <span className="sr-only">Loading {title}</span>
        <Skeleton className="h-50 w-full rounded-lg" />
        <div className="flex justify-between">
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-4 w-12" />
        </div>
      </div>
    );
  } else if (isError) {
    content = (
      <div
        role="alert"
        className="flex flex-col items-center justify-center py-10 text-center animate-in fade-in zoom-in-95 duration-300"
      >
        <div className="bg-destructive/10 p-3 rounded-full mb-3">
          <AlertCircle className="size-6 text-destructive" />
        </div>
        <h3 className="text-sm font-semibold text-foreground mb-1">
          {errorTitle}
        </h3>
        {errorMessage && (
          <p className="text-xs text-muted-foreground max-w-50">
            {errorMessage}
          </p>
        )}
        {onRetry && (
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={onRetry}
          >
            Try again
          </Button>
        )}
      </div>
    );
  } else if (isEmpty) {
    content = (
      <div
        role="status"
        aria-atomic="true"
        className="flex flex-col items-center justify-center py-10 text-center animate-in fade-in zoom-in-95 duration-300"
      >
        <div className="bg-muted p-3 rounded-full mb-3">
          <Inbox className="size-6 text-muted-foreground" />
        </div>
        <p className="text-xs text-muted-foreground mb-4">{emptyMessage}</p>
        {emptyCTA}
      </div>
    );
  } else {
    content = (
      <figure
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        className="flex size-full flex-col gap-3 animate-in fade-in duration-300"
      >
        {children}
        {isEmptyNode(summary) ? null : (
          <figcaption id={summaryId} className="sr-only">
            {summary}
          </figcaption>
        )}
        {isEmptyNode(note) ? null : (
          <p id={noteId} className="text-xs text-muted-foreground">
            {note}
          </p>
        )}
      </figure>
    );
  }

  return (
    <Card className={cn("overflow-hidden", className)} {...props}>
      <CardHeader
        className={
          hasActions
            ? "has-data-[slot=card-action]:grid-cols-[1fr_auto]"
            : undefined
        }
      >
        <div className="space-y-1">
          <CardTitle
            id={titleId}
            role={headingLevel ? "heading" : undefined}
            aria-level={headingLevel}
          >
            {title}
          </CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </div>
        {hasActions ? <CardAction>{actions}</CardAction> : null}
      </CardHeader>
      <CardContent className="min-h-50 flex flex-col justify-center">
        {content}
      </CardContent>
      {isEmptyNode(footer) ? null : (
        <CardFooter className="border-t bg-muted/5 py-3">{footer}</CardFooter>
      )}
    </Card>
  );
}

// --- KpiTile ---

interface KpiTileProps {
  label: string;
  value: string | number;
  subtitle?: string;
  icon?: React.ElementType;
  delta?: {
    value: string | number;
    trend: "up" | "down" | "neutral";
    label?: string;
  };
  isLoading?: boolean;
  isError?: boolean;
  isEmpty?: boolean;
  className?: string;
}

type KpiDeltaTrend = NonNullable<KpiTileProps["delta"]>["trend"];

function kpiDeltaBadgeClass(trend: KpiDeltaTrend): string {
  switch (trend) {
    case "up": {
      return "bg-success/10 text-success";
    }

    case "down": {
      return "bg-destructive/10 text-destructive";
    }

    case "neutral": {
      return "bg-muted text-muted-foreground";
    }

    default: {
      const _exhaustive: never = trend;

      return _exhaustive;
    }
  }
}

function KpiTileLoading({ className }: { className?: string }) {
  return (
    <Card className={cn("p-6", className)}>
      <div className="flex items-center justify-between mb-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="size-8 rounded-lg" />
      </div>
      <Skeleton className="h-8 w-32 mb-2" />
      <Skeleton className="h-4 w-40" />
    </Card>
  );
}

function KpiTileDeltaBadge({
  delta,
}: {
  delta: NonNullable<KpiTileProps["delta"]>;
}) {
  return (
    <Badge
      variant="secondary"
      className={cn(
        "h-5 px-1.5 text-xs font-semibold border-none",
        kpiDeltaBadgeClass(delta.trend),
      )}
    >
      {delta.trend === "up" && <TrendingUp className="mr-1 size-3" />}
      {delta.trend === "down" && <TrendingDown className="mr-1 size-3" />}
      {delta.value}
    </Badge>
  );
}

export function KpiTile({
  label,
  value,
  subtitle,
  icon: Icon,
  delta,
  isLoading,
  isError,
  isEmpty,
  className,
}: KpiTileProps) {
  if (isLoading) {
    return <KpiTileLoading className={className} />;
  }

  return (
    <Card
      className={cn(
        "group relative overflow-hidden transition-colors hover:border-border",
        className,
      )}
    >
      <CardContent className="p-6">
        <div className="flex items-start justify-between">
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {label}
            </p>
            <div className="flex items-baseline gap-2">
              <h3 className="text-2xl font-semibold tracking-tight text-foreground">
                {isEmpty ? "--" : value}
              </h3>
              {delta && !isEmpty && <KpiTileDeltaBadge delta={delta} />}
            </div>
            {(subtitle || (delta?.label && !isEmpty)) && (
              <p className="text-xs text-muted-foreground font-medium">
                {subtitle}{" "}
                {delta?.label && (
                  <span className="opacity-70">{delta.label}</span>
                )}
              </p>
            )}
          </div>
          {Icon === undefined ? null : (
            <div className="bg-muted border-border/60 rounded-xl border p-2 transition-colors group-hover:bg-accent">
              <Icon className="text-muted-foreground size-5" />
            </div>
          )}
        </div>
        {isError && (
          <div className="bg-background/80 absolute inset-0 flex items-center justify-center p-4 text-center backdrop-blur-[1px]">
            <div className="flex items-center gap-2 text-destructive">
              <AlertCircle className="size-4" />
              <span className="text-xs font-semibold">Error loading data</span>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
