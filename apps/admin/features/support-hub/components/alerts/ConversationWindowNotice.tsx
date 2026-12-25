"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";

const COPY = {
  inbox: {
    title: (limit: string) =>
      `Showing the ${limit} most recently updated conversations`,
    description:
      "Older conversations are not in this list, its search, filters, tabs or totals.",
  },
  report: {
    title: (limit: string) =>
      `This report counts only the ${limit} most recently updated conversations`,
    description:
      "Older conversations are left out of these figures. Export the report to include every conversation in the range.",
  },
} as const;

export function ConversationWindowNotice({
  truncatedAt,
  surface,
}: {
  truncatedAt: number | null;
  surface: keyof typeof COPY;
}) {
  if (truncatedAt === null) {
    return null;
  }

  const copy = COPY[surface];
  const limit = new Intl.NumberFormat("en-US").format(truncatedAt);

  return (
    <Alert variant="warning" role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{copy.title(limit)}</AlertTitle>
      <AlertDescription>{copy.description}</AlertDescription>
    </Alert>
  );
}
