"use client";

import { ownApiFetch } from "@asym/database/own-api";
import {
  keepPreviousData,
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryFunctionContext, QueryKey } from "@tanstack/react-query";
import { z } from "zod";

import { parseJsonResponse } from "../http/parse-json-response";

export type MonthlyGiftSource = "portal" | "suspended";

const sources = {
  portal: { root: "/api/donor/recurring", list: "recurring" },
  suspended: {
    root: "/api/donor/suspended/recurring",
    list: "suspended-recurring",
  },
} as const;

const key = (donorId: string | undefined, source: MonthlyGiftSource) =>
  ["donor", sources[source].list, donorId] as const;

const pageSchema = z.object({
  commitments: z.array(z.unknown()),
  nextCursor: z
    .union([
      z.guid(),
      z.templateLiteral([z.enum(["current", "history"]), ":", z.guid()]),
    ])
    .nullable(),
});

type MonthlyPage = z.infer<typeof pageSchema>;

type MonthlyGift = {
  group_id: string;
  status: string;
  ctrl_state: string;
  stop_failed?: boolean;
  amount_change?: string | null;
  card_change?: string | null;
  skip?: { state: string } | null;
  pause?: { state: string; confirming?: boolean } | null;
  date_change?: { state: string } | null;
  line_end?: string | null;
  restarted_as?: { state: string }[];
};

function currentGifts<T extends MonthlyGift>(pages: { gifts: T[] }[]) {
  const gifts = new Map<string, T>();

  for (const page of pages) {
    for (const gift of page.gifts) {
      gifts.set(gift.group_id, gift);
    }
  }

  return [...gifts.values()];
}

function awaitingProvider(gift: MonthlyGift) {
  if (gift.status === "stop_pending") {
    return gift.ctrl_state === "managed" && !gift.stop_failed;
  }

  if (gift.restarted_as?.some((next) => next.state === "unconfirmed")) {
    return true;
  }

  return (
    (gift.status === "active" || gift.status === "past_due") &&
    (gift.amount_change === "pending" ||
      gift.card_change === "pending" ||
      gift.skip?.state === "requested" ||
      gift.date_change?.state === "requested" ||
      gift.line_end === "requested" ||
      gift.pause?.state === "requested" ||
      gift.pause?.confirming === true ||
      gift.pause?.state === "resume_requested")
  );
}

export function useDonorRecurring<T extends MonthlyGift>(
  donorId: string | undefined,
  parse: (rows: MonthlyPage["commitments"]) => T[],
  source: MonthlyGiftSource = "portal",
) {
  async function readPage({
    signal,
    pageParam,
  }: QueryFunctionContext<QueryKey, string | null>) {
    const { root } = sources[source];

    const path = pageParam
      ? `${root}?after=${encodeURIComponent(pageParam)}`
      : root;

    const response = await ownApiFetch(path, { signal, cache: "no-store" });

    const { commitments, nextCursor } = await parseJsonResponse(
      response,
      pageSchema,
    );

    return { gifts: parse(commitments), nextCursor };
  }

  return useInfiniteQuery({
    queryKey: key(donorId, source),
    initialPageParam: null,
    queryFn: donorId ? readPage : skipToken,
    getNextPageParam: (page) => page.nextCursor,
    select: (data) => currentGifts(data.pages),
    refetchInterval: ({ state }) => {
      if (state.status !== "success" || !state.data) {
        return false;
      }

      if (!currentGifts(state.data.pages).some(awaitingProvider)) {
        return false;
      }

      return state.dataUpdateCount > 12 ? 30_000 : 5000;
    },
    retry: false,
  });
}

type ReviewedGift = { donorId: string; groupId: string; revision: number };

async function readGiftReview<T>(
  groupId: string,
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
) {
  const response = await ownApiFetch(
    `${sources.portal.root}/${encodeURIComponent(groupId)}/${path}`,
    { signal, cache: "no-store" },
  );

  return await parseJsonResponse(response, schema);
}

export type MonthlyPauseChoice =
  | { action: "pause"; resumesOn: string | null }
  | { action: "resume" };

export function useMonthlyPauseReview<T>(
  gift: ReviewedGift,
  choice: MonthlyPauseChoice | null,
  schema: z.ZodType<T>,
) {
  const { donorId, groupId, revision } = gift;

  async function readReview(asked: MonthlyPauseChoice, signal: AbortSignal) {
    const search =
      asked.action === "pause" && asked.resumesOn
        ? `?resumesOn=${encodeURIComponent(asked.resumesOn)}`
        : "";

    return await readGiftReview(
      groupId,
      `${asked.action}${search}`,
      schema,
      signal,
    );
  }

  return useQuery({
    queryKey: [
      "donor",
      "recurring-pause-review",
      donorId,
      groupId,
      revision,
      choice,
    ],
    queryFn: choice ? ({ signal }) => readReview(choice, signal) : skipToken,
    gcTime: 0,
    retry: false,
  });
}

export type MonthlyDestination =
  | { fundId: string; missionaryId: null }
  | { fundId: null; missionaryId: string };

export type MonthlyLineChoice =
  | ({ action: "destination"; lineId: string } & MonthlyDestination)
  | { action: "last-date"; lineId: string; date: string | null }
  | { action: "end-line"; lineId: string }
  | { action: "next-date"; date: string };

function lineReviewPath({ action, ...choice }: MonthlyLineChoice) {
  const search = new URLSearchParams();

  for (const [name, value] of Object.entries(choice)) {
    if (value !== null) {
      search.set(name, value);
    }
  }

  return `${action}?${search}`;
}

export function useMonthlyLineReview<T>(
  gift: ReviewedGift,
  choice: MonthlyLineChoice | null,
  schema: z.ZodType<T>,
) {
  const { donorId, groupId, revision } = gift;

  async function readReview(asked: MonthlyLineChoice, signal: AbortSignal) {
    return await readGiftReview(groupId, lineReviewPath(asked), schema, signal);
  }

  return useQuery({
    queryKey: [
      "donor",
      "recurring-line-review",
      donorId,
      groupId,
      revision,
      choice,
    ],
    queryFn: choice
      ? async ({ signal }) => await readReview(choice, signal)
      : skipToken,
    gcTime: 0,
    retry: false,
  });
}

export function useMonthlyDestinations<T>(
  gift: Omit<ReviewedGift, "revision">,
  search: string,
  schema: z.ZodType<T>,
) {
  const { donorId, groupId } = gift;

  async function readDestinations(signal: AbortSignal) {
    const { destinations } = await readGiftReview(
      groupId,
      `destinations?search=${encodeURIComponent(search)}`,
      z.object({ destinations: z.array(schema) }),
      signal,
    );

    return destinations;
  }

  return useQuery({
    queryKey: ["donor", "recurring-destinations", donorId, groupId, search],
    queryFn: async ({ signal }) => await readDestinations(signal),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

const restartTarget = z.union([
  z.object({ fundId: z.guid(), missionaryId: z.never().optional() }),
  z.object({ missionaryId: z.guid(), fundId: z.never().optional() }),
]);

const restartSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.enum(["running", "stopping", "unresolved"]),
    groupId: z.guid(),
  }),
  z.object({
    state: z.literal("ready"),
    groupId: z.guid(),
    stoppedOn: z.iso.date(),
    currency: z.literal("usd"),
    coverFees: z.boolean(),
    wasAnonymous: z.boolean(),
    hadFinalDate: z.boolean(),
    restartedAs: z.array(
      z.object({
        groupId: z.guid(),
        startedFrom: z.guid(),
        startedOn: z.iso.date(),
        state: z.enum(["running", "unconfirmed"]),
        targets: z.array(z.guid()),
      }),
    ),
    destinations: z
      .array(
        z.union([
          z.intersection(
            restartTarget,
            z.object({
              amountCents: z.int().positive().nullable(),
              open: z.literal(true),
              label: z.string().nullable(),
            }),
          ),
          z.object({
            amountCents: z.int().positive().nullable(),
            open: z.literal(false),
          }),
        ]),
      )
      .min(1),
  }),
]);

export type MonthlyRestart = z.infer<typeof restartSchema>;

export function useMonthlyRestart(groupId: string, userId: string) {
  const client = useQueryClient();

  const terms = useQuery({
    queryKey: ["donor", "monthly-restart", userId, groupId],
    queryFn: async ({ signal }) => {
      const response = await ownApiFetch("/api/checkout/restart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ groupId }),
        cache: "no-store",
        signal,
      });

      return await parseJsonResponse(response, restartSchema);
    },
    gcTime: 0,
    refetchOnReconnect: false,
    retry: false,
  });

  const refreshGifts = () => {
    client
      .invalidateQueries({ queryKey: ["donor", sources.portal.list] })
      .catch(() => undefined);
  };

  return { terms, refreshGifts };
}

const setupSchema = z.object({
  setupId: z.guid(),
  setupIntentId: z.string(),
  account: z.string(),
  clientSecret: z.string(),
  publishableKey: z.string(),
});

export type MonthlyCardSetup = z.infer<typeof setupSchema>;

const changeAnswer = z.object({
  revision: z.int().nonnegative(),
  status: z.string().optional(),
  effectiveDate: z.iso.date().optional(),
});

const cancelAnswer = changeAnswer.extend({
  outcome: z.literal("parked").optional(),
});

interface ChangeIdentity {
  revision: number;
  key: string;
}

interface LineIdentity extends ChangeIdentity {
  lineId: string;
  nextDate: string;
}

export type MonthlyChange =
  | { action: "cancel"; body: ChangeIdentity }
  | { action: "skip"; body: ChangeIdentity & { date: string } }
  | {
      action: "pause";
      body: ChangeIdentity & { startsOn: string; resumesOn: string | null };
    }
  | { action: "resume"; body: ChangeIdentity & { endsOn: string } }
  | { action: "destination"; body: LineIdentity & MonthlyDestination }
  | { action: "last-date"; body: LineIdentity & { lastDate: string | null } }
  | { action: "end-line"; body: LineIdentity }
  | {
      action: "next-date";
      body: ChangeIdentity & { date: string; nextDate: string };
    }
  | {
      action: "amount";
      body: ChangeIdentity & { lineId: string; cents: number; fee: number };
    }
  | { action: "payment-method/setup"; body: { revision: number } }
  | {
      action: "payment-method/confirm";
      body: ChangeIdentity & { setupId: string; setupIntentId: string };
    };

const proofAnswer = z.object({ message: z.string() });

export function useMonthlyGiftProof(groupId: string) {
  return useMutation({
    mutationFn: async () => {
      const response = await ownApiFetch(
        `${sources.portal.root}/${encodeURIComponent(groupId)}/proof`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      );

      return await parseJsonResponse(response, proofAnswer);
    },
    retry: false,
  });
}

export function useMonthlyChange(
  donorId: string,
  groupId: string,
  source: MonthlyGiftSource = "portal",
) {
  const client = useQueryClient();
  const { root } = sources[source];

  return useMutation({
    mutationFn: async ({ action, body }: MonthlyChange) => {
      const response = await ownApiFetch(
        `${root}/${encodeURIComponent(groupId)}/${action}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );

      if (action === "payment-method/setup") {
        return await parseJsonResponse(response, setupSchema);
      }

      if (action === "cancel") {
        return await parseJsonResponse(response, cancelAnswer);
      }

      return await parseJsonResponse(response, changeAnswer);
    },
    onSuccess: async (_, input) => {
      if (input.action !== "payment-method/setup") {
        await client.invalidateQueries({ queryKey: key(donorId, source) });
      }
    },
    onError: async (error, input) => {
      if (
        !input.action.startsWith("payment-method/") &&
        input.action !== "cancel" &&
        "status" in error &&
        error.status === 409
      ) {
        await client.invalidateQueries({ queryKey: key(donorId, source) });
      }
    },
    retry: false,
  });
}
