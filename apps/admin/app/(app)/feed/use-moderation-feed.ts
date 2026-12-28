"use client";

import {
  moderationCommentsAnswerSchema,
  moderationPostsAnswerSchema,
  moderationReceiptSchema,
  moderationUnconfirmedSchema,
  profileRevisionsAnswerSchema,
  publicationPoliciesAnswerSchema,
} from "@asym/api/admin/moderation-answers";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import { useMC } from "@asym/lib/mission-control/context";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  QueryClient,
  QueryKey,
  UseQueryResult,
} from "@tanstack/react-query";
import { createContext, useContext, useState } from "react";
import { toast } from "sonner";

import type { ReadResult } from "@/features/mission-control/use-reread-after-unknown";
import type {
  ModerationPostsAnswer,
  ProfileRevisionsAnswer,
  PublicationPoliciesAnswer,
  moderationAuthorSchema,
  moderationPostSchema,
  moderationProfileSchema,
  publicationPolicySchema,
} from "@asym/api/admin/moderation-answers";
import type { z } from "zod";

import {
  readRefusalError,
  readRouteAnswer,
  readRouteBody,
} from "@/features/mission-control/route-answer";

export type ModerationAuthor = z.infer<typeof moderationAuthorSchema>;

export type ModerationPost = z.infer<typeof moderationPostSchema>;

export type ModerationPostsResponse = ModerationPostsAnswer;

export type PublicationPolicy = z.infer<typeof publicationPolicySchema>;

export type PublicationMode = PublicationPolicy["mode"];

const LOAD_REFUSED = "Could not load moderation data.";
const LOAD_UNREAD = "The moderation data couldn’t be read.";

export class ModerationReadError extends Error {
  override name = "ModerationReadError";

  readonly status: number;

  readonly detail: Promise<string>;

  constructor(response: Response) {
    super(LOAD_REFUSED);
    this.status = response.status;
    this.detail = readRouteBody(response).then(
      (body) => readRefusalError(body) ?? LOAD_REFUSED,
    );
  }
}

async function getAnswer<Schema extends z.ZodType>(
  url: string,
  schema: Schema,
  signal: AbortSignal,
): Promise<z.output<Schema>> {
  let response: Response;

  try {
    response = await ownApiFetch(url, {
      signal,
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
  } catch (error) {
    throw new Error(LOAD_UNREAD, { cause: error });
  }

  if (!response.ok) {
    throw new ModerationReadError(response);
  }

  return await readRouteAnswer(response, schema, {
    refused: LOAD_REFUSED,
    unread: LOAD_UNREAD,
  });
}

export function useModerationScope() {
  const { tenant, user, role } = useMC();

  return ["moderation", tenant?.id, user?.id, user?.role, role] as const;
}

const options = {
  // The endpoint resolves tenant and permissions from the session cookie.
  // Shell identity only partitions the cache; it is not a read prerequisite.
  staleTime: 30_000,
  gcTime: 0,
  refetchOnWindowFocus: false,
} as const;

const POST_PAGE_SIZE = 100;

function useModerationLoad<T>(query: UseQueryResult<T>, key: QueryKey) {
  const { error, retry, failureView } = useLoadRetry({
    error: query.error,
    loading: query.isFetching,
    onRetry: () => query.refetch({ cancelRefetch: false }),
    landing: pageHeading,
    resetKey: JSON.stringify(key),
  });

  const kept = readKeptLoad({
    data: query.data,
    error: query.isPending ? error : query.error,
  });

  return {
    ...kept,
    isPending: query.isPending && !kept.loadError,
    retry,
    failureView,
  };
}

function usePostPage(scope: ModerationScope, list: "posts" | "review") {
  const [offset, setOffset] = useState(0);
  const queryKey = [...scope, list, offset];

  const query = useQuery({
    ...options,
    ...useListLoadOptions([...scope, "posts"], 0),
    queryKey,
    queryFn: ({ signal }) => {
      const filter =
        list === "review" ? "reviewState=submitted&status=published&" : "";

      return getAnswer(
        `/api/admin/posts?${filter}limit=${POST_PAGE_SIZE}&offset=${offset}`,
        moderationPostsAnswerSchema,
        signal,
      );
    },
  });

  const kept = useModerationLoad(query, queryKey);

  if (kept.data && offset > 0 && offset >= kept.data.total) {
    const lastPage = Math.max(
      0,
      Math.ceil(kept.data.total / POST_PAGE_SIZE) - 1,
    );

    setOffset(lastPage * POST_PAGE_SIZE);
  }

  return {
    ...kept,
    offset,
    previous: offset > 0 ? () => setOffset(offset - POST_PAGE_SIZE) : undefined,
    next:
      kept.data && offset + POST_PAGE_SIZE < kept.data.total
        ? () => setOffset(offset + POST_PAGE_SIZE)
        : undefined,
  };
}

export type ModerationPostPage = ReturnType<typeof usePostPage>;

export function useModerationFeed() {
  const scope = useModerationScope();
  const posts = usePostPage(scope, "posts");
  const review = usePostPage(scope, "review");
  const commentsKey = [...scope, "comments"];
  const policiesKey = [...scope, "policies"];

  const comments = useQuery({
    ...options,
    ...useListLoadOptions(commentsKey, 0),
    queryKey: commentsKey,
    queryFn: ({ signal }) =>
      getAnswer(
        "/api/admin/comments?limit=20",
        moderationCommentsAnswerSchema,
        signal,
      ),
  });

  const policies = useQuery({
    ...options,
    ...useListLoadOptions(policiesKey, 0),
    queryKey: policiesKey,
    queryFn: ({ signal }) =>
      getAnswer(
        "/api/admin/publication-policies",
        publicationPoliciesAnswerSchema,
        signal,
      ),
  });

  return {
    posts,
    review,
    comments: useModerationLoad(comments, commentsKey),
    policies: useModerationLoad(policies, policiesKey),
  };
}

export type ModerationProfile = z.infer<typeof moderationProfileSchema>;

type ModerationScope = ReturnType<typeof useModerationScope>;

function profileReviews(scope: ModerationScope, offset: number) {
  return queryOptions({
    queryKey: [...scope, "profiles", offset],
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) =>
      getAnswer(
        `/api/admin/profile-revisions?offset=${offset}`,
        profileRevisionsAnswerSchema,
        signal,
      ),
  });
}

export function useProfileReviews(offset: number) {
  const scope = useModerationScope();
  const page = profileReviews(scope, offset);

  const query = useQuery({
    ...page,
    ...useListLoadOptions([...scope, "profiles"], 0),
  });

  return useModerationLoad(query, page.queryKey);
}

export type ModerationRead = {
  posts: ModerationPost[];
  profiles: ModerationProfile[];
  policies: PublicationPolicy[] | null;
};

type Shows = (read: ModerationRead | undefined) => boolean;

export const decisionKey = {
  post: (id: string) => `post:${id}`,
  profile: (id: string) => `profile:${id}`,
  policy: (ministryAssignmentId: string, path: PublicationPolicy["path"]) =>
    `policy:${ministryAssignmentId}:${path}`,
};

export async function readModeration(
  queryClient: QueryClient,
  scope: ModerationScope,
): Promise<ReadResult<ModerationRead>> {
  const cache = queryClient.getQueryCache();

  const before = new Map(
    cache
      .findAll({ queryKey: scope })
      .map((query) => [query, query.state.dataUpdateCount]),
  );

  await queryClient.refetchQueries({ queryKey: scope, type: "active" });

  for (
    let fetching = cache.findAll({ queryKey: scope, fetchStatus: "fetching" });
    fetching.length > 0;
    fetching = cache.findAll({ queryKey: scope, fetchStatus: "fetching" })
  ) {
    await Promise.all(
      fetching.map((query) => query.fetch().catch(() => undefined)),
    );
  }

  const read: ModerationRead = { posts: [], profiles: [], policies: null };
  let answered = false;

  for (const query of cache.findAll({ queryKey: scope })) {
    if (
      query.state.status !== "success" ||
      query.state.dataUpdateCount <= (before.get(query) ?? 0)
    ) {
      continue;
    }

    answered = true;
    const kind = query.queryKey[scope.length];

    if (kind === "posts" || kind === "review") {
      read.posts.push(
        ...(queryClient.getQueryData<ModerationPostsAnswer>(query.queryKey)
          ?.posts ?? []),
      );
    } else if (kind === "profiles") {
      read.profiles.push(
        ...(queryClient.getQueryData<ProfileRevisionsAnswer>(query.queryKey)
          ?.revisions ?? []),
      );
    } else if (kind === "policies") {
      read.policies =
        queryClient.getQueryData<PublicationPoliciesAnswer>(query.queryKey)
          ?.policies ?? null;
    }
  }

  if (
    cache.findAll({ queryKey: [...scope, "profiles"], type: "active" })
      .length === 0
  ) {
    const first = await queryClient
      .query(profileReviews(scope, 0))
      .catch(() => null);

    if (first) {
      answered = true;
      read.profiles.push(...first.revisions);
    }
  }

  return { isSuccess: answered, data: read };
}

export function authorName(author: ModerationAuthor | null) {
  return (
    author?.full_name?.trim() ||
    [author?.first_name, author?.last_name].filter(Boolean).join(" ").trim() ||
    "Unknown person"
  );
}

export function workerLabel(revision: ModerationProfile): string {
  return (
    revision.worker?.display_name?.trim() ||
    `Worker ${revision.ministry_assignment_id.slice(0, 8)}`
  );
}

export const ModerationNotice = createContext<{
  unconfirmed: (key: string, notice: string, shows: Shows) => void;
  settle: (key: string) => void;
  held: (key: string) => boolean;
  dialogVisibility: (id: string, visible: boolean) => void;
  begin: (key: string) => { latest: () => boolean; report: () => boolean };
  acting: (from: HTMLElement | null) => void;
  settled: () => void;
}>({
  unconfirmed: () => undefined,
  settle: () => undefined,
  held: () => false,
  dialogVisibility: () => undefined,
  begin: () => ({ latest: () => true, report: () => true }),
  acting: () => undefined,
  settled: () => undefined,
});

type Sent = { status: number | null; error: string | null; unknown: boolean };

const UNWRITTEN = new Set([502, 503, 504]);

type ModerationRequestBody =
  | {
      decision: "approve" | "reject" | "withdraw";
      version?: ModerationPost["content_version"];
      reason?: string;
    }
  | {
      revisionId: string;
      decision: "approve" | "reject" | "withdraw";
      reason?: string;
    }
  | {
      ministryAssignmentId: string;
      path: PublicationPolicy["path"];
      mode: PublicationMode;
      reason: string;
    };

async function sendJson(
  url: string,
  method: "POST" | "PUT",
  body: ModerationRequestBody,
  refused: string,
): Promise<Sent> {
  const response = await ownApiFetch(url, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);

  if (!response) {
    return { status: null, error: null, unknown: true };
  }

  const answer: unknown = await response.json().catch(() => null);

  if (response.ok) {
    return {
      status: response.status,
      error: null,
      unknown: !moderationReceiptSchema.safeParse(answer).success,
    };
  }

  if (
    moderationUnconfirmedSchema.safeParse(answer).success ||
    UNWRITTEN.has(response.status)
  ) {
    return { status: response.status, error: null, unknown: true };
  }

  const said = readRefusalError(answer);

  if (said) {
    return { status: response.status, error: said, unknown: false };
  }

  return response.status < 500
    ? { status: response.status, error: refused, unknown: false }
    : { status: response.status, error: null, unknown: true };
}

function announceDone(
  { status, unknown }: Sent,
  request: { latest: () => boolean },
  text: string,
) {
  if (!unknown && status !== null && status < 300 && request.latest()) {
    toast.success(text);
  }
}

const UPDATE_OUTCOMES = {
  approve: "was approved",
  reject: "was not approved",
  withdraw: "was withdrawn",
} as const;

const PROFILE_OUTCOMES = {
  approve: "was approved",
  reject: "was rejected",
  withdraw: "was withdrawn",
} as const;

type ReviewTarget = Pick<ModerationPost, "id" | "content_version"> & {
  name: string;
};

export function useModerationActions() {
  const queryClient = useQueryClient();
  const scope = useModerationScope();
  const notices = useContext(ModerationNotice);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["moderation"] });

  const newestListed = (id: string) => {
    let latest: ModerationPost | null = null;

    for (const [, data] of queryClient.getQueriesData<
      Partial<ModerationPostsResponse>
    >({ queryKey: scope })) {
      for (const post of data?.posts ?? []) {
        if (
          post.id === id &&
          (latest === null ||
            (post.content_version ?? 0) > (latest.content_version ?? 0))
        ) {
          latest = post;
        }
      }
    }

    return latest;
  };

  const decide = async (
    post: ReviewTarget,
    decision: "approve" | "reject" | "withdraw",
    reason?: string,
  ): Promise<Sent> => {
    const key = decisionKey.post(post.id);
    const request = notices.begin(key);

    let reviewBody: ModerationRequestBody;

    if (decision === "withdraw") {
      reviewBody = { decision, reason };
    } else if (reason === undefined) {
      reviewBody = { decision, version: post.content_version };
    } else {
      reviewBody = { decision, version: post.content_version, reason };
    }

    const sent = await sendJson(
      `/api/admin/posts/${encodeURIComponent(post.id)}/review`,
      "POST",
      reviewBody,
      "Nothing was changed. Reload the update and try again.",
    );

    if (sent.unknown && request.report()) {
      notices.unconfirmed(
        key,
        `Couldn’t confirm whether your decision on “${post.name}” went through. Check the update before you try again.`,
        (read) => read?.posts.some((shown) => shown.id === post.id) ?? false,
      );
    } else if (
      sent.status !== null &&
      (sent.status < 300 || sent.status === 409) &&
      request.report()
    ) {
      notices.settle(key);
    }

    announceDone(sent, request, `“${post.name}” ${UPDATE_OUTCOMES[decision]}.`);
    await refresh();

    return request.latest()
      ? sent
      : { status: null, error: null, unknown: false };
  };

  return {
    held: {
      post: (id: string) => notices.held(decisionKey.post(id)),
      profile: (id: string) => notices.held(decisionKey.profile(id)),
      policy: (ministryAssignmentId: string, path: PublicationPolicy["path"]) =>
        notices.held(decisionKey.policy(ministryAssignmentId, path)),
    },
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
      const key = decisionKey.profile(revision.id);
      const request = notices.begin(key);

      const result = await sendJson(
        "/api/admin/profile-revisions",
        "POST",
        { revisionId: revision.id, decision, reason },
        "The profile decision failed.",
      );

      if (result.unknown && request.report()) {
        notices.unconfirmed(
          key,
          `Couldn’t confirm your decision on ${revision.worker?.display_name?.trim() || revision.display_name || "this profile"}. Check its status before trying again.`,
          (read) =>
            read?.profiles.some((shown) => shown.id === revision.id) ?? false,
        );
      } else if (
        result.status !== null &&
        (result.status < 300 || result.status === 409) &&
        request.report()
      ) {
        notices.settle(key);
      }

      announceDone(
        result,
        request,
        `The profile revision for ${workerLabel(revision)} ${PROFILE_OUTCOMES[decision]}.`,
      );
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
      const key = decisionKey.policy(policy.ministryAssignmentId, policy.path);
      const request = notices.begin(key);

      const sent = await sendJson(
        "/api/admin/publication-policies",
        "PUT",
        policy,
        "Nothing was changed. Reload the policy and try again.",
      );

      if (sent.unknown && request.report()) {
        notices.unconfirmed(
          key,
          `Couldn’t confirm whether your change to ${author}’s publication policy went through. Check the policy before you try again.`,
          (read) => Boolean(read?.policies),
        );
      } else if (
        !sent.unknown &&
        sent.status !== null &&
        sent.status < 300 &&
        request.report()
      ) {
        notices.settle(key);

        if (request.latest()) {
          const { ministryAssignmentId, mode, path, reason } = policy;
          queryClient.setQueryData<PublicationPoliciesAnswer>(
            [...scope, "policies"],
            (current) =>
              current && {
                policies: [
                  ...current.policies.filter(
                    (item) =>
                      item.ministry_assignment_id !== ministryAssignmentId ||
                      item.path !== path,
                  ),
                  {
                    ministry_assignment_id: ministryAssignmentId,
                    path,
                    mode,
                    reason,
                  },
                ],
              },
          );
        }
      }

      announceDone(
        sent,
        request,
        `The ${policy.path === "profile" ? "profile publication policy" : "publication policy"} for ${author} was saved.`,
      );
      await refresh();

      return request.latest() ? sent.error : null;
    },
  };
}
