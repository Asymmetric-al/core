"use client";

import {
  isTransientLoadFailure,
  readLoadFailure,
  useInterruptedRefresh,
  useListLoadOptions,
} from "@asym/database/load-failure";
import { custodyImageSource } from "@asym/database/media-address";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Query, QueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { AlertCircle, Send, UserRound } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { focusOn, useFocusHandoff } from "../../hooks/load-retry";
import { runDetached } from "../../lib/detached";
import { Avatar, AvatarFallback, AvatarImage } from "../shadcn/avatar";
import { Button } from "../shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "../shadcn/dialog";
import { Input } from "../shadcn/input";
import { ScrollArea } from "../shadcn/scroll-area";
import { Spinner } from "../shadcn/spinner";
import { EngagementError } from "./engagement-transport";

import type {
  EngagementTransport,
  UpdateComment,
} from "./engagement-transport";

export interface CommentsDialogProps {
  /** The Ministry Update whose comments are shown. */
  updateId: string;
  /** Transport used to list and add comments. */
  transport: EngagementTransport;
  /** Controlled open state. */
  open: boolean;
  /** Controlled open-state setter. */
  onOpenChange: (open: boolean) => void;
  /**
   * Whether the viewer can add a comment. When false the thread is shown
   * read-only, with no composer that could look like it posted.
   */
  canComment?: boolean;
  retainOnRefreshFailure?: boolean;
  onCommentAdded?: () => void;
}

function commentsQueryKey(updateId: string): readonly [string, string] {
  return ["ministry-update-comments", updateId];
}

async function refreshSavedComment(
  client: QueryClient,
  {
    thread,
    optimistic,
    previousMatches,
  }: {
    thread: Query<UpdateComment[]> | undefined;
    optimistic: UpdateComment;
    previousMatches: Set<string>;
  },
) {
  if (!thread) {
    return;
  }

  if (thread.promise) {
    await thread.promise.catch(() => undefined);
  }

  const { data, error } = thread.state;

  if (error && !isTransientLoadFailure(error)) {
    return;
  }

  if (
    data &&
    !data.some(
      (row) =>
        row.content === optimistic.content && !previousMatches.has(row.id),
    )
  ) {
    thread.setState({ data: [...data, optimistic] });
  }

  await client.invalidateQueries(
    { queryKey: thread.queryKey, exact: true },
    { cancelRefetch: false },
  );
}

/**
 * The byline for an author with no name to show: a blank display name, or a
 * viewer outside the post's organization (AL-2675, JB11). Not "Anonymous":
 * the person did not ask to be anonymous.
 */
const NAMELESS_AUTHOR = "Commenter";

function commentAuthorName(comment: UpdateComment): string {
  return (
    [comment.user?.first_name, comment.user?.last_name]
      .filter(Boolean)
      .join(" ")
      .trim() || NAMELESS_AUTHOR
  );
}

function commentInitials(comment: UpdateComment): string | null {
  const first = comment.user?.first_name?.charAt(0) ?? "";
  const last = comment.user?.last_name?.charAt(0) ?? "";

  return `${first}${last}`.trim() || null;
}

/**
 * Comment thread dialog for one Ministry Update. Module-internal: the
 * interactive `ReactionBar` renders it for `comments="dialog"`; callers who
 * want their own presentation pass `comments={{ onOpen }}` instead.
 */
export function CommentsDialog({
  updateId,
  transport,
  open,
  onOpenChange,
  onCommentAdded,
  canComment = true,
  retainOnRefreshFailure = true,
}: CommentsDialogProps): React.JSX.Element {
  const [content, setContent] = React.useState("");
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  const retryRef = React.useRef<HTMLButtonElement>(null);
  const retrying = React.useRef(false);

  const retainedNotice = useFocusHandoff(() =>
    focusOn(retryRef.current ?? titleRef.current),
  );

  const blockingNotice = useFocusHandoff(() => focusOn(titleRef.current));

  const queryClient = useQueryClient();
  const queryKey = commentsQueryKey(updateId);
  const interrupted = useInterruptedRefresh(queryKey, !retainOnRefreshFailure);

  const [refused, setRefused] = React.useState(false);
  const [forUpdate, setForUpdate] = React.useState(updateId);

  if (forUpdate !== updateId) {
    setForUpdate(updateId);
    setRefused(false);
  }

  const {
    data,
    error,
    fetchStatus,
    isPending,
    isFetching,
    isSuccess,
    refetch,
  } = useQuery({
    ...useListLoadOptions(queryKey),
    queryKey,
    queryFn: async ({ signal }) => {
      try {
        return await transport.listComments(updateId, signal);
      } catch (error_) {
        if (
          error_ instanceof EngagementError &&
          error_.code === "unavailable" &&
          error_.retryable &&
          error_.status === undefined &&
          error_.cause === undefined
        ) {
          throw new TypeError(error_.message, { cause: error_ });
        }

        throw error_;
      }
    },
    enabled: open,
    staleTime: interrupted ? 0 : 30_000,
  });

  const pausedRefresh =
    !retainOnRefreshFailure && data !== undefined && fetchStatus === "paused";

  const effectiveError =
    error ?? (pausedRefresh ? new Error("Comments refresh paused") : null);

  if (refused && isSuccess && !pausedRefresh && !interrupted && !isFetching) {
    setRefused(false);
  }

  const commentsFailure = readLoadFailure(effectiveError, {
    hasRows: retainOnRefreshFailure && data !== undefined && !refused,
  });

  if (!refused && commentsFailure.blocking !== null) {
    setRefused(true);
  }

  const isError = commentsFailure.blocking !== null;
  const withheld = refused || interrupted || isError;
  const comments = withheld ? [] : (data ?? []);

  // A retry removes the focused Try again (at once when nothing is cached):
  // focus waits on the heading and returns to a new Try again if it fails.
  React.useLayoutEffect(() => {
    if (!retrying.current) {
      return;
    }

    const active = document.activeElement;

    const parked =
      !active || active === document.body || active === titleRef.current;

    if (!isFetching) {
      retrying.current = false;
    }

    if (!parked) {
      return;
    }

    if (!isFetching && isError) {
      retryRef.current?.focus();
    } else {
      titleRef.current?.focus();
    }
  }, [isError, isFetching]);

  const addComment = useMutation({
    mutationFn: (text: string) => transport.addComment(updateId, text),
    onMutate: (text: string) => {
      const thread = queryClient
        .getQueryCache()
        .find<UpdateComment[]>({ queryKey });

      const optimistic: UpdateComment = {
        id: `local-comment-${Date.now()}`,
        content: text,
        created_at: new Date().toISOString(),
        user: {
          id: "viewer",
          first_name: "You",
          last_name: "",
          avatar_url: null,
        },
      };

      const previousMatches = new Set(
        thread?.state.data
          ?.filter((row) => row.content === text)
          .map((row) => row.id),
      );

      if (thread?.state.data) {
        thread.setState({ data: [...thread.state.data, optimistic] });
      }

      return { thread, optimistic, previousMatches };
    },
    onError: (_error, _text, context) => {
      const thread = context?.thread;
      const rows = thread?.state.data;

      if (thread && rows && rows.includes(context.optimistic)) {
        thread.setState({
          data: rows.filter((row) => row !== context.optimistic),
        });
      }

      toast.error("Couldn't add your comment. Please try again.");
    },
    onSuccess: (result, _text, context) => {
      setContent("");
      onCommentAdded?.();

      if (result.persisted) {
        // Replace the optimistic row with the server's copy.
        runDetached(refreshSavedComment(queryClient, context));
      }
    },
  });

  // Posting disables the input and Send, which would drop focus to the page:
  // focus waits on the form, then goes to the cleared input, or after a
  // failure back to where the comment was sent from.
  const formRef = React.useRef<HTMLFormElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const sendRef = React.useRef<HTMLButtonElement>(null);
  const returnFocusTo = React.useRef<HTMLElement | null>(null);
  React.useLayoutEffect(() => {
    const target = returnFocusTo.current;

    if (addComment.isPending || !target) {
      return;
    }

    returnFocusTo.current = null;

    if (document.activeElement !== formRef.current) {
      return;
    }

    (addComment.isError ? target : inputRef.current)?.focus();
  });

  const handleSubmit = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (addComment.isPending) {
      return;
    }

    const trimmed = content.trim();

    if (!trimmed) {
      return;
    }

    const form = event.currentTarget;
    const active = document.activeElement;

    if (active instanceof HTMLElement && form.contains(active)) {
      // Safari focuses the form, not the button, on a click on Send.
      returnFocusTo.current = active === form ? sendRef.current : active;
      form.focus({ preventScroll: true });
    }

    addComment.mutate(trimmed);
  };

  let commentsBody: React.ReactNode;

  if (isPending || (withheld && isFetching && !isError)) {
    commentsBody = (
      <div className="flex justify-center py-8">
        <Spinner />
      </div>
    );
  } else if (withheld) {
    commentsBody = (
      <div
        key="comments-error"
        ref={blockingNotice}
        className="flex flex-col items-center gap-3 py-8 text-center"
      >
        <p role="alert" className="text-sm text-foreground">
          Couldn&apos;t load comments. Please try again.
        </p>
        <Button
          ref={retryRef}
          variant="outline"
          disabled={isFetching}
          focusableWhenDisabled
          onClick={() => {
            retrying.current = true;
            runDetached(refetch({ cancelRefetch: false }));
          }}
        >
          Try again
        </Button>
      </div>
    );
  } else {
    commentsBody = (
      <div className="space-y-4">
        {commentsFailure.retained ? (
          <div
            ref={retainedNotice}
            role="status"
            className="flex flex-wrap items-center gap-3 rounded-md border border-dashed p-3 text-sm text-muted-foreground"
          >
            <AlertCircle
              aria-hidden="true"
              className="size-4 shrink-0 text-destructive"
            />
            <p className="flex-1">
              These are the last loaded comments. They may be out of date.
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={isFetching}
              focusableWhenDisabled
              onClick={() => {
                runDetached(refetch({ cancelRefetch: false }));
              }}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {comments.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {canComment
              ? "No comments yet. Be the first to comment!"
              : "No comments yet."}
          </p>
        ) : null}
        {comments.map((comment) => (
          <div key={comment.id} className="flex gap-3">
            <Avatar className="size-8">
              {comment.user?.avatar_url && (
                <AvatarImage
                  src={
                    custodyImageSource(comment.user.avatar_url) ??
                    comment.user.avatar_url
                  }
                />
              )}
              <AvatarFallback>
                {commentInitials(comment) ?? (
                  <UserRound aria-hidden className="size-4" />
                )}
              </AvatarFallback>
            </Avatar>
            <div className="flex-1">
              <p className="text-sm">
                <span className="font-semibold">
                  {commentAuthorName(comment)}
                </span>{" "}
                {comment.content}
              </p>
              {comment.created_at && (
                <p className="text-xs text-muted-foreground">
                  {formatDistanceToNow(new Date(comment.created_at), {
                    addSuffix: true,
                  })}
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <div className="flex max-h-[70vh] flex-col gap-4">
          <DialogHeader>
            <DialogTitle ref={titleRef} tabIndex={-1}>
              Comments
            </DialogTitle>
          </DialogHeader>

          <ScrollArea className="flex-1 pr-4">{commentsBody}</ScrollArea>

          {canComment ? (
            <>
              <form
                ref={formRef}
                tabIndex={-1}
                onSubmit={handleSubmit}
                className="flex gap-2 border-t pt-4 outline-none"
              >
                <Input
                  ref={inputRef}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="Add a comment..."
                  required
                  disabled={addComment.isPending}
                  aria-label="Comment text"
                />
                <Button
                  ref={sendRef}
                  type="submit"
                  size="icon"
                  disabled={!content.trim() || addComment.isPending}
                  aria-label="Send comment"
                >
                  {addComment.isPending ? (
                    <Spinner aria-hidden="true" />
                  ) : (
                    <Send className="size-4" />
                  )}
                </Button>
              </form>
              <p role="status" aria-atomic="true" className="sr-only">
                {addComment.isPending ? "Sending comment…" : ""}
              </p>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
