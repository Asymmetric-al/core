"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

export const UNREVIEWED_WORKERS_COUNT_QUERY_KEY = [
  "admin",
  "workers",
  "unreviewed-count",
] as const;

const unreviewedWorkersCountSchema = z.object({
  count: z.number().int().min(0),
});

async function loadUnreviewedWorkersCount(): Promise<number> {
  const response = await ownApiFetch("/api/admin/workers/unreviewed-count", {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error("Could not check workers' security levels.");
  }

  const body = unreviewedWorkersCountSchema.safeParse(
    await response.json().catch(() => null),
  );

  if (!body.success) {
    throw new Error("Could not check workers' security levels.");
  }

  return body.data.count;
}

export function useUnreviewedWorkersCount() {
  return useQuery({
    queryFn: loadUnreviewedWorkersCount,
    queryKey: UNREVIEWED_WORKERS_COUNT_QUERY_KEY,
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: 0,
  });
}
