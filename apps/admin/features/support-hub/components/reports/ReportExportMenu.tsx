"use client";

import { ownApiDownload } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@asym/ui/components/shadcn/tooltip";
import { Download } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import type { SupportReportSeries } from "../../types";

interface ReportExportItem {
  label: string;
  series: SupportReportSeries;
}

interface ReportExportMenuProps {
  items: ReportExportItem[];
  disabled?: boolean;
  disabledReason?: string;
}

function resolveViewerTimeZone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

    return tz || null;
  } catch {
    return null;
  }
}

export function buildSupportReportExportUrl(
  series: SupportReportSeries,
  format: "csv" | "json",
  timeZone?: string | null,
): string {
  const params = new URLSearchParams({
    slice: series.slice,
    format,
  });

  if (series.request) {
    params.set("from", series.request.range.from);
    params.set("to", series.request.range.to);
    params.set("groupBy", series.request.groupBy);
    params.set("scopeKind", series.request.scope.kind);

    if (series.request.scope.id) {
      params.set("scopeId", series.request.scope.id);
    }

    if (series.request.businessHoursOnly) {
      params.set("businessHoursOnly", "true");
    }
  }

  const resolvedTimeZone =
    timeZone === undefined ? resolveViewerTimeZone() : timeZone;

  if (resolvedTimeZone) {
    params.set("tz", resolvedTimeZone);
  }

  return `/api/admin/support/reports/export?${params.toString()}`;
}

export function ReportExportMenu({
  items,
  disabled = false,
  disabledReason = "The report is still loading.",
}: ReportExportMenuProps) {
  const reasonId = React.useId();
  const available = items.filter((item) => item.series.buckets.length > 0);

  let reason: string | null = null;

  if (disabled) {
    reason = disabledReason;
  } else if (available.length === 0) {
    reason = "No data to export for this range.";
  }

  const handle = (series: SupportReportSeries, format: "csv" | "json") => {
    if (reason) {
      return;
    }

    if (typeof window === "undefined" || typeof document === "undefined") {
      toast.error("Unable to trigger download here.");

      return;
    }

    const url = buildSupportReportExportUrl(series, format);
    const filename = `support-${series.slice}-${series.generatedAt.slice(0, 10)}.${format}`;
    void ownApiDownload(url, { fileName: filename })
      .then(() => toast.success(`Export downloaded (${format.toUpperCase()}).`))
      .catch(() => {
        toast.error("Couldn't export this report. Try again.");
      });
  };

  if (reason) {
    return (
      <>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled
                focusableWhenDisabled
                aria-describedby={reasonId}
              >
                <Download aria-hidden="true" />
                Export
              </Button>
            }
          />
          <TooltipContent>{reason}</TooltipContent>
        </Tooltip>
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      </>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button type="button" variant="outline" size="sm">
            <Download aria-hidden="true" />
            Export
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        {available.flatMap((item) =>
          (["csv", "json"] as const).map((format) => (
            <DropdownMenuItem
              key={item.label + format}
              onClick={() => handle(item.series, format)}
            >
              {item.label} ({format.toUpperCase()})
            </DropdownMenuItem>
          )),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
