"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@asym/ui/components/shadcn/dialog";
import { cn } from "@asym/ui/lib/utils";
import * as React from "react";

import { BoardCard } from "./BoardCard";
import { BoardColumn } from "./BoardColumn";
import { useBoardDnd } from "./use-board-dnd";
import { useSetSupportConversationStatus } from "../../hooks/use-support-mutations";
import { toastSupportWriteFailure } from "../../lib/api-client";
import type { InboxNames } from "../../lib/inbox-choices";
import {
  SUPPORT_SNOOZE_OPTIONS,
  formatSnoozeTime,
  resolveSnoozeUntil,
  snoozeUntilFromNow,
} from "../../lib/snooze";
import { SUPPORT_CONVERSATION_STATUSES } from "../../types/conversation";
import type { SetConversationStatusInput } from "../../stores/support-store";

import type {
  SupportConversation,
  SupportConversationStatus,
} from "../../types/conversation";

interface SupportBoardViewProps {
  conversations: SupportConversation[];
  laneTotals?: Partial<Record<SupportConversationStatus, number>>;
  inboxNames?: InboxNames | undefined;
  selectedConversationId: string | null;
  onSelectConversation: (id: string) => void;
  // A card's Move menu or a drag starts moving a card.
  onMoveStart?: () => void;
  nowIso: string;
  /**
   * Height of what covers the top of the page (app header and any sticky
   * filters), so a lane jump lands just below it. Defaults to the 3rem app
   * header plus a small gap.
   */
  laneScrollOffset?: () => number;
}

const DEFAULT_LANE_SCROLL_OFFSET = 56;

interface SettledMove {
  conversationId: string;
  status: SupportConversationStatus;
  failed: boolean;
}

function moveFocusTarget(
  board: HTMLElement | null,
  lane: HTMLElement | undefined,
  { conversationId, failed }: SettledMove,
) {
  const card = [
    ...(board?.querySelectorAll<HTMLElement>("[data-conversation-id]") ?? []),
  ].find((node) => node.dataset.conversationId === conversationId);

  // Back to the menu that started a failed move, ready to retry.
  if (failed) {
    return (
      card?.querySelector<HTMLElement>('[data-slot="dropdown-menu-trigger"]') ??
      undefined
    );
  }

  // A filter or the lane's card cap can keep the moved card off the board.
  return card?.querySelector<HTMLElement>(":scope > button") ?? lane;
}

const LANE_DOTS: Record<SupportConversationStatus, string> = {
  open: "bg-warning",
  pending: "bg-muted-foreground",
  snoozed: "bg-chart-3",
  resolved: "bg-success",
};

interface ColumnDescriptor {
  status: SupportConversationStatus;
  label: string;
  description: string;
}

const COLUMNS: ColumnDescriptor[] = [
  {
    status: "open",
    label: "Open",
    description: "New and ongoing conversations.",
  },
  {
    status: "pending",
    label: "Pending",
    description: "Replied, waiting on more info from the donor.",
  },
  {
    status: "snoozed",
    label: "Snoozed",
    description:
      "Stays here until a new incoming reply arrives or staff move it.",
  },
  {
    status: "resolved",
    label: "Resolved",
    description: "Wrapped up; reopens automatically on a new reply.",
  },
];

/**
 * Donor-care kanban over the Chatwoot lifecycle (open / pending / snoozed /
 * resolved). DnD between columns dispatches a single status mutation; the
 * cache invalidation in `useSetSupportConversationStatus` ripples both views.
 */
export function SupportBoardView({
  conversations,
  laneTotals,
  inboxNames,
  selectedConversationId,
  onSelectConversation,
  onMoveStart,
  nowIso,
  laneScrollOffset,
}: SupportBoardViewProps) {
  const setStatus = useSetSupportConversationStatus();
  const [snoozeId, setSnoozeId] = React.useState<string | null>(null);
  const boardRef = React.useRef<HTMLDivElement>(null);

  const [settledMove, setSettledMove] = React.useState<SettledMove | null>(
    null,
  );

  const focusedMove = React.useRef<SettledMove | null>(null);
  const snoozedMove = React.useRef<SettledMove | null>(null);

  const saveStatus = async (
    conversationId: string,
    status: SupportConversationStatus,
    snoozedUntil?: string,
  ) => {
    const input: SetConversationStatusInput = { conversationId, status };

    if (snoozedUntil) {
      input.snoozedUntil = snoozedUntil;
    }

    try {
      await setStatus.mutateAsync(input);
      const settled = { conversationId, status, failed: false };

      if (snoozedUntil) {
        snoozedMove.current = settled;
      }

      setSettledMove(settled);
      setSnoozeId(null);
    } catch (error) {
      toastSupportWriteFailure(
        error,
        "Couldn’t move the conversation. Try again.",
      );

      // A failed snooze keeps its dialog open, and focus, for another try.
      if (!snoozedUntil) {
        setSettledMove({ conversationId, status, failed: true });
      }
    }
  };

  const moveConversation = (
    conversationId: string,
    status: SupportConversationStatus,
  ) => {
    onMoveStart?.();

    if (status === "snoozed") {
      snoozedMove.current = null;
      setSnoozeId(conversationId);

      return;
    }

    saveStatus(conversationId, status).catch(globalThis.reportError);
  };

  const laneRefs = React.useRef(
    new Map<SupportConversationStatus, HTMLElement>(),
  );

  // A moved card remounts in its new lane, taking the focused menu trigger
  // with it; focus follows the card so the keyboard user is not left on body.
  React.useEffect(() => {
    if (!settledMove || focusedMove.current === settledMove) {
      return;
    }

    const { conversationId, status, failed } = settledMove;
    const current = conversations.find((row) => row.id === conversationId);

    // The saved status arrives with the refetch; wait for the card to land.
    if (!failed && current && current.status !== status) {
      return;
    }

    focusedMove.current = settledMove;

    const target = moveFocusTarget(
      boardRef.current,
      laneRefs.current.get(status),
      settledMove,
    );

    const active = document.activeElement;

    // Recover only the focus the move dropped, not focus the user moved since.
    if (
      active &&
      active !== document.body &&
      !target?.closest("[data-conversation-id]")?.contains(active)
    ) {
      return;
    }

    target?.focus();
  }, [conversations, settledMove]);

  const jumpToLane = (status: SupportConversationStatus) => {
    const lane = laneRefs.current.get(status);

    if (!lane) {
      return;
    }

    const offset = laneScrollOffset?.() ?? DEFAULT_LANE_SCROLL_OFFSET;
    window.scrollTo({
      top: lane.getBoundingClientRect().top + window.scrollY - offset,
    });
    lane.focus({ preventScroll: true });
  };

  const isPaged = laneTotals !== undefined;

  const groupedByStatus = React.useMemo(() => {
    const result = new Map<SupportConversationStatus, SupportConversation[]>();

    for (const status of SUPPORT_CONVERSATION_STATUSES) {
      result.set(status, []);
    }

    const sorted = isPaged
      ? conversations
      : [...conversations].sort((left, right) => {
          if (left.boardOrder === right.boardOrder) {
            return left.id.localeCompare(right.id);
          }

          return left.boardOrder - right.boardOrder;
        });

    for (const row of sorted) {
      result.get(row.status)?.push(row);
    }

    return result;
  }, [conversations, isPaged]);

  const laneTotal = (status: SupportConversationStatus) =>
    laneTotals?.[status] ?? groupedByStatus.get(status)?.length ?? 0;

  const dnd = useBoardDnd({
    onDrop: ({ conversationId, fromStatus }, toStatus) => {
      if (fromStatus === toStatus) {
        return;
      }

      moveConversation(conversationId, toStatus);
    },
  });

  return (
    // Lanes follow the board's own width (it narrows when a conversation is
    // open): stacked on phones, two by two at medium widths, then all four
    // in one row once each lane has room. Every lane stays on screen; a
    // sideways row hid Resolved with nothing to say it was there.
    <div
      ref={boardRef}
      className="@container"
      role="region"
      aria-label="Conversation board"
    >
      {/* In two columns (a conversation open beside the board, or a
          medium screen) Snoozed and Resolved sit below every Open card;
          this row keeps each lane and its count one press away. One row of
          four lanes needs none, and phones keep the space for cards. */}
      <Dialog
        open={snoozeId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSnoozeId(null);
          }
        }}
      >
        <DialogContent
          // A saved snooze moves the card out of the lane whose menu opened
          // this dialog, so focus follows the card instead of that menu.
          finalFocus={() => {
            const snoozed = snoozedMove.current;

            if (!snoozed) {
              return true;
            }

            return (
              moveFocusTarget(
                boardRef.current,
                laneRefs.current.get(snoozed.status),
                snoozed,
              ) ?? true
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>Snooze until</DialogTitle>
            <DialogDescription>
              Set a reminder time. It stays snoozed until a new incoming reply
              arrives or staff move it.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            {SUPPORT_SNOOZE_OPTIONS.map((option) => (
              <Button
                type="button"
                key={option.key}
                variant="outline"
                disabled={setStatus.isPending}
                onClick={() => {
                  if (snoozeId) {
                    saveStatus(
                      snoozeId,
                      "snoozed",
                      snoozeUntilFromNow(option.key, nowIso),
                    ).catch(globalThis.reportError);
                  }
                }}
              >
                <span>{option.label}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {formatSnoozeTime(
                    resolveSnoozeUntil(option.key, nowIso),
                    nowIso,
                  )}
                </span>
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <nav
        aria-label="Jump to a lane"
        className="mb-3 flex flex-wrap items-center gap-1 @5xl:hidden"
      >
        {COLUMNS.map((column) => (
          <Button
            key={column.status}
            type="button"
            variant="outline"
            size="xs"
            onClick={() => jumpToLane(column.status)}
          >
            <span
              aria-hidden
              className={cn("size-2 rounded-full", LANE_DOTS[column.status])}
            />
            {column.label}
            <Badge variant="secondary">{laneTotal(column.status)}</Badge>
          </Button>
        ))}
      </nav>
      {/* Lanes in a row stretch to the tallest one, so the space under a
          short lane is still that lane's drop target. Every lane grows with
          its cards, so every card is in page flow at every width. In one
          row the board keeps a 30rem floor so empty lanes stay easy to drop
          onto. */}
      <div className="grid grid-cols-1 gap-3 @lg:grid-cols-2 @5xl:min-h-120 @5xl:grid-cols-4">
        {COLUMNS.map((column) => {
          const rows = groupedByStatus.get(column.status) ?? [];
          const dropProps = dnd.getColumnDropProps(column.status);
          const total = laneTotal(column.status);

          const visibleRows = isPaged
            ? rows
            : rows.slice(0, BOARD_CARD_PAGE_SIZE);

          const overflow = Math.max(0, total - visibleRows.length);

          return (
            <BoardColumn
              key={column.status}
              status={column.status}
              label={column.label}
              description={column.description}
              count={total}
              isHovered={dnd.hoverColumn === column.status}
              isDragging={dnd.isDragging}
              dropProps={dropProps}
              laneRef={(node) => {
                if (node) {
                  laneRefs.current.set(column.status, node);
                } else {
                  laneRefs.current.delete(column.status);
                }
              }}
              ariaLabel={`${column.label} conversations, ${total} item${total === 1 ? "" : "s"}`}
            >
              {visibleRows.map((conversation) => (
                <BoardCard
                  key={conversation.id}
                  conversation={conversation}
                  inboxName={inboxNames?.get(conversation.inboxId)}
                  isSelected={conversation.id === selectedConversationId}
                  isDragging={dnd.draggingId === conversation.id}
                  nowIso={nowIso}
                  onSelect={onSelectConversation}
                  onMove={moveConversation}
                  movePending={setStatus.isPending}
                  dragHandleProps={dnd.getCardDragProps({
                    conversationId: conversation.id,
                    fromStatus: conversation.status,
                  })}
                />
              ))}
              {overflow > 0 ? (
                <p className="px-2 py-1 text-xs font-medium text-muted-foreground">
                  +{overflow} more, {isPaged ? "load more or " : null}refine
                  your filter to see them.
                </p>
              ) : null}
            </BoardColumn>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Phase 7 perf cap: render at most this many cards per column. Larger
 * columns surface a "+N more" hint so the page never tries to paint a
 * 500-card column. Phase 8 will swap this for a virtualized list when the
 * collection cardinality justifies it.
 */
const BOARD_CARD_PAGE_SIZE = 50;
