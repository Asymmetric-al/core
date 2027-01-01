"use client";

import {
  Alert,
  AlertTitle,
  AlertDescription,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import { ActivityEntry } from "./timeline/ActivityEntry";
import { EmailMessage } from "./timeline/EmailMessage";
import { EmptyTimeline } from "./timeline/EmptyTimeline";
import { mergeTimeline } from "./timeline/merge-timeline";
import { PrivateNote } from "./timeline/PrivateNote";
import { RecordedRequest } from "./timeline/RecordedRequest";
import { TimelineSeparator } from "./timeline/TimelineSeparator";
import { useSupportMessages } from "../../hooks/use-support-messages";
import { useSupportNow } from "../../lib/now";
import type { SupportMove } from "@asym/database/collections/support-hub.schema";

import type { SupportConversation } from "../../types";

interface ConversationTimelineProps {
  conversationId: string;
  messageCount?: number;
  moves?: SupportMove[];
  request?: SupportConversation;
}

function renderEntry(
  { kind, message }: ReturnType<typeof mergeTimeline>[number],
  request: SupportConversation | undefined,
) {
  switch (kind) {
    case "email":
    case "draft": {
      return <EmailMessage message={message} />;
    }

    case "note": {
      return request && message.id === `msg-${request.id}` ? (
        <RecordedRequest request={request} message={message} />
      ) : (
        <PrivateNote message={message} />
      );
    }

    case "activity": {
      return (
        <ul className="m-0 list-none p-0">
          <ActivityEntry message={message} />
        </ul>
      );
    }

    default: {
      const _exhaustive: never = kind;

      return null;
    }
  }
}

function TimelineSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <Skeleton className="h-5 w-20 rounded-md" />
      <Skeleton className="h-24 w-full rounded-2xl" />
      <Skeleton className="h-16 w-full rounded-2xl" />
      <Skeleton className="h-32 w-full rounded-2xl" />
    </div>
  );
}

/**
 * Conversation thread, oldest first (`useSupportMessages` and
 * `mergeTimeline` sort by `postedAt` ascending), so the newest activity sits
 * next to the composer below the thread.
 */
export function ConversationTimeline({
  conversationId,
  messageCount,
  moves,
  request,
}: ConversationTimelineProps) {
  const { data, isLoading, isError, isRefused, refetch } = useSupportMessages(
    conversationId,
    { messageCount, refresh: request !== undefined },
  );

  const nowIso = useSupportNow();

  if (isLoading) {
    return <TimelineSkeleton />;
  }

  const failure = isError ? (
    <Alert variant={data.length === 0 ? "destructive" : "warning"}>
      <AlertTitle>
        {data.length === 0
          ? "Couldn’t load messages"
          : "Couldn’t refresh messages"}
      </AlertTitle>
      <AlertDescription>
        {data.length === 0
          ? "The thread for this conversation didn’t load."
          : "Showing the last loaded messages."}
      </AlertDescription>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          refetch().catch(globalThis.reportError);
        }}
      >
        Try again
      </Button>
    </Alert>
  ) : null;

  if (isRefused || (data.length === 0 && (moves?.length ?? 0) === 0)) {
    return failure ?? <EmptyTimeline />;
  }

  const entries = mergeTimeline(data, { nowIso, moves });

  return (
    <>
      {failure}
      <ol className="flex flex-col gap-3" aria-label="Conversation timeline">
        {entries.map((entry) => (
          <li key={entry.id} className="flex flex-col gap-2">
            {entry.isFirstOfDay ? (
              <TimelineSeparator label={entry.dayLabel} />
            ) : null}
            {renderEntry(entry, request)}
          </li>
        ))}
      </ol>
    </>
  );
}
