"use client";

import { cn } from "@asym/ui/lib/utils";
import { Activity } from "lucide-react";

import { RelativeTime } from "../../RelativeTime";

import type { SupportMessage } from "../../../types";
import type { SupportMove } from "@asym/database/collections/support-hub.schema";

interface ActivityEntryProps {
  message: SupportMessage | SupportMove;
  departure?: boolean;
}

/**
 * Compact activity line for `type === "system"` messages (status changes,
 * escalations, macro runs); `ConversationTimeline` routes them here.
 */
export function ActivityEntry({ message, departure }: ActivityEntryProps) {
  return (
    <li
      className={cn(
        "flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground",
      )}
      aria-label="Activity entry"
    >
      <span className="flex size-5 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Activity className="size-3" />
      </span>
      {"type" in message ? (
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-foreground">
            {message.author.name}
          </span>{" "}
          {message.body.text || "updated this conversation."}
        </span>
      ) : (
        <span className="min-w-0 flex-1 wrap-anywhere">
          <span className="font-medium text-foreground">
            {departure
              ? `Moved to ${message.destination}`
              : `Moved from ${message.source} to ${message.destination}`}
          </span>
          {departure ? <span> · {message.conversationId}</span> : null}
          <span className="block whitespace-pre-wrap">{message.reason}</span>
        </span>
      )}
      <span className="font-mono text-xs tabular-nums text-muted-foreground">
        <RelativeTime value={message.postedAt} />
      </span>
    </li>
  );
}
