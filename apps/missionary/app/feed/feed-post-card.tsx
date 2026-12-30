"use client";

import { custodyImageSource } from "@asym/database/media-address";
import { useLocaleFormat } from "@asym/lib/hooks";
import {
  MinistryUpdateMediaUnavailable,
  ReactionBar,
} from "@asym/ui/components/ministry-update";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@asym/ui/components/shadcn/carousel";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { PostContent } from "@asym/ui/components/shadcn/rich-text-editor";
import { MoreHorizontal, Pencil, Trash2, Undo2 } from "lucide-react";
import Image from "next/image";
import { useId, useState } from "react";

import {
  isStringValue,
  normalizeVisibility,
  postTypeLabel,
  VISIBILITY_LABELS,
} from "./feed-model";
import type { Post } from "./feed-model";

const SHORT_DATE: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  year: "numeric",
};

function postDate(value: Post["created_at"]) {
  return isStringValue(value) ? value : Number(value);
}

// Names a card's controls so each one says which update it acts on.
function usePostName(post: Post) {
  const { formatDate } = useLocaleFormat();

  return (
    post.title?.trim() ||
    `${postTypeLabel(post.post_type)} from ${formatDate(postDate(post.created_at), SHORT_DATE)}`
  );
}

function MediaImage({ url, alt }: { url: string; alt: string }) {
  const [failed, setFailed] = useState(false);

  return (
    <div className="relative aspect-video w-full overflow-hidden bg-muted">
      {failed ? (
        <MinistryUpdateMediaUnavailable className="absolute inset-0" />
      ) : (
        <Image
          src={url}
          unoptimized
          alt={alt}
          fill
          className="object-cover"
          sizes="(max-width: 768px) 100vw, 700px"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

function PostMedia({ post, name }: { post: Post; name: string }) {
  const media = (post.media ?? []).flatMap((item) => {
    const src = item.type === "image" ? custodyImageSource(item.url) : null;

    return src ? [src] : [];
  });

  if (media.length === 0) {
    return null;
  }

  const alt = post.title?.trim() || "Photo from this update";
  const singleMedia = media.length === 1 ? media[0] : undefined;

  return (
    <div className="overflow-hidden rounded-xl border border-border">
      {singleMedia === undefined ? (
        <Carousel aria-label={`Photos from ${name}`}>
          <CarouselContent>
            {media.map((src, index) => (
              <CarouselItem key={`${src}-${index}`}>
                <MediaImage
                  url={src}
                  alt={`${alt} (${index + 1} of ${media.length})`}
                />
              </CarouselItem>
            ))}
          </CarouselContent>
          <CarouselPrevious placement="inside" />
          <CarouselNext placement="inside" />
        </Carousel>
      ) : (
        <MediaImage url={singleMedia} alt={alt} />
      )}
    </div>
  );
}

const REVIEW_MARKS = {
  submitted: { label: "Waiting for review", variant: "warning" },
  rejected: { label: "Not approved", variant: "destructive-subtle" },
  withdrawn: { label: "Withdrawn", variant: "secondary" },
} as const;

function ReviewMark({ post }: { post: Post }) {
  const mark =
    post.review_state && post.review_state !== "approved"
      ? REVIEW_MARKS[post.review_state]
      : null;

  return mark ? <Badge variant={mark.variant}>{mark.label}</Badge> : null;
}

function PostMenu({
  name,
  onEdit,
  onDelete,
  onWithdraw,
  editLabel,
}: {
  name: string;
  onEdit: () => void;
  onDelete: () => void;
  onWithdraw?: () => void;
  editLabel: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Update actions for ${name}`}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={onEdit}>
            <Pencil aria-hidden />
            {editLabel}
          </DropdownMenuItem>
          {onWithdraw ? (
            <DropdownMenuItem onClick={onWithdraw}>
              <Undo2 aria-hidden />
              Withdraw
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={onDelete} variant="destructive">
            <Trash2 aria-hidden />
            Delete
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A published update as partners see it, with the author's own actions. */
export function PublishedPostCard({
  post,
  onEdit,
  onDelete,
  onWithdraw,
}: {
  post: Post;
  onEdit: () => void;
  onDelete: () => void;
  onWithdraw?: () => void;
}) {
  const { formatDate } = useLocaleFormat();
  const authorName = post.post_author_public_name?.trim() || "Unknown author";
  const authorAvatar = custodyImageSource(post.author?.avatar_url);
  const visibility = normalizeVisibility(post.visibility);
  const headline = post.title?.trim();
  const name = usePostName(post);
  const headlineId = useId();
  const typeId = useId();
  const dateId = useId();

  return (
    <Card>
      <CardHeader>
        <div className="flex min-w-0 items-center gap-3">
          <Avatar size="lg">
            {authorAvatar ? <AvatarImage src={authorAvatar} alt="" /> : null}
            <AvatarFallback>{authorName.charAt(0)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium text-foreground">{authorName}</p>
              <Badge id={typeId} variant="outline">
                {postTypeLabel(post.post_type)}
              </Badge>
              <ReviewMark post={post} />
            </div>
            <p className="text-sm text-muted-foreground">
              <span id={dateId}>
                {formatDate(postDate(post.created_at), SHORT_DATE)}
              </span>{" "}
              · {VISIBILITY_LABELS[visibility]}
            </p>
          </div>
        </div>
        <CardAction>
          <PostMenu
            name={name}
            onEdit={onEdit}
            onDelete={onDelete}
            onWithdraw={
              post.review_state === "submitted" ||
              post.review_state === "approved"
                ? onWithdraw
                : undefined
            }
            editLabel="Edit"
          />
        </CardAction>
      </CardHeader>
      {/* Title, photos, then text: the order supporters see in their
          Updates feed, so the author previews the real layout. */}
      <CardContent className="flex flex-col gap-4">
        {headline ? (
          <h2
            id={headlineId}
            className="text-lg font-semibold tracking-tight text-foreground"
          >
            {headline}
          </h2>
        ) : null}
        <PostMedia post={post} name={name} />
        {isStringValue(post.content) ? (
          <PostContent value={post.content} />
        ) : null}
        {post.review_reason &&
        (post.review_state === "rejected" ||
          post.review_state === "withdrawn") ? (
          <p className="text-sm text-muted-foreground">
            Reviewer’s note: {post.review_reason}
          </p>
        ) : null}
        <div className="border-t border-border pt-4">
          <ReactionBar
            update={post}
            reactions={["love", "prayer"]}
            appearance="quiet"
            comments="read"
            retainCommentsOnRefreshFailure={false}
            describedBy={headline ? headlineId : `${typeId} ${dateId}`}
          />
        </div>
      </CardContent>
    </Card>
  );
}

/** A saved draft: what it is, when it was saved, and how to finish it. */
export function DraftPostCard({
  post,
  onEdit,
  onDelete,
}: {
  post: Post;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { formatDate } = useLocaleFormat();
  const headline = post.title?.trim() || "Untitled draft";
  const name = usePostName(post);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{headline}</h2>
        </CardTitle>
        <CardDescription>
          {postTypeLabel(post.post_type)} · Saved{" "}
          {formatDate(postDate(post.created_at), SHORT_DATE)}
        </CardDescription>
        <CardAction>
          <PostMenu
            name={name}
            onEdit={onEdit}
            onDelete={onDelete}
            editLabel="Keep writing"
          />
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="line-clamp-3 text-sm text-muted-foreground">
          {isStringValue(post.content) ? (
            <PostContent value={post.content} />
          ) : null}
        </div>
      </CardContent>
      <CardFooter>
        <Button size="sm" onClick={onEdit} aria-label={`Keep writing ${name}`}>
          Keep writing
        </Button>
      </CardFooter>
    </Card>
  );
}
