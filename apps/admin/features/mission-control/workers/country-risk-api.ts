"use client";

import {
  adoptedAnswerSchema,
  countryRiskAnswerSchema,
  createdAnswerSchema,
  keptAnswerSchema,
  loweredAnswerSchema,
  workerCountryAnswerSchema,
  workerCountrySetAnswerSchema,
} from "@asym/api/admin/worker-country-risk/contract";
import type {
  CountryRisk,
  adoptBodySchema,
  createBodySchema,
  keepBodySchema,
  lowerBodySchema,
  policyBodySchema,
  readCountryBodySchema,
  workerCountryBodySchema,
} from "@asym/api/admin/worker-country-risk/contract";
import { useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { z } from "zod";

import { RefusedWrite, readRoute, writeRoute } from "../route-answer";
import {
  NOT_PERMITTED_TEXT,
  OUTCOME_UNKNOWN_TEXT,
  WORKERS_QUERY_KEY,
  WorkerRequestError,
} from "./workers-api";

const BASE = "/api/admin/worker-country-risk";
const COUNTRY_RISK_QUERY_KEY = [...WORKERS_QUERY_KEY, "country-risk"] as const;
const NO_CLEARANCE = "This needs Security Clearance.";

const POLICY_UNKNOWN =
  "The change may have been saved. Send it again without changing it to find out. It is never applied twice.";

const COUNTRY_UNKNOWN =
  "The country may have been saved. You can safely record the same country again.";

const CREATE_UNKNOWN =
  "Check the worker list before trying again to avoid a duplicate.";

const refusalSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
});

const notice = { notice: z.string().nullable() };
const policySavedSchema = adoptedAnswerSchema.extend(notice);
const countrySavedSchema = workerCountrySetAnswerSchema.extend(notice);

export type CountryRiskReview = CountryRisk["reviews"]["open"][number];

export type CountryRiskSeed = CountryRisk["seeds"][number];

export type PolicySaved = z.infer<typeof policySavedSchema>;

export type WorkerCountrySaved = z.infer<typeof countrySavedSchema>;

export type PolicyBody = z.input<typeof policyBodySchema>;

export type LowerBody = z.input<typeof lowerBodySchema>;

type Command =
  | PolicyBody
  | LowerBody
  | z.input<typeof adoptBodySchema>
  | z.input<typeof keepBodySchema>
  | z.input<typeof createBodySchema>
  | z.input<typeof readCountryBodySchema>
  | z.input<typeof workerCountryBodySchema>;

function refusalOf(refused: RefusedWrite, forbidden: string) {
  const parsed = refusalSchema.safeParse(refused.payload);
  const code = parsed.data?.code ?? null;

  return new WorkerRequestError(
    refused.status,
    code,
    refused.status === 403 && code === null ? forbidden : refused.message,
  );
}

async function send<Schema extends z.ZodType>(
  path: string,
  body: Command,
  schema: Schema,
  words: { refused: string; unknown: string; forbidden?: string },
  method: "POST" | "PUT" = "POST",
): Promise<z.output<Schema>> {
  try {
    return await writeRoute(
      () =>
        ownApiFetch(`${BASE}${path}`, {
          method,
          credentials: "same-origin",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      schema,
      words,
    );
  } catch (error) {
    throw error instanceof RefusedWrite
      ? refusalOf(error, words.forbidden ?? NOT_PERMITTED_TEXT)
      : error;
  }
}

const ofWorker = (partyId: string) => `/workers/${encodeURIComponent(partyId)}`;

function useCommand<Body, Answer>(run: (body: Body) => Promise<Answer>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: run,
    onSettled: () => {
      queryClient
        .invalidateQueries({ queryKey: WORKERS_QUERY_KEY })
        .catch(globalThis.reportError);
    },
  });
}

export function useCountryRisk(enabled = true) {
  return useQuery({
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryKey: COUNTRY_RISK_QUERY_KEY,
    enabled,
    queryFn: () =>
      readRoute(() => ownApiFetch(BASE), countryRiskAnswerSchema, {
        refused: "Couldn’t load the country-risk policy.",
        unread: "Couldn’t load the country-risk policy.",
      }),
    ...useListLoadOptions(COUNTRY_RISK_QUERY_KEY, 0),
  });
}

export function useRequestId() {
  const last = useRef<{ body: string; requestId: string } | null>(null);

  return (command: { expectedVersion: number; reason: string }) => {
    const body = JSON.stringify(command);

    if (last.current?.body !== body) {
      last.current = { body, requestId: crypto.randomUUID() };
    }

    return last.current.requestId;
  };
}

export function useSetLevels() {
  return useCommand((body: PolicyBody) =>
    send("", body, policySavedSchema, {
      refused: "Couldn’t save the country-risk policy.",
      unknown: POLICY_UNKNOWN,
    }),
  );
}

export function useAdoptList() {
  return useCommand((body: z.input<typeof adoptBodySchema>) =>
    send("/adopt", body, policySavedSchema, {
      refused: "Couldn’t adopt this country list.",
      unknown: POLICY_UNKNOWN,
    }),
  );
}

export function useKeepReview(reviewId: string) {
  return useCommand((body: z.input<typeof keepBodySchema>) =>
    send(
      `/reviews/${encodeURIComponent(reviewId)}/keep`,
      body,
      keptAnswerSchema,
      {
        refused: "Couldn’t save your review.",
        unknown:
          "Your review may have been saved. If this worker leaves the list, it was.",
        forbidden: NO_CLEARANCE,
      },
    ),
  );
}

export function useSetWorkerCountry(partyId: string) {
  return useCommand((body: z.input<typeof workerCountryBodySchema>) =>
    send(
      `${ofWorker(partyId)}/country`,
      body,
      countrySavedSchema.refine((answer) => answer.party_id === partyId),
      {
        refused: "Couldn’t save this worker’s country.",
        unknown: COUNTRY_UNKNOWN,
      },
      "PUT",
    ),
  );
}

export async function readWorkerCountry(partyId: string, reason: string) {
  try {
    const answer = await send(
      `${ofWorker(partyId)}/country/reveal`,
      { reason },
      workerCountryAnswerSchema.refine((read) => read.party_id === partyId),
      {
        refused: "Couldn’t open this worker’s country.",
        unknown:
          "Couldn’t open this worker’s country. This try may be in the audit log.",
        forbidden: NO_CLEARANCE,
      },
    );

    return answer.country_code;
  } catch (error) {
    throw error instanceof WorkerRequestError && error.status === 404
      ? new WorkerRequestError(
          404,
          null,
          "No country is recorded for this worker.",
        )
      : error;
  }
}

export function useLowerWorker(partyId: string) {
  return useCommand((body: LowerBody) =>
    send(
      `${ofWorker(partyId)}/lower`,
      body,
      loweredAnswerSchema.refine(
        (answer) =>
          answer.party_id === partyId &&
          answer.security_level === body.level &&
          !(body.clearDoNotPublish && answer.do_not_publish),
      ),
      {
        refused: "Couldn’t lower this worker’s protection.",
        unknown: OUTCOME_UNKNOWN_TEXT,
      },
    ),
  );
}

export function useCreateWorkerInCountry() {
  return useCommand((body: z.input<typeof createBodySchema>) =>
    send("/workers", body, createdAnswerSchema, {
      refused: "Couldn’t create this worker.",
      unknown: CREATE_UNKNOWN,
    }),
  );
}
