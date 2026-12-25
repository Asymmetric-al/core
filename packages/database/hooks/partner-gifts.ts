"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { PartnerGift } from "../partner-gift";

const giftsAnswer = z.object({ gifts: z.array(PartnerGift) });

async function loadPartnerGifts(donorId: string) {
  const response = await ownApiFetch(
    `/api/missionary/donors/${encodeURIComponent(donorId)}/gifts`,
  );

  if (!response.ok) {
    throw new Error("Could not load gifts.");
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
