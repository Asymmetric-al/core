import {
  openingBlockedSchema,
  openingReviewSchema,
  openingSavedSchema,
  openingsSchema,
} from "@asym/api/field-accounts/opening/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";

import type { Openings } from "@asym/api/field-accounts/opening/answer";

const ROUTE = "/api/admin/field-accounts/opening";

export const OPENINGS_QUERY_KEY = [
  ...FIELD_ACCOUNTS_QUERY_KEY,
  "openings",
] as const;

export type OpeningEntity = Openings["legalEntities"][number];

export type OpeningHolding = OpeningEntity["currencies"][number];

export type LatestOpening = OpeningHolding["opening"];

export type OpeningScope = { legalEntityId: string; currency: string };

export type Preparation = OpeningScope & {
  expectedVersion: number;
  throughDate: string;
  reviewedSha256: string;
  stated: true;
};

export type Discarding = OpeningScope & { expectedVersion: number };

type Command = { commandId: string };

const reviewAnswerSchema = z.discriminatedUnion("outcome", [
  openingReviewSchema,
  openingBlockedSchema,
]);

export const latestOpening = (
  openings: Openings | undefined,
  { legalEntityId, currency }: OpeningScope,
): LatestOpening =>
  openings?.legalEntities
    .find(({ id }) => id === legalEntityId)
    ?.currencies.find((holding) => holding.currency === currency)?.opening ??
  null;

export function loadOpenings(signal?: AbortSignal) {
  return readRoute(() => ownApiFetch(ROUTE, { signal }), openingsSchema, {
    refused: "The setup couldn’t be read.",
    unread: "The setup couldn’t be read.",
  });
}

export function reviewOpening(asked: OpeningScope & { throughDate: string }) {
  return readRoute(
    () => ownApiFetch(`${ROUTE}/review?${new URLSearchParams(asked)}`),
    reviewAnswerSchema,
    {
      refused: "The review couldn’t be finished.",
      unread: "The review couldn’t be finished.",
    },
  );
}

const post = (path: string, command: (Preparation | Discarding) & Command) =>
  ownApiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });

export const prepareOpening = (command: Preparation & Command) =>
  writeRoute(() => post(ROUTE, command), openingSavedSchema, {
    refused: "The opening wasn’t saved.",
    unknown: "You can try again: it won’t be saved twice.",
  });

export const discardOpening = (command: Discarding & Command) =>
  writeRoute(() => post(`${ROUTE}/withdraw`, command), openingSavedSchema, {
    refused: "The opening wasn’t discarded.",
    unknown: "You can try again: it won’t happen twice.",
  });
