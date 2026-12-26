"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { PartnerGift } from "../partner-gift";
import { readRouteRefusal } from "../worker-record-state";

const giftsAnswer = z.object({ gifts: z.array(PartnerGift) });

const LOAD_FAILED = "Could not load gifts.";
const NO_ACCESS = "You don’t have access to this partner’s gifts.";

async function giftsFailure(response: Response) {
  const { error, code } = await readRouteRefusal(response, LOAD_FAILED);
  const refusal = response.status === 403 ? NO_ACCESS : error;

  return Object.assign(
    new Error(response.status >= 500 ? LOAD_FAILED : refusal),
    { status: response.status, code },
  );
}

async function loadPartnerGifts(donorId: string) {
  const response = await ownApiFetch(
    `/api/missionary/donors/${encodeURIComponent(donorId)}/gifts`,
  );

  if (!response.ok) {
    throw await giftsFailure(response);
  }

  const answer = giftsAnswer.safeParse(await response.json());

  if (!answer.success) {
    throw new Error("Could not read gifts.");
  }

  return answer.data.gifts;
}

export function usePartnerGifts(donorId: string) {
  return useQuery({
    queryKey: ["missionary", "partner-gifts", donorId],
    queryFn: () => loadPartnerGifts(donorId),
  });
}
