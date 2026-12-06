"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { useQuery } from "@tanstack/react-query";

import { ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY } from "./contribution-detail-query";

type ReceiptFileFieldState =
  | {
      state: "ready";
      receiptNumber: number;
      factsVersion: number;
      byteSize: number;
    }
  | {
      state: "pending";
      reason: string;
      receiptNumber: number;
      factsVersion: number;
    }
  | { state: "none" }
  | { state: "forbidden" };

const PENDING_LINES: Readonly<Record<string, string>> = {
  awaiting_render:
    "In the queue: files are made every 30 minutes, ten at a time. Reopen the gift to check.",
  renderer_not_configured: "Not made: PDF rendering is not turned on yet.",
  render_failed:
    "Not made: rendering failed three times and will not retry on its own.",
  template_unknown: "Not made: its receipt template is not known.",
};

const NO_RECEIPT_LINE = "No receipt for this gift.";
const FORBIDDEN_LINE = "You can't download receipt files.";
const READ_FAILED_LINE = "Couldn't check the receipt file.";

export function receiptFileStateUrl(contributionId: string): string {
  return `/api/admin/contributions/${encodeURIComponent(
    contributionId,
  )}/receipt-file`;
}

export function receiptFilePdfUrl(contributionId: string): string {
  return `${receiptFileStateUrl(contributionId)}/pdf`;
}

async function fetchReceiptFileState(
  contributionId: string,
): Promise<ReceiptFileFieldState> {
  const response = await ownApiFetch(receiptFileStateUrl(contributionId), {
    headers: { accept: "application/json" },
  });
  if (response.status === 404) return { state: "none" };
  if (response.status === 403) return { state: "forbidden" };
  if (!response.ok) throw new Error(READ_FAILED_LINE);
  return (await response.json()) as ReceiptFileFieldState;
}

function pendingLine(state: ReceiptFileFieldState): string {
  if (state.state === "none") return NO_RECEIPT_LINE;
  if (state.state === "forbidden") return FORBIDDEN_LINE;
  if (state.state === "pending") {
    return PENDING_LINES[state.reason] ?? PENDING_LINES.awaiting_render!;
  }
  return READ_FAILED_LINE;
}

export function ReceiptFileField({
  contributionId,
}: {
  contributionId: string;
}) {
  const { download, buttonProps } = useOwnApiDownload();
  const query = useQuery({
    queryKey: [
      ...ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY,
      contributionId,
      "receipt-file",
    ],
    queryFn: () => fetchReceiptFileState(contributionId),
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 30_000,
  });

  if (query.isPending) {
    return <Skeleton className="h-8 w-28" />;
  }

  if (query.isError) {
    return <span className="text-muted-foreground">{READ_FAILED_LINE}</span>;
  }

  if (query.data.state === "ready") {
    return (
      <Button
        variant="outline"
        size="sm"
        {...buttonProps}
        onClick={() => void download(receiptFilePdfUrl(contributionId))}
      >
        Download PDF
      </Button>
    );
  }

  return (
    <span className="text-muted-foreground">{pendingLine(query.data)}</span>
  );
}
