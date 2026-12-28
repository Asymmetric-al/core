"use client";

import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

export type StudioMissionaryRow = {
  id: string;
  location?: string | null;
  missionField?: string | null;
  profile?: { full_name?: string | null; display_name?: string | null } | null;
};

export function studioMissionaryName(missionary: StudioMissionaryRow): string {
  return (
    missionary.profile?.full_name?.trim() ||
    missionary.profile?.display_name?.trim() ||
    missionary.id
  );
}

export function studioMissionaryContext(
  missionary: StudioMissionaryRow,
): string | null {
  return (
    [missionary.location?.trim(), missionary.missionField?.trim()]
      .filter(Boolean)
      .join(" · ") || null
  );
}

export function studioMissionaryOptions(missionaries: StudioMissionaryRow[]) {
  const nameCounts = new Map<string, number>();
  const labelCounts = new Map<string, number>();

  const options = missionaries.map((missionary) => {
    const name = studioMissionaryName(missionary);
    const context = studioMissionaryContext(missionary);
    const label = context ? `${name} · ${context}` : name;
    const nameKey = name.toLowerCase();
    const labelKey = label.toLowerCase();
    nameCounts.set(nameKey, (nameCounts.get(nameKey) ?? 0) + 1);
    labelCounts.set(labelKey, (labelCounts.get(labelKey) ?? 0) + 1);

    return { value: missionary.id, nameKey, labelKey, context, label };
  });

  return options.map(({ value, nameKey, labelKey, context, label }) => ({
    value,
    label:
      (labelCounts.get(labelKey) ?? 0) > 1 ||
      (!context && (nameCounts.get(nameKey) ?? 0) > 1)
        ? `${label} (${value})`
        : label,
  }));
}

const PAGE_SIZE = 200;
const LOAD_ERROR = "The missionary directory didn't load. Try again.";

const studioMissionariesPageSchema = z.object({
  missionaries: z.array(
    z.object({
      id: z.string(),
      location: z.string().nullish(),
      missionField: z.string().nullish(),
      profile: z
        .object({
          full_name: z.string().nullish(),
          display_name: z.string().nullish(),
        })
        .nullish(),
    }),
  ),
});

export async function fetchStudioMissionaries(
  signal?: AbortSignal,
  fetcher: (
    path: string,
    init?: RequestInit,
  ) => Promise<Response> = ownApiFetch,
): Promise<StudioMissionaryRow[]> {
  const missionaries: StudioMissionaryRow[] = [];

  for (let offset = 0; ; offset += PAGE_SIZE) {
    let response: Response;

    try {
      response = await fetcher(
        `/api/admin/missionaries?limit=${PAGE_SIZE}&offset=${offset}`,
        { credentials: "include", signal },
      );
    } catch (error) {
      throw new Error(LOAD_ERROR, { cause: error });
    }

    if (!response.ok) {
      throw Object.assign(new Error(LOAD_ERROR), { status: response.status });
    }

    let body: unknown;

    try {
      body = await response.json();
    } catch (error) {
      throw new Error(LOAD_ERROR, { cause: error });
    }

    const parsed = studioMissionariesPageSchema.safeParse(body);

    if (!parsed.success) {
      throw new Error(LOAD_ERROR, { cause: parsed.error });
    }

    missionaries.push(...parsed.data.missionaries);

    if (parsed.data.missionaries.length < PAGE_SIZE) {
      return missionaries;
    }
  }
}
