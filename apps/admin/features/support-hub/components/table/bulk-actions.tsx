"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@asym/ui/components/shadcn/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Check, Clock, Tag, UserCheck } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { useSupportLabels } from "../../hooks/use-support-labels";
import {
  useAssignSupportConversation,
  useSetSupportConversationStatus,
  useSnoozeSupportConversation,
  useToggleSupportLabel,
} from "../../hooks/use-support-mutations";
import { SUPPORT_AGENT_SETUP_MESSAGE } from "../../lib/agent-setup";
import { describeBulkReport, runBulkMutations } from "../../lib/bulk-mutations";
import type { BulkMutationReport } from "../../lib/bulk-mutations";
import { useCurrentSupportAgentId } from "../../lib/current-agent";
import { LABEL_BADGE_VARIANTS } from "../labels/label-badge-variants";

import type { SupportConversation, SupportLabel } from "../../types";

interface FloatingBarAction {
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  onClick: (rows: SupportConversation[]) => void;
  variant?: "default" | "destructive";
}

interface UseBulkActionsReturn {
  actions: FloatingBarAction[];
  /** Overlays (label popover, etc.) the table view must render once. */
  overlays: React.ReactNode;
}

const HOUR_MS = 60 * 60 * 1000;

function toastBulkReport(
  report: BulkMutationReport,
  successMessage: string,
  failureMessage: string,
) {
  const said = describeBulkReport(report, successMessage, failureMessage);

  if (said) {
    toast[said.tone](said.message);
  }
}

/**
 * Bulk actions for the table's selection bar (`DataGridSelectionBar` in
 * `SupportTableView`). Each action runs one support mutation per selected
 * row through `runBulkMutations`; every mutation invalidates the support
 * query cache, so the table and board refresh together.
 *
 * "Add label..." first opens a dialog so the agent picks a label before any
 * mutation fires.
 */
export function useSupportBulkActions(): UseBulkActionsReturn {
  const currentAgentId = useCurrentSupportAgentId();
  const setStatus = useSetSupportConversationStatus();
  const snooze = useSnoozeSupportConversation();
  const assign = useAssignSupportConversation();
  const toggleLabel = useToggleSupportLabel();
  const { data: labels } = useSupportLabels();

  const [pendingLabelRows, setPendingLabelRows] = React.useState<
    SupportConversation[]
  >([]);

  const isLabelDialogOpen = pendingLabelRows.length > 0;

  const closeLabelDialog = () => setPendingLabelRows([]);

  const applyLabel = async (label: SupportLabel) => {
    const rows = pendingLabelRows;
    closeLabelDialog();

    if (rows.length === 0) {
      return;
    }

    const report = await runBulkMutations(rows, async (row) => {
      await toggleLabel.mutateAsync({
        conversationId: row.id,
        labelId: label.id,
        mode: "add",
      });
    });

    toastBulkReport(
      report,
      rows.length === 1
        ? `Added "${label.name}" to 1 conversation.`
        : `Added "${label.name}" to ${rows.length} conversations.`,
      `Could not apply "${label.name}" to every conversation.`,
    );
  };

  const actions: FloatingBarAction[] = [
    {
      label: "Mark resolved",
      icon: Check,
      onClick: (rows) => {
        runBulkMutations(rows, async (row) => {
          await setStatus.mutateAsync({
            conversationId: row.id,
            status: "resolved",
          });
        })
          .then((report) =>
            toastBulkReport(
              report,
              rows.length === 1
                ? "Marked 1 conversation resolved."
                : `Marked ${rows.length} conversations resolved.`,
              "Could not mark every conversation resolved.",
            ),
          )
          .catch(globalThis.reportError);
      },
    },
    {
      label: "Mark pending",
      icon: Clock,
      onClick: (rows) => {
        runBulkMutations(rows, async (row) => {
          await setStatus.mutateAsync({
            conversationId: row.id,
            status: "pending",
          });
        })
          .then((report) =>
            toastBulkReport(
              report,
              rows.length === 1
                ? "Marked 1 conversation pending."
                : `Marked ${rows.length} conversations pending.`,
              "Could not mark every conversation pending.",
            ),
          )
          .catch(globalThis.reportError);
      },
    },
    {
      label: "Snooze 24h",
      icon: Clock,
      onClick: (rows) => {
        const snoozedUntil = new Date(Date.now() + 24 * HOUR_MS).toISOString();
        runBulkMutations(rows, async (row) => {
          await snooze.mutateAsync({
            conversationId: row.id,
            snoozedUntil,
          });
        })
          .then((report) =>
            toastBulkReport(
              report,
              rows.length === 1
                ? "Snoozed 1 conversation for 24h."
                : `Snoozed ${rows.length} conversations for 24h.`,
              "Could not snooze every conversation.",
            ),
          )
          .catch(globalThis.reportError);
      },
    },
    {
      label: "Assign to me",
      icon: UserCheck,
      onClick: (rows) => {
        if (!currentAgentId) {
          toast.error(SUPPORT_AGENT_SETUP_MESSAGE);

          return;
        }

        runBulkMutations(rows, async (row) => {
          await assign.mutateAsync({
            conversationId: row.id,
            assigneeAgentId: currentAgentId,
            expectedAssigneeAgentId: null,
          });
        })
          .then((report) =>
            toastBulkReport(
              report,
              rows.length === 1
                ? "Assigned 1 conversation to you."
                : `Assigned ${rows.length} conversations to you.`,
              "Could not assign every conversation.",
            ),
          )
          .catch(globalThis.reportError);
      },
    },
    {
      label: "Add label...",
      icon: Tag,
      onClick: (rows) => {
        if (rows.length === 0) {
          return;
        }

        setPendingLabelRows(rows);
      },
    },
  ];

  const overlays = (
    <Dialog
      open={isLabelDialogOpen}
      onOpenChange={(open) => {
        if (!open) {
          closeLabelDialog();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a label</DialogTitle>
          <DialogDescription>
            Apply a label to{" "}
            <span className="font-medium">{pendingLabelRows.length}</span>{" "}
            selected conversation
            {pendingLabelRows.length === 1 ? "" : "s"}.
          </DialogDescription>
        </DialogHeader>
        <Command>
          <CommandInput placeholder="Search labels..." />
          <CommandList>
            <CommandEmpty>No labels.</CommandEmpty>
            <CommandGroup>
              {labels.map((label) => (
                <CommandItem
                  key={label.id}
                  value={label.slug}
                  onSelect={() => {
                    applyLabel(label).catch(globalThis.reportError);
                  }}
                >
                  <Badge variant={LABEL_BADGE_VARIANTS[label.tone]}>
                    {label.name}
                  </Badge>
                  {label.description ? (
                    <span className="truncate text-xs text-muted-foreground">
                      {label.description}
                    </span>
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={closeLabelDialog}
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { actions, overlays };
}
