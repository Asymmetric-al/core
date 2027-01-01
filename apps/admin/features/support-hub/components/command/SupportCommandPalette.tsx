"use client";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@asym/ui/components/shadcn/command";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Folder,
  Inbox,
  LayoutGrid,
  TableProperties,
  Shuffle,
  UserCheck,
  UserX,
  Wand2,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { InboxShortcutHints } from "./InboxShortcutHints";
import { useSupportCommandPalette } from "./use-support-command-palette";
import { useSupportConversations } from "../../hooks/use-support-conversations";
import { useSupportMacros } from "../../hooks/use-support-macros";
import {
  useApplyRoundRobinAssignment,
  useAssignSupportConversation,
  useRunSupportMacro,
  useSetSupportConversationStatus,
  useSnoozeSupportConversation,
} from "../../hooks/use-support-mutations";
import { useSupportSavedViews } from "../../hooks/use-support-saved-views";
import { SUPPORT_AGENT_SETUP_MESSAGE } from "../../lib/agent-setup";
import { toastSupportWriteFailure } from "../../lib/api-client";
import { useCurrentSupportAgentId } from "../../lib/current-agent";
import { macroNeedsComposerInsert } from "../../lib/macro-runner";
import { useSupportInboxState } from "../../lib/route-state";
import { savedViewState } from "../../lib/saved-view-links";

import type {
  SupportConversation,
  SupportInboxRouteState,
  SupportMacro,
  SupportSavedView,
} from "../../types";

const HOUR_MS = 60 * 60 * 1000;

async function settleWrite(write: Promise<unknown>, fallback: string) {
  try {
    await write;
  } catch (error) {
    toastSupportWriteFailure(error, fallback);
  }
}

/**
 * Inbox-scoped command palette. Opens and closes with Ctrl/Command K (wired
 * through `useInboxShortcuts`). Groups:
 *
 *   1. Navigation   — switch view tab or layout
 *   2. Conversation — the selected conversation's status, snooze,
 *                     assignment and round-robin actions
 *   3. Macros       — run a saved macro on the selected conversation
 *   4. Saved views  — apply a saved view's filters
 *
 * It adds no window listener, so it never competes with Mission Control's
 * global search shortcut.
 */
export function SupportCommandPalette({
  openConversation,
  searchRef,
}: {
  openConversation?: SupportConversation;
  searchRef?: React.Ref<HTMLInputElement>;
}) {
  const palette = useSupportCommandPalette();
  const { state, setState } = useSupportInboxState();
  const conversations = useSupportConversations();
  const { data: macros } = useSupportMacros();
  const { data: savedViews } = useSupportSavedViews();
  const currentAgentId = useCurrentSupportAgentId();
  const setStatus = useSetSupportConversationStatus();
  const snooze = useSnoozeSupportConversation();
  const assign = useAssignSupportConversation();
  const runMacro = useRunSupportMacro();
  const roundRobin = useApplyRoundRobinAssignment();

  const selectedConversation = React.useMemo(() => {
    const id = state.selectedConversationId;

    if (!id) {
      return null;
    }

    return (
      conversations.data.find((row) => row.id === id) ??
      openConversation ??
      null
    );
  }, [conversations.data, openConversation, state.selectedConversationId]);

  const assigneeAgentId = selectedConversation?.assignee?.id ?? null;
  const [wasOpen, setWasOpen] = React.useState(palette.isOpen);

  const [expectedAssigneeAgentId, setExpectedAssigneeAgentId] =
    React.useState(assigneeAgentId);

  if (wasOpen !== palette.isOpen) {
    setWasOpen(palette.isOpen);
    setExpectedAssigneeAgentId(assigneeAgentId);
  }

  const close = palette.close;

  const wrap = React.useCallback(
    <T,>(action: () => T) => {
      const result = action();
      close();

      return result;
    },
    [close],
  );

  const handleSelectView = (view: SupportInboxRouteState["view"]) => {
    wrap(() => setState({ view }));
  };

  const handleToggleLayout = () => {
    wrap(() =>
      setState({ layout: state.layout === "board" ? "table" : "board" }),
    );
  };

  const handleApplySavedView = (view: SupportSavedView) => {
    wrap(() => {
      setState(savedViewState(view.filter));
      toast.success(`Applied "${view.name}".`);
    });
  };

  const ensureSelected = () => {
    if (!selectedConversation) {
      toast.info("Pick a conversation first.");

      return null;
    }

    return selectedConversation;
  };

  const handleStatus = async (status: "open" | "pending" | "resolved") => {
    const target = ensureSelected();

    if (!target) {
      return;
    }

    close();
    await settleWrite(
      setStatus.mutateAsync({ conversationId: target.id, status }),
      "Couldn’t update the conversation. Try again.",
    );
  };

  const handleSnooze = async (hours: number) => {
    const target = ensureSelected();

    if (!target) {
      return;
    }

    close();
    await settleWrite(
      snooze.mutateAsync({
        conversationId: target.id,
        snoozedUntil: new Date(Date.now() + hours * HOUR_MS).toISOString(),
      }),
      "Couldn’t snooze the conversation. Try again.",
    );
  };

  const handleAssignSelf = async () => {
    const target = ensureSelected();

    if (!target) {
      return;
    }

    if (!currentAgentId) {
      toast.error(SUPPORT_AGENT_SETUP_MESSAGE);

      return;
    }

    close();
    await settleWrite(
      assign.mutateAsync({
        conversationId: target.id,
        assigneeAgentId: currentAgentId,
        expectedAssigneeAgentId,
      }),
      "Couldn’t assign the conversation. Try again.",
    );
  };

  const handleUnassign = async () => {
    const target = ensureSelected();

    if (!target) {
      return;
    }

    close();
    await settleWrite(
      assign.mutateAsync({
        conversationId: target.id,
        assigneeAgentId: null,
        expectedAssigneeAgentId,
      }),
      "Couldn’t unassign the conversation. Try again.",
    );
  };

  const handleRoundRobin = async () => {
    const target = ensureSelected();

    if (!target) {
      return;
    }

    close();

    try {
      const next = await roundRobin.mutateAsync({
        conversationId: target.id,
        authorAgentId: currentAgentId ?? undefined,
        expectedAssigneeAgentId,
      });

      if (!next) {
        toast.info("No other agent is available.");
      }
    } catch (error) {
      toastSupportWriteFailure(
        error,
        "Couldn’t assign the conversation. Try again.",
      );
    }
  };

  const handleRunMacro = async (macro: SupportMacro) => {
    const target = ensureSelected();

    if (!target) {
      return;
    }

    if (!currentAgentId) {
      toast.error(SUPPORT_AGENT_SETUP_MESSAGE);

      return;
    }

    if (macroNeedsComposerInsert(macro)) {
      toast.error("Open the reply composer to insert canned responses.");

      return;
    }

    close();
    await settleWrite(
      runMacro.mutateAsync({
        conversationId: target.id,
        macroId: macro.id,
      }),
      "Couldn’t run the macro. Try again.",
    );
  };

  return (
    <CommandDialog
      open={palette.isOpen}
      onOpenChange={(open) => (open ? palette.open() : palette.close())}
      title="Support hub commands"
      description="Run support actions, switch views, or trigger macros without leaving the keyboard."
      showCloseButton
    >
      <CommandInput ref={searchRef} placeholder="Search support actions..." />
      <CommandList>
        <CommandEmpty>No actions match.</CommandEmpty>

        <CommandGroup heading="Navigation">
          <CommandItem onSelect={() => handleSelectView("all")}>
            <Inbox className="size-3.5 text-muted-foreground" />
            All conversations
          </CommandItem>
          <CommandItem onSelect={() => handleSelectView("mine")}>
            <Inbox className="size-3.5 text-muted-foreground" />
            My conversations
          </CommandItem>
          <CommandItem onSelect={() => handleSelectView("unassigned")}>
            <Inbox className="size-3.5 text-muted-foreground" />
            Unassigned
          </CommandItem>
          <CommandItem onSelect={() => handleSelectView("past-due")}>
            <Inbox className="size-3.5 text-muted-foreground" />
            Past due
          </CommandItem>
          <CommandItem onSelect={() => handleSelectView("escalated")}>
            <Inbox className="size-3.5 text-muted-foreground" />
            Escalated
          </CommandItem>
          <CommandItem onSelect={handleToggleLayout}>
            {state.layout === "board" ? (
              <TableProperties className="size-3.5 text-muted-foreground" />
            ) : (
              <LayoutGrid className="size-3.5 text-muted-foreground" />
            )}
            Switch to {state.layout === "board" ? "table" : "board"} layout
          </CommandItem>
        </CommandGroup>

        {selectedConversation ? (
          <>
            <CommandSeparator />
            <CommandGroup
              heading={`Conversation — ${selectedConversation.subject ?? "Untitled"}`}
            >
              <CommandItem
                onSelect={() => {
                  handleStatus("resolved").catch(globalThis.reportError);
                }}
              >
                <CheckCircle2 className="size-3.5 text-success" />
                Resolve
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  handleStatus("pending").catch(globalThis.reportError);
                }}
              >
                <Clock className="size-3.5 text-warning" />
                Mark pending
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  handleStatus("open").catch(globalThis.reportError);
                }}
              >
                <ArrowUp className="size-3.5 text-muted-foreground" />
                Reopen
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  handleSnooze(24).catch(globalThis.reportError);
                }}
              >
                <ArrowDown className="size-3.5 text-muted-foreground" />
                Snooze 24h
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  handleAssignSelf().catch(globalThis.reportError);
                }}
              >
                <UserCheck className="size-3.5 text-muted-foreground" />
                Assign to me
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  handleUnassign().catch(globalThis.reportError);
                }}
              >
                <UserX className="size-3.5 text-muted-foreground" />
                Unassign
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  handleRoundRobin().catch(globalThis.reportError);
                }}
              >
                <Shuffle className="size-3.5 text-muted-foreground" />
                Round-robin assign
              </CommandItem>
            </CommandGroup>
          </>
        ) : null}

        {macros.length > 0 ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="Macros">
              {macros.map((macro) => (
                <CommandItem
                  key={macro.id}
                  onSelect={() => {
                    handleRunMacro(macro).catch(globalThis.reportError);
                  }}
                >
                  <Wand2 className="size-3.5 text-muted-foreground" />
                  {macro.name}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        ) : null}

        {savedViews.length > 0 ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="Saved views">
              {savedViews.map((view) => (
                <CommandItem
                  key={view.id}
                  onSelect={() => handleApplySavedView(view)}
                >
                  <Folder className="size-3.5 text-muted-foreground" />
                  {view.name}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        ) : null}
      </CommandList>
      <InboxShortcutHints />
    </CommandDialog>
  );
}
