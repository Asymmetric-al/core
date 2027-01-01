"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";

const COPY = {
  inbox: (limit: string) => ({
    title: `Showing the ${limit} most recently updated conversations`,
    description:
      "Older conversations are not in this list, its search, filters, tabs or totals. Only Unassigned and your own unfinished conversations under Mine are complete.",
  }),
  unassigned: (limit: string) => ({
    title: "Unassigned is complete",
    description: `Mine also has every unfinished conversation of yours. The other tabs and totals show only the ${limit} most recently updated conversations.`,
  }),
  mine: (limit: string) => ({
    title: "Mine: all your unfinished work",
    description: `Resolved ones, the other tabs and the totals show only the ${limit} most recently updated conversations. Unassigned is complete too.`,
  }),
  report: (limit: string) => ({
    title: `This report counts only the ${limit} most recently updated conversations`,
    description:
      "Older conversations are left out of these figures. Export the report to include every conversation in the range.",
  }),
};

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

  const { title, description } = COPY[surface](
    new Intl.NumberFormat("en-US").format(truncatedAt),
  );

  return (
    <Alert variant="warning" role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}
