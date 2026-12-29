"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { useMC } from "@asym/lib/mission-control/context";
import { foldForSearch } from "@asym/lib/search-text";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertTitle,
  AlertDescription,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
} from "@asym/ui/components/shadcn/card";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@asym/ui/components/shadcn/empty";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  PostContent,
  RichTextViewer,
  extractPlainText,
  parseContent,
} from "@asym/ui/components/shadcn/rich-text-editor";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@asym/ui/components/shadcn/tabs";
import { useQueryClient } from "@tanstack/react-query";
import { Suspense, useId, useState } from "react";
import type { ReactNode } from "react";

import { ProfileReviewList } from "./profile-review-list";
import { reviewFocus } from "./review-focus";
import { isString } from "../_lib/route-guards";
import {
  PublicationPolicyDialog,
  UpdateReviewActions,
} from "./update-review-controls";
import {
  authorName,
  ModerationNotice,
  ModerationReadError,
  readModeration,
  useModerationFeed,
  useModerationScope,
} from "./use-moderation-feed";
import type {
  ModerationPost,
  ModerationPostPage,
  ModerationRead,
  PublicationMode,
} from "./use-moderation-feed";

import { UnknownOutcomeError } from "@/features/mission-control/route-answer";
import { READ_FAILED_TOO } from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";

type ReviewBadgeInfo = {
  label: string;
  variant: "success" | "warning" | "destructive-subtle" | "secondary";
};

type PostStatusBadgeInfo = {
  label: string;
  variant:
    | "success"
    | "warning"
    | "destructive-subtle"
    | "secondary"
    | "outline";
};

const REVIEW_STATES = new Map<string, ReviewBadgeInfo>([
  ["submitted", { label: "Waiting for review", variant: "warning" }],
  ["approved", { label: "Approved", variant: "success" }],
  ["rejected", { label: "Not approved", variant: "destructive-subtle" }],
  ["withdrawn", { label: "Withdrawn", variant: "secondary" }],
]);

const POST_STATUSES = new Map<string, PostStatusBadgeInfo>([
  ["published", { label: "Published", variant: "success" }],
  ["pending_review", { label: "Waiting for review", variant: "warning" }],
  ["flagged", { label: "Flagged", variant: "destructive-subtle" }],
  ["hidden", { label: "Hidden", variant: "secondary" }],
  ["draft", { label: "Draft", variant: "outline" }],
  ["archived", { label: "Archived", variant: "secondary" }],
]);

function ReviewMark({ state }: { state: ModerationPost["review_state"] }) {
  const mark = state ? REVIEW_STATES.get(state) : undefined;

  return mark ? <Badge variant={mark.variant}>{mark.label}</Badge> : null;
}

function staffLabel(value: string | null | undefined, fallback: string) {
  const words = value?.trim().replaceAll(/[_-]+/g, " ").toLowerCase();

  return words ? words.charAt(0).toUpperCase() + words.slice(1) : fallback;
}

function PostStatus({ post }: { post: ModerationPost }) {
  if (
    post.status === "published" &&
    (post.review_state !== "approved" || post.worker_withheld !== false)
  ) {
    return null;
  }

  const mark = POST_STATUSES.get(post.status ?? "");

  return (
    <Badge variant={mark?.variant ?? "outline"}>
      {mark?.label ?? staffLabel(post.status, "Status unavailable")}
    </Badge>
  );
}

function bodyText(content: string) {
  const parsed = parseContent(content);

  if (isString(parsed)) {
    return extractPlainText(
      parsed.replaceAll(/<\/(?:p|div|li|h[1-6])>|<br\s*\/?>/gi, " "),
    );
  }

  function words(
    node: Exclude<ReturnType<typeof parseContent>, string>,
  ): string {
    if (node.type === "text") {
      return node.text ?? "";
    }

    if (node.type === "hardBreak") {
      return "\n";
    }

    const text = (node.content ?? []).map(words).join("");

    return (
      text +
      (["paragraph", "heading", "listItem", "blockquote"].includes(
        node.type ?? "",
      )
        ? "\n"
        : "")
    );
  }

  return words(parsed).trim();
}

function LoadError({
  name,
  load,
}: {
  name: string;
  load: Pick<ModerationPostPage, "loadError" | "retry" | "failureView">;
}) {
  const { loadError: error, retry, failureView } = load;

  return (
    <Alert ref={failureView} variant="destructive">
      <AlertTitle>Couldn’t load {name}</AlertTitle>
      <AlertDescription>
        <p>
          {error instanceof ModerationReadError ? (
            <Suspense fallback={error.message}>{error.detail}</Suspense>
          ) : (
            error?.message
          )}
        </p>
        <Button variant="outline" size="sm" onClick={retry}>
          Retry {name}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function ListStatus({ name, message }: { name: string; message?: string }) {
  return (
    <div role="status" aria-label={message ? undefined : `Loading ${name}`}>
      {message ? (
        <Empty>
          <EmptyTitle>{message}</EmptyTitle>
        </Empty>
      ) : (
        <Skeleton className="h-32 w-full" />
      )}
    </div>
  );
}

function RefreshNotice({
  name,
  message,
  load,
}: {
  name: string;
  message: string;
  load: Pick<ModerationPostPage, "retry" | "failureView">;
}) {
  const { retry, failureView } = load;

  return (
    <div ref={failureView}>
      <DataGridRefreshNotice
        className="px-0"
        error={{
          title: `Couldn’t refresh ${name}`,
          message,
          retryLabel: `Retry ${name}`,
          onRetry: retry,
        }}
      />
    </div>
  );
}

function PostFilter({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select<string>
      items={items}
      value={value}
      onValueChange={(next) => {
        if (next) {
          onChange(next);
        }
      }}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function PostPager({ page }: { page: ModerationPostPage }) {
  const { data, offset, previous, next } = page;
  const total = data?.total ?? 0;
  const size = data?.posts.length ?? 0;
  let range = "";

  if (size === 1) {
    range = `Showing update ${offset + 1} of ${total}.`;
  } else if (size > 1) {
    range = `Showing ${offset + 1}–${offset + size} of ${total} updates.`;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p role="status" className="text-sm text-muted-foreground">
        {range}
      </p>
      {previous || next || page.isPending ? (
        <nav aria-label="Update pages" className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!previous}
            focusableWhenDisabled
            onClick={previous}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!next}
            focusableWhenDisabled
            onClick={next}
          >
            Next
          </Button>
        </nav>
      ) : null}
    </div>
  );
}

function Posts({
  page,
  name,
  emptyDescription,
  policies,
  policiesFailed,
  policiesOutdated,
  canSetPolicy,
}: {
  page: ModerationPostPage;
  name: string;
  emptyDescription: string;
  policies: Map<string, PublicationMode> | null;
  policiesFailed: boolean;
  policiesOutdated: boolean;
  canSetPolicy: boolean;
}) {
  const { formatDateTime } = useLocaleFormat();
  const [search, setSearch] = useState("");
  const [visibility, setVisibility] = useState("all");
  const [postType, setPostType] = useState("all");
  const [sort, setSort] = useState("newest");

  const { data, loadError } = page;

  if (!data) {
    return (
      <div className="flex flex-col gap-4">
        <PostPager page={page} />
        {loadError ? (
          <LoadError name={name} load={page} />
        ) : (
          <ListStatus name={name} />
        )}
      </div>
    );
  }

  const filtered =
    search.trim() !== "" || visibility !== "all" || postType !== "all";

  const term = foldForSearch(search.trim());

  const engagement = (post: ModerationPost) =>
    [
      post.like_count,
      post.prayer_count,
      post.fires_count,
      post.comment_count,
    ].reduce<number>((sum, value) => sum + (value ?? 0), 0);

  const updates = data.posts
    .filter(
      (post) =>
        (visibility === "all" || post.visibility === visibility) &&
        (postType === "all" || post.post_type === postType) &&
        foldForSearch(
          `${post.title ?? ""} ${bodyText(post.content ?? "")} ${authorName(post.author)}`,
        ).includes(term),
    )
    // filter() returns a fresh array, so sorting it in place is safe.
    .sort((a, b) =>
      sort === "engagement"
        ? engagement(b) - engagement(a)
        : (sort === "oldest" ? 1 : -1) *
          (a.created_at ?? "").localeCompare(b.created_at ?? ""),
    );

  const values = (
    key: "visibility" | "post_type",
    label: string,
    selected: string,
  ) => [
    { value: "all", label },
    ...[
      ...new Set(
        [...data.posts.map((post) => post[key]), selected].filter(
          (value): value is string => Boolean(value) && value !== "all",
        ),
      ),
    ].map((value) => ({
      value,
      label: staffLabel(value, "Unavailable"),
    })),
  ];

  return (
    <div className="flex flex-col gap-2 sm:gap-4">
      <PostPager page={page} />
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Search loaded updates"
          placeholder="Search loaded updates…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <PostFilter
          label="Filter visibility"
          items={values("visibility", "All visibility", visibility)}
          value={visibility}
          onChange={setVisibility}
        />
        <PostFilter
          label="Filter post type"
          items={values("post_type", "All types", postType)}
          value={postType}
          onChange={setPostType}
        />
        <PostFilter
          label="Sort updates"
          items={[
            { value: "newest", label: "Newest" },
            { value: "oldest", label: "Oldest" },
            { value: "engagement", label: "Engagement" },
          ]}
          value={sort}
          onChange={setSort}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Search, filters and sorting apply to these loaded updates only.{" "}
        <span role="status">{filtered ? `${updates.length} match.` : ""}</span>
      </p>
      {updates.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              {filtered ? "No updates match" : "No updates in this list"}
            </EmptyTitle>
            <EmptyDescription>
              {filtered ? "Try another search or filter." : emptyDescription}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="flex flex-col gap-4">
          {updates.map((post) => (
            <li key={post.id}>
              <Card data-review-card={post.id} data-review-page={page.offset}>
                <CardHeader>
                  <CardTitle role="heading" aria-level={3}>
                    {post.title || authorName(post.author)}
                  </CardTitle>
                  {post.title ? (
                    <p className="text-sm text-muted-foreground">
                      By {authorName(post.author)}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <ReviewMark state={post.review_state} />
                    {post.worker_withheld ? (
                      <Badge variant="destructive-subtle">Withheld</Badge>
                    ) : null}
                    <PostStatus post={post} />
                    <Badge variant="outline">
                      {staffLabel(post.post_type, "Post type unavailable")}
                    </Badge>
                    <Badge variant="outline">
                      {staffLabel(post.visibility, "Visibility unavailable")}
                    </Badge>
                  </div>
                  {post.created_at ? (
                    <time
                      className="text-xs text-muted-foreground"
                      dateTime={post.created_at}
                    >
                      {formatDateTime(post.created_at, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </time>
                  ) : null}
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {post.content ? (
                    <PostContent value={post.content} />
                  ) : (
                    <p className="text-sm text-muted-foreground">No content</p>
                  )}
                  {post.worker_withheld ? (
                    <p className="text-sm text-muted-foreground">
                      Withheld while its worker is restricted: off every feed
                      but its author’s and a reviewer’s.
                    </p>
                  ) : null}
                  {post.review_reason &&
                  (post.review_state === "rejected" ||
                    post.review_state === "withdrawn") ? (
                    <p className="text-sm text-muted-foreground">
                      Reason: {post.review_reason}
                    </p>
                  ) : null}
                  {post.ministry_assignment_id &&
                  !policies &&
                  policiesFailed ? (
                    <p className="text-sm text-muted-foreground">
                      Publication policy unavailable
                    </p>
                  ) : null}
                  {post.ministry_assignment_id && policies ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm text-muted-foreground">
                        {authorName(post.author)}’s updates{" "}
                        {policies.get(post.ministry_assignment_id) ===
                        "automatic"
                          ? "publish without review if staff have confirmed the missionary’s security level as Standard and the missionary is not marked do not publish"
                          : "wait for review"}
                      </p>
                      {canSetPolicy ? (
                        <PublicationPolicyDialog
                          ministryAssignmentId={post.ministry_assignment_id}
                          author={authorName(post.author)}
                          outdated={
                            policiesOutdated || Boolean(page.refreshError)
                          }
                          mode={
                            policies.get(post.ministry_assignment_id) ??
                            "review"
                          }
                        />
                      ) : null}
                    </div>
                  ) : null}
                  <UpdateReviewActions
                    post={post}
                    name={post.title || authorName(post.author)}
                    outdated={Boolean(page.refreshError)}
                  />
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Notice = { text: string; times: number };

function ModerationQueuePage({
  notice,
  updatesId,
}: {
  notice: ReactNode;
  updatesId: string;
}) {
  const { posts, review, comments, policies } = useModerationFeed();
  const missionControl = useMC();

  const canSetPolicy = missionControl.hasCapability(
    "safety.restrict_publication",
  );

  const policyModes = policies.data
    ? new Map(
        policies.data.policies
          .filter((policy) => policy.path === "update")
          .map((policy) => [policy.ministry_assignment_id, policy.mode]),
      )
    : null;

  const [selectedTab, setSelectedTab] = useState<string | null>(null);

  const tab = selectedTab ?? (review.data?.total === 0 ? "all" : "review");

  let reviewCountState: "loading" | "unavailable" | "ready" = "ready";

  if (review.isPending) {
    reviewCountState = "loading";
  } else if (review.loadError) {
    reviewCountState = "unavailable";
  }

  const postList = (
    page: ModerationPostPage,
    name: string,
    emptyDescription: string,
  ) => (
    <Posts
      page={page}
      name={name}
      emptyDescription={emptyDescription}
      policies={policyModes}
      policiesFailed={Boolean(policies.loadError)}
      policiesOutdated={Boolean(policies.refreshError)}
      canSetPolicy={canSetPolicy}
    />
  );

  let commentsCardContent: ReactNode;

  if (comments.loadError) {
    commentsCardContent = <LoadError name="comments" load={comments} />;
  } else if (comments.data === undefined) {
    commentsCardContent = <ListStatus name="comments" />;
  } else if (comments.data.comments.length === 0) {
    const { total } = comments.data;
    let message = "No recent comments to show.";

    if (total === 0) {
      message = "No comments yet.";
    } else if (total === null) {
      message += " Total unavailable.";
    }

    commentsCardContent = comments.refreshError ? (
      <div className="flex flex-col gap-4">
        <RefreshNotice
          name="comments"
          message="The comments and their count may be out of date."
          load={comments}
        />
        <ListStatus name="comments" message={message} />
      </div>
    ) : (
      <ListStatus name="comments" message={message} />
    );
  } else {
    commentsCardContent = (
      <div className="flex flex-col gap-4">
        {comments.refreshError ? (
          <RefreshNotice
            name="comments"
            message="The comments and their count may be out of date."
            load={comments}
          />
        ) : null}
        <p className="text-sm text-muted-foreground">
          {comments.data.total === null
            ? `Showing up to 20 recent comments; total unavailable.`
            : `Showing the latest ${comments.data.comments.length} of ${comments.data.total} comments.`}
        </p>
        <ul className="flex flex-col gap-4">
          {comments.data.comments.map((comment) => (
            <li key={comment.id}>
              <p className="text-sm font-medium">
                {authorName(comment.author)}
              </p>
              <RichTextViewer value={comment.content ?? ""} />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <PageShell title="Moderation" density="compact">
      <div className="flex flex-col gap-4 sm:gap-6">
        {notice}
        <Alert role="note">
          <AlertTitle>Updates wait for review</AlertTitle>
          <AlertDescription>
            A missionary’s update reaches partners once someone other than its
            author approves it, unless staff have confirmed the missionary’s
            security level as Standard, the missionary is not marked do not
            publish and their publication policy publishes it without review.
            You can’t hide, pin or delete posts here. Manage website updates in
            Web Studio.
          </AlertDescription>
        </Alert>
        {posts.refreshError ? (
          <RefreshNotice
            name="posts"
            message="The posts and their counts may be out of date. Refresh before making decisions in All posts."
            load={posts}
          />
        ) : null}
        {review.refreshError ? (
          <RefreshNotice
            name="review queue"
            message="The review queue and its count may be out of date. Refresh before making decisions in the queue."
            load={review}
          />
        ) : null}
        {posts.loadError ? null : (
          <MetricGrid label="Moderation summary">
            <MetricCard
              compactOnPhone
              label="Posts"
              state={posts.isPending ? "loading" : "ready"}
              value={posts.data?.stats.total}
              detail="Organization total"
            />
            <MetricCard
              compactOnPhone
              label="Flagged posts"
              state={posts.isPending ? "loading" : "ready"}
              value={posts.data?.stats.flagged}
              detail="Flagged by readers"
            />
            <MetricCard
              compactOnPhone
              label="Waiting for review"
              state={reviewCountState}
              unavailableReason="Couldn’t load the review count."
              value={review.data?.total}
              detail="From missionaries"
            />
            <MetricCard
              compactOnPhone
              label="Hidden posts"
              state={posts.isPending ? "loading" : "ready"}
              value={posts.data?.stats.hidden}
              detail="Off the feed"
            />
          </MetricGrid>
        )}
        <div className="grid grid-cols-1 gap-4 sm:gap-6 xl:grid-cols-12">
          <section
            id={updatesId}
            aria-labelledby={`${updatesId}-heading`}
            className="min-w-0 space-y-4 xl:col-span-8"
          >
            <h2 id={`${updatesId}-heading`} className="sr-only">
              Updates
            </h2>
            {policies.loadError ? (
              <LoadError name="publication policies" load={policies} />
            ) : null}
            {policies.refreshError ? (
              <RefreshNotice
                name="publication policies"
                message="The publication policies may be out of date. Refresh before editing them."
                load={policies}
              />
            ) : null}
            <Tabs value={tab} onValueChange={setSelectedTab}>
              <TabsList aria-label="Moderation lists">
                <TabsTrigger value="review">Queue</TabsTrigger>
                <TabsTrigger value="all">All posts</TabsTrigger>
                <TabsTrigger value="profiles">Profiles</TabsTrigger>
              </TabsList>
              <TabsContent value="review">
                {postList(
                  review,
                  "review queue",
                  "Only updates awaiting review appear here. See All posts for other updates.",
                )}
              </TabsContent>
              <TabsContent value="profiles">
                <ProfileReviewList
                  policies={policies.data?.policies}
                  policiesOutdated={Boolean(policies.refreshError)}
                  canSetPolicy={canSetPolicy}
                />
              </TabsContent>
              <TabsContent value="all">
                {postList(
                  posts,
                  "posts",
                  "Ministry updates will appear here when they are posted.",
                )}
              </TabsContent>
            </Tabs>
            {posts.loadError && tab !== "all" ? (
              <LoadError name="post counts" load={posts} />
            ) : null}
          </section>
          <section
            aria-labelledby="moderation-comments"
            className="xl:col-span-4"
          >
            <Card>
              <CardHeader>
                <CardTitle
                  role="heading"
                  aria-level={2}
                  id="moderation-comments"
                >
                  Recent comments
                </CardTitle>
              </CardHeader>
              <CardContent>{commentsCardContent}</CardContent>
            </Card>
          </section>
        </div>
      </div>
    </PageShell>
  );
}

export default function ContentModerationPage() {
  const id = useId();
  const queryClient = useQueryClient();
  const scope = useModerationScope();
  const updatesId = useId();

  const decisions = useRereadAfterUnknown<ModerationRead>(
    [...scope, "decisions"],
    { refetch: () => readModeration(queryClient, scope) },
  );

  const [notices, setNotices] = useState<ReadonlyMap<string, Notice>>(
    () => new Map(),
  );

  const [deferred, setDeferred] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [actions] = useState(() => {
    const sent = new Map<string, number>();
    const reported = new Map<string, number>();
    const dialogs = new Set<string>();
    const pending = new Map<string, string>();

    const announce = (key: string, text: string) =>
      setNotices((current) =>
        new Map(current).set(key, {
          text,
          times: (current.get(key)?.times ?? 0) + 1,
        }),
      );

    const defer = () => setDeferred(new Set(pending.keys()));

    const focus = reviewFocus({
      region: () => document.querySelector<HTMLElement>(`[id="${updatesId}"]`),
      dialogOpen: () => dialogs.size > 0,
    });

    return {
      ...focus,
      dialogVisibility: (dialogId: string, visible: boolean) => {
        if (visible) {
          dialogs.add(dialogId);
        } else if (dialogs.delete(dialogId) && dialogs.size === 0) {
          for (const [key, text] of pending) {
            announce(key, text);
          }

          pending.clear();
          defer();
          focus.settled();
        }
      },
      announce: (key: string, text: string) => {
        if (dialogs.size === 0) {
          announce(key, text);

          return;
        }

        pending.set(key, text);
        defer();
      },
      settle: (key: string) => {
        if (pending.delete(key)) {
          defer();
        }

        setNotices((current) => {
          if (!current.has(key)) {
            return current;
          }

          const next = new Map(current);
          next.delete(key);

          return next;
        });
      },
      begin: (key: string) => {
        const turn = (sent.get(key) ?? 0) + 1;
        sent.set(key, turn);

        return {
          latest: () => sent.get(key) === turn,
          report: () => {
            if ((reported.get(key) ?? 0) >= turn) {
              return false;
            }

            reported.set(key, turn);

            return true;
          },
        };
      },
    };
  });

  const shown = new Map(notices);

  for (const [key, write] of Object.entries(decisions.holds)) {
    if (!shown.has(key) && !deferred.has(key)) {
      shown.set(key, { text: write.message, times: 0 });
    }
  }

  return (
    <ModerationNotice
      value={{
        unconfirmed: (key, text, shows) => {
          actions.announce(key, text);
          decisions.afterWriteError(new UnknownOutcomeError(text), key, shows);
        },
        settle: actions.settle,
        held: decisions.held,
        dialogVisibility: actions.dialogVisibility,
        begin: actions.begin,
        acting: actions.acting,
        settled: actions.settled,
      }}
    >
      <ModerationQueuePage
        updatesId={updatesId}
        notice={[...shown].map(([key, notice], index) => {
          const held = decisions.held(key);
          let noticeAction: ReactNode = null;

          if (!held) {
            noticeAction = (
              <Button
                variant="outline"
                size="sm"
                aria-describedby={`${id}-notice-${index}`}
                onClick={() => actions.settle(key)}
              >
                Dismiss
              </Button>
            );
          } else if (decisions.readFailed) {
            noticeAction = (
              <Button
                variant="outline"
                size="sm"
                aria-describedby={`${id}-notice-${index}`}
                onClick={decisions.readAgain}
              >
                Reload moderation data
              </Button>
            );
          }

          return (
            <Alert key={`${key}:${notice.times}`} variant="warning">
              <AlertTitle>Not confirmed</AlertTitle>
              <AlertDescription>
                <p id={`${id}-notice-${index}`}>{notice.text}</p>
                {held && decisions.readFailed ? <p>{READ_FAILED_TOO}</p> : null}
                {noticeAction}
              </AlertDescription>
            </Alert>
          );
        })}
      />
    </ModerationNotice>
  );
}
