"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { useMC } from "@asym/lib/mission-control/context";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";

export interface ModerationAuthor {
  full_name?: string | null;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
}
export interface ModerationPost {
  id: string;
  title: string | null;
  content: string;
  post_type: string;
  status: string;
  review_state?: "submitted" | "approved" | "rejected" | "withdrawn" | null;
  review_reason?: string | null;
  content_version?: number | null;
  worker_withheld?: boolean | null;
  ministry_assignment_id?: string | null;
  visibility: string;
  created_at: string;
  like_count?: number | null;
  prayer_count?: number | null;
  fires_count?: number | null;
  comment_count?: number | null;
  author: ModerationAuthor | null;
}
export interface ModerationComment {
  id: string;
  content: string;
  created_at: string;
  author: ModerationAuthor | null;
}
export interface ModerationPostsResponse {
  posts: ModerationPost[];
  total: number;
  stats: { total: number; flagged: number; hidden: number; waiting?: number };
}
export type PublicationMode = "review" | "automatic";
export interface PublicationPolicy {
  ministry_assignment_id: string;
  path: "update" | "profile";
  mode: PublicationMode;
  reason: string;
}
interface PoliciesResponse {
  policies: PublicationPolicy[];
}
interface CommentsResponse {
  comments: ModerationComment[];
  total: number | null;
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await ownApiFetch(url, {
    signal,
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? "Could not load moderation data.");
  }
  return (await response.json()) as T;
}

export function useModerationFeed() {
  const { tenant, user, role } = useMC();
  const identity = [tenant?.id, user?.id, user?.role, role];
  const options = {
    // The endpoint resolves tenant and permissions from the session cookie.
    // Shell identity only partitions the cache; it is not a read prerequisite.
    retry: false,
    staleTime: 30_000,
    gcTime: 0,
    refetchOnWindowFocus: false,
  } as const;
  const posts = useQuery({
    ...options,
    queryKey: ["moderation", ...identity, "posts"],
    queryFn: ({ signal }) =>
      getJson<ModerationPostsResponse>("/api/admin/posts?limit=100", signal),
  });
  const review = useQuery({
    ...options,
    queryKey: ["moderation", ...identity, "review"],
    queryFn: ({ signal }) =>
      getJson<ModerationPostsResponse>(
        "/api/admin/posts?reviewState=submitted&status=published&limit=100",
        signal,
      ),
  });
  const comments = useQuery({
    ...options,
    queryKey: ["moderation", ...identity, "comments"],
    queryFn: ({ signal }) =>
      getJson<CommentsResponse>("/api/admin/comments?limit=20", signal),
  });
  const policies = useQuery({
    ...options,
    queryKey: ["moderation", ...identity, "policies"],
    queryFn: ({ signal }) =>
      getJson<PoliciesResponse>("/api/admin/publication-policies", signal),
  });
  return { posts, review, comments, policies };
}

export interface ModerationProfileWorker {
  display_name: string;
  public_alias: string | null;
  security_level: "standard" | "sensitive" | "restricted" | "high_risk";
  security_level_source: "manual" | "country_default" | "unreviewed_default";
  do_not_publish: boolean;
}

export interface ModerationProfile {
  id: string;
  ministry_assignment_id: string;
  display_name: string | null;
  story: string | null;
  tagline: string | null;
  photo_asset_id: string | null;
  review_state: "submitted" | "approved" | "rejected" | "withdrawn";
  worker?: ModerationProfileWorker | null;
}

export function useProfileReviews(offset: number) {
  const { tenant, user, role } = useMC();
  return useQuery({
    queryKey: [
      "moderation",
      tenant?.id,
      user?.id,
      user?.role,
      role,
      "profiles",
      offset,
    ],
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) =>
      getJson<{ revisions: ModerationProfile[]; hasMore: boolean }>(
        `/api/admin/profile-revisions?offset=${offset}`,
        signal,
      ),
  });
}

export function authorName(author: ModerationAuthor | null) {
  return (
    author?.full_name?.trim() ||
    [author?.first_name, author?.last_name].filter(Boolean).join(" ").trim() ||
    "Unknown person"
  );
}

export const ModerationNotice = createContext<{
  announce: (key: string, notice: string) => void;
  settle: (key: string) => void;
  dialogVisibility: (id: string, visible: boolean) => void;
  begin: (key: string) => { latest: () => boolean; report: () => boolean };
}>({
  announce: () => undefined,
  settle: () => undefined,
  dialogVisibility: () => undefined,
  begin: () => ({ latest: () => true, report: () => true }),
});

type Sent = { status: number | null; error: string | null; unknown: boolean };

const UNWRITTEN = new Set([502, 503, 504]);

async function sendJson(
  url: string,
  method: "POST" | "PUT",
  body: unknown,
  refused: string,
): Promise<Sent> {
  const response = await ownApiFetch(url, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!response) return { status: null, error: null, unknown: true };
  if (response.ok)
    return { status: response.status, error: null, unknown: false };
  const answer = (await response.json().catch(() => null)) as {
    error?: unknown;
    code?: unknown;
  } | null;
  if (answer?.code === "UNCONFIRMED" || UNWRITTEN.has(response.status))
    return { status: response.status, error: null, unknown: true };
  if (typeof answer?.error === "string")
    return { status: response.status, error: answer.error, unknown: false };
  return response.status < 500
    ? { status: response.status, error: refused, unknown: false }
    : { status: response.status, error: null, unknown: true };
}

type ReviewTarget = Pick<ModerationPost, "id" | "content_version"> & {
  name: string;
};

export function useModerationActions() {
  const queryClient = useQueryClient();
  const notices = useContext(ModerationNotice);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["moderation"] });
  const newestListed = (id: string) => {
    let latest: ModerationPost | null = null;
    for (const [, data] of queryClient.getQueriesData<
      Partial<ModerationPostsResponse>
    >({ queryKey: ["moderation"] }))
      for (const post of data?.posts ?? [])
        if (
          post.id === id &&
          (latest === null ||
            (post.content_version ?? 0) > (latest.content_version ?? 0))
        )
          latest = post;
    return latest;
  };
  const decide = async (
    post: ReviewTarget,
    decision: "approve" | "reject" | "withdraw",
    reason?: string,
  ): Promise<Sent> => {
    const key = `post:${post.id}`;
    const request = notices.begin(key);
    const sent = await sendJson(
      `/api/admin/posts/${encodeURIComponent(post.id)}/review`,
      "POST",
      decision === "withdraw"
        ? { decision, reason }
        : {
            decision,
            version: post.content_version,
            ...(reason === undefined ? {} : { reason }),
          },
      "Nothing was changed. Reload the update and try again.",
    );
    if (sent.unknown && request.report())
      notices.announce(
        key,
        `Couldn’t confirm whether your decision on “${post.name}” went through. Check the update before you try again.`,
      );
    else if (
      sent.status !== null &&
      (sent.status < 300 || sent.status === 409) &&
      request.report()
    )
      notices.settle(key);
    await refresh();
    return request.latest()
      ? sent
      : { status: null, error: null, unknown: false };
  };
  return {
    review: async (
      post: ReviewTarget,
      decision: "approve" | "withdraw",
      reason?: string,
    ) => (await decide(post, decision, reason)).error,
    reject: async (post: ReviewTarget, reason: string) => {
      const sent = await decide(post, "reject", reason);
      const latest = sent.status === 409 ? newestListed(post.id) : null;
      return {
        error: sent.error,
        changedTo:
          latest && latest.content_version !== post.content_version
            ? latest
            : null,
      };
    },
    decideProfile: async (
      revision: ModerationProfile,
      decision: "approve" | "reject" | "withdraw",
      reason?: string,
    ) => {
      const key = `profile:${revision.id}`;
      const request = notices.begin(key);
      const result = await sendJson(
        "/api/admin/profile-revisions",
        "POST",
        { revisionId: revision.id, decision, reason },
        "The profile decision failed.",
      );
      if (result.unknown && request.report())
        notices.announce(
          key,
          `Couldn’t confirm your decision on ${revision.worker?.display_name?.trim() || revision.display_name || "this profile"}. Check its status before trying again.`,
        );
      else if (
        result.status !== null &&
        (result.status < 300 || result.status === 409) &&
        request.report()
      )
        notices.settle(key);
      await refresh();
      return request.latest() ? result.error : null;
    },
    setPolicy: async (
      policy: {
        ministryAssignmentId: string;
        path: PublicationPolicy["path"];
        mode: PublicationMode;
        reason: string;
      },
      author: string,
    ) => {
      const key = `policy:${policy.ministryAssignmentId}:${policy.path}`;
      const request = notices.begin(key);
      const sent = await sendJson(
        "/api/admin/publication-policies",
        "PUT",
        policy,
        "Nothing was changed. Reload the policy and try again.",
      );
      if (sent.unknown && request.report())
        notices.announce(
          key,
          `Couldn’t confirm whether your change to ${author}’s publication policy went through. Check the policy before you try again.`,
        );
      else if (sent.status !== null && sent.status < 300 && request.report())
        notices.settle(key);
      await refresh();
      return request.latest() ? sent.error : null;
    },
  };
}
