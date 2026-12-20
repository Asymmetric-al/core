"use client";

import { custodyImageSource } from "@asym/database/media-address";
import { ownApiFetch } from "@asym/database/own-api";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Send, UserRound } from "lucide-react";
import { useState } from "react";

function makeDisplayDate(value?: string | number | Date): Date {
  return value === undefined
    ? new globalThis.Date()
    : new globalThis.Date(value);
}

interface Comment {
  id: string;
  parent_id: string | null;
  content: string;
  created_at: string | null;
  /**
   * The commenter. Empty names when there is no name to show: a blank display
   * name, or a viewer outside the post's organization (AL-2675, JB11).
   */
  user: {
    id: null;
    first_name: string;
    last_name: string;
    avatar_url: string | null;
  } | null;
}

/** The byline for an author with no name; not "Anonymous", which they did not ask to be. */
const NAMELESS_AUTHOR = "Commenter";

function isCommentUser(value: unknown): value is NonNullable<Comment["user"]> {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const candidate = value as {
    first_name?: unknown;
    last_name?: unknown;
    avatar_url?: unknown;
  };

  return (
    typeof candidate.first_name === "string" &&
    typeof candidate.last_name === "string" &&
    (candidate.avatar_url === null || typeof candidate.avatar_url === "string")
  );
}

function isComment(value: unknown): value is Comment {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const candidate = value as {
    id?: unknown;
    parent_id?: unknown;
    content?: unknown;
    created_at?: unknown;
    user?: unknown;
  };

  return (
    typeof candidate.id === "string" &&
    (candidate.parent_id === null ||
      candidate.parent_id === undefined ||
      typeof candidate.parent_id === "string") &&
    typeof candidate.content === "string" &&
    (candidate.created_at === null ||
      candidate.created_at === undefined ||
      typeof candidate.created_at === "string") &&
    (candidate.user === null ||
      candidate.user === undefined ||
      isCommentUser(candidate.user))
  );
}

function isCommentsPayload(value: unknown): value is { comments?: Comment[] } {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const candidate = value as { comments?: unknown };

  return (
    candidate.comments === undefined ||
    (Array.isArray(candidate.comments) && candidate.comments.every(isComment))
  );
}

function authorName(comment: Comment): string {
  return (
    [comment.user?.first_name, comment.user?.last_name]
      .filter(Boolean)
      .join(" ")
      .trim() || NAMELESS_AUTHOR
  );
}

/** The author's initials, or null for an author with no name. */
function authorInitials(comment: Comment): string | null {
  const first = comment.user?.first_name?.charAt(0) ?? "";
  const last = comment.user?.last_name?.charAt(0) ?? "";

  return `${first}${last}`.trim() || null;
}

interface CommentsDialogProps {
  postId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CommentsDialog({
  postId,
  open,
  onOpenChange,
}: CommentsDialogProps) {
  const [content, setContent] = useState("");
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery<Comment[]>({
    queryKey: ["comments", postId],
    queryFn: async () => {
      const res = await ownApiFetch(`/api/posts/${postId}/comments`);

      if (!res.ok) {
        throw new Error("Failed to fetch comments");
      }

      const raw: unknown = await res.json();

      return isCommentsPayload(raw) ? (raw.comments ?? []) : [];
    },
    enabled: open,
    staleTime: 30_000,
  });

  const addComment = useMutation({
    mutationFn: async (commentContent: string): Promise<void> => {
      const res = await ownApiFetch(`/api/posts/${postId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: commentContent }),
      });

      if (!res.ok) {
        throw new Error("Failed to add comment");
      }

      await res.json().catch(() => null);
    },
    onSuccess: () => {
      queryClient
        .invalidateQueries({ queryKey: ["comments", postId] })
        .catch(() => undefined);
      queryClient
        .invalidateQueries({ queryKey: ["posts"] })
        .catch(() => undefined);
      setContent("");
    },
  });

  const handleSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();

    if (content.trim()) {
      addComment.mutate(content.trim());
    }
  };

  const comments: Comment[] = data ?? [];
  let commentsContent: React.ReactNode;

  if (isLoading) {
    commentsContent = (
      <div className="flex justify-center py-8">
        <Spinner className="size-6" />
      </div>
    );
  } else if (comments.length === 0) {
    commentsContent = (
      <p className="py-8 text-center text-sm text-muted-foreground">
        No comments yet. Be the first to comment!
      </p>
    );
  } else {
    commentsContent = (
      <div className="space-y-4">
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
                {authorInitials(comment) ?? (
                  <UserRound aria-hidden className="size-4" />
                )}
              </AvatarFallback>
            </Avatar>
            <div className="flex-1">
              <p className="text-sm">
                <span className="font-semibold">{authorName(comment)}</span>{" "}
                {comment.content}
              </p>
              {comment.created_at && (
                <p className="text-xs text-muted-foreground">
                  {formatDistanceToNow(makeDisplayDate(comment.created_at), {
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
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Comments</DialogTitle>
        </DialogHeader>

        <ScrollArea className="flex-1 pr-4">{commentsContent}</ScrollArea>

        <form onSubmit={handleSubmit} className="flex gap-2 border-t pt-4">
          <Input
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Add a comment..."
            disabled={addComment.isPending}
            aria-label="Comment text"
          />
          <Button
            focusableWhenDisabled={addComment.isPending}
            type="submit"
            size="icon"
            disabled={!content.trim() || addComment.isPending}
            aria-label="Send comment"
          >
            <Send className="size-4" />
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
